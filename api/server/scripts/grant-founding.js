'use strict';

/**
 * Grant (or revoke) the Founding plan for a design partner, with an audit line.
 *
 * Each grant writes exactly one audit entry (action "grant.assigned") through
 * the platform audit log (recordAuditEntry, fail-closed): a grant without an
 * audit line is rolled back instead of being left in place. Revoking restores
 * the user's previous plan from that audit entry and writes "grant.removed".
 *
 * Mirrors the A3 manual owner grant (subscriptionPlan "founding",
 * subscriptionStatus "active", currentPeriodEnd +1 month, foundingLockedUntil
 * +12 months when unset, one atomic Founding slot claimed from the
 * counters.foundingSlots counter). It does NOT touch Stripe (no checkout, no
 * price or plan changes) and DOES credit the monthly AI token allowance
 * (5,000,000 tokens) via the same grantAiAllowance path the Stripe webhook
 * uses, and it enables the monthly refill for the user (autoRefillEnabled,
 * refillAmount 5,000,000, 30-day 'reset' interval). Revoke restores the
 * prior refill settings recorded in the grant audit entry and never claws
 * back credited tokens.
 *
 * Runs ONLY on the VPS, inside the backend container, where mongoose and
 * MONGO_URI are available (same convention as mint-context-token.js):
 *   docker exec mindferry-backend node api/server/scripts/grant-founding.js \
 *     grant --email partner@example.com --granted-by "Operator Name"
 *   docker exec mindferry-backend node api/server/scripts/grant-founding.js \
 *     grant --user-id 507f1f77bcf86cd799439011 --granted-by "Operator Name" --force
 *   docker exec mindferry-backend node api/server/scripts/grant-founding.js \
 *     revoke --email partner@example.com --granted-by "Operator Name"
 *   docker exec mindferry-backend node api/server/scripts/grant-founding.js \
 *     verify --email partner@example.com
 *
 * Exit codes: 0 ok, 2 refused / invalid input, 1 unexpected failure.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');

const SCRIPT_NAME = 'grant-founding.js';
const SLOT_COUNTER_ID = 'foundingSlots';
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const OBJECT_ID_RE = /^[0-9a-fA-F]{24}$/;

// C1 (audit CRITICAL): the monthly Founding allowance and its monthly refill.
// The amount matches the Stripe path: AI_CREDITS_MONTHLY.founding = 5,000,000
// (packages/api/src/billing/pricing.ts), credited by grantAiAllowance in
// api/server/routes/billing.js. The refill schedule uses the lazy refill in
// @librechat/data-schemas (findBalanceByUser / reserveBalance -> applyAutoRefill,
// packages/data-schemas/src/methods/transaction.ts): a due refill is applied on a
// balance READ only when refillMode is 'reset' (mode 'add' is only topped up by a
// reservation when the balance would otherwise run out), so 'reset' is what makes
// the monthly allowance actually arrive. On the first balance read / chat
// reservation at or after lastRefill + 30 days, tokenCredits resets to
// refillAmount and a 'balanceReset' transaction is recorded; unspent credits do
// not carry over. refillIntervalValue/Unit MUST be set explicitly:
// isBalanceRefillDue treats a missing interval as 0 days, which would make a
// refill due immediately.
const FOUNDING_MONTHLY_ALLOWANCE = 5000000;
const FOUNDING_REFILL_INTERVAL_VALUE = 30;
const FOUNDING_REFILL_INTERVAL_UNIT = 'days';
const FOUNDING_REFILL_MODE = 'reset';

class GrantError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'GrantError';
    this.code = code;
  }
}

function refuse(code, message) {
  throw new GrantError(code, message);
}

/** Parse `--key value` / `--flag` args (same shape as mint-context-token.js). */
function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        out[key] = next;
        i += 1;
      } else {
        out[key] = 'true';
      }
    } else {
      out._.push(arg);
    }
  }
  return out;
}

/** MONGO_URI from the environment, else the repo / VPS .env (mint-context-token.js). */
function loadMongoUri() {
  if (process.env.MONGO_URI) {
    return process.env.MONGO_URI;
  }
  const candidates = [
    path.join(process.cwd(), '.env'),
    '/opt/agents/mindferry/.env',
    path.join(__dirname, '..', '..', '..', '..', '.env'),
  ];
  for (const candidate of candidates) {
    try {
      const text = fs.readFileSync(candidate, 'utf8');
      const match = text.match(/^MONGO_URI=(.+)$/m);
      if (match) {
        return match[1].trim().replace(/^['"]|['"]$/g, '');
      }
    } catch {
      // Candidate missing/unreadable; try the next one.
    }
  }
  refuse('no-mongo-uri', 'MONGO_URI is not set and no .env file provided one');
  return undefined;
}

function addMonths(date, months) {
  const next = new Date(date);
  next.setMonth(next.getMonth() + months);
  return next;
}

function isoOrEmpty(value) {
  return value ? new Date(value).toISOString() : '';
}

function dateOrUndefined(value) {
  return value ? new Date(value) : undefined;
}

/** Reconcile the stored counter with the real number of Founding users. */
async function reconcileFoundingCounter(counters, User) {
  const doc = await counters.findOne({ _id: SLOT_COUNTER_ID });
  const used = await User.countDocuments({ subscriptionPlan: 'founding' });
  const claimed = doc && typeof doc.claimed === 'number' ? doc.claimed : 0;
  if (claimed !== used) {
    await counters.updateOne(
      { _id: SLOT_COUNTER_ID },
      { $set: { claimed: used } },
      { upsert: true },
    );
    return used;
  }
  return claimed;
}

async function foundingSlotsLeft(counters, User, slotLimit) {
  const claimed = await reconcileFoundingCounter(counters, User);
  return Math.max(0, slotLimit - claimed);
}

/** Atomically claim one Founding slot (billing.js claimFoundingSlot). */
async function claimFoundingSlot(counters, User, slotLimit) {
  const claimed = await counters.findOneAndUpdate(
    { _id: SLOT_COUNTER_ID, claimed: { $lt: slotLimit } },
    { $inc: { claimed: 1 } },
    { upsert: true, returnDocument: 'after' },
  );
  if (claimed) {
    return true;
  }
  const used = await User.countDocuments({ subscriptionPlan: 'founding' });
  if (used < slotLimit) {
    await counters.updateOne(
      { _id: SLOT_COUNTER_ID },
      { $set: { claimed: used } },
      { upsert: true },
    );
    const retried = await counters.findOneAndUpdate(
      { _id: SLOT_COUNTER_ID, claimed: { $lt: slotLimit } },
      { $inc: { claimed: 1 } },
      { upsert: true, returnDocument: 'after' },
    );
    return Boolean(retried);
  }
  return false;
}

async function releaseFoundingSlot(counters) {
  await counters.updateOne(
    { _id: SLOT_COUNTER_ID, claimed: { $gt: 0 } },
    { $inc: { claimed: -1 } },
  );
}

/** Validate the target: exactly one of --email / --user-id, well formed. */
function resolveTarget(args) {
  const email = typeof args.email === 'string' ? args.email.trim().toLowerCase() : '';
  const userId = typeof args['user-id'] === 'string' ? args['user-id'].trim() : '';
  if (email && userId) {
    refuse('bad-target', 'pass exactly one of --email or --user-id, not both');
  }
  if (email) {
    if (!EMAIL_RE.test(email)) {
      refuse('bad-target', `--email "${email}" is not a valid email address`);
    }
    return { email };
  }
  if (userId) {
    if (!OBJECT_ID_RE.test(userId)) {
      refuse('bad-target', `--user-id "${userId}" is not a 24-hex ObjectId`);
    }
    return { userId };
  }
  refuse('bad-target', 'pass --email <email> or --user-id <ObjectId>');
  return undefined;
}

async function findUser(User, target) {
  if (target.email) {
    return User.findOne({ email: target.email });
  }
  return User.findById(target.userId);
}

function previousSubscription(user) {
  return {
    plan: user.subscriptionPlan || 'free',
    status: user.subscriptionStatus || 'free',
    currentPeriodEnd: user.currentPeriodEnd ? new Date(user.currentPeriodEnd) : null,
    trialEnd: user.trialEnd ? new Date(user.trialEnd) : null,
    graceUntil: user.graceUntil ? new Date(user.graceUntil) : null,
    foundingLockedUntil: user.foundingLockedUntil ? new Date(user.foundingLockedUntil) : null,
  };
}

/** Latest grant audit entry for a user (raw collection read; no model needed). */
async function findLatestGrantAudit(auditLogs, userId) {
  return auditLogs.findOne(
    { action: { $in: ['grant.assigned', 'grant.removed'] }, 'target.id': String(userId) },
    { sort: { createdAt: -1 } },
  );
}

/**
 * Grant Founding to a loaded user. Returns a result describing what was done.
 * Refuses (GrantError) when the user is missing, already Founding (without
 * --force), has a Stripe subscription, or no slot is left. The audit write is
 * fail-closed: if it fails, the user is restored and the slot released.
 */

// --- C1 allowance + refill helpers ---------------------------------------
// The allowance is credited through grantAiAllowance (the Stripe webhook path
// in api/server/routes/billing.js): same transaction context ('billing'), same
// 5,000,000 amount, same per-period StripeEvent claim for idempotency.
function allowancePeriodStart(at, latestGrantAt) {
  // Anchor the 30-day allowance period to the original grant while it is still
  // inside the current window, so a --force re-grant in the same period reuses
  // the same claim key and cannot credit twice. Once the window has elapsed, a
  // fresh period starts at `at`.
  const windowMs = FOUNDING_REFILL_INTERVAL_VALUE * 24 * 60 * 60 * 1000;
  if (latestGrantAt) {
    const anchor = new Date(latestGrantAt);
    if (!Number.isNaN(anchor.getTime()) && at.getTime() - anchor.getTime() < windowMs) {
      return anchor;
    }
  }
  return at;
}

function operatorSubscription(userId, periodStart) {
  const start = Math.floor(periodStart.getTime() / 1000);
  const end = start + FOUNDING_REFILL_INTERVAL_VALUE * 24 * 60 * 60;
  return {
    id: `operator-grant:${String(userId)}`,
    current_period_start: start,
    current_period_end: end,
  };
}

/** The StripeEvent claim key grantAiAllowance uses for a subscription. */
function allowanceClaimKey(subscription) {
  const period = subscription?.items?.data?.[0]?.current_period_start
    ?? subscription?.current_period_start
    ?? subscription?.trial_start
    ?? subscription?.current_period_end
    ?? subscription?.items?.data?.[0]?.current_period_end
    ?? 'initial';
  return `ai-allowance:${subscription.id}:${period}`;
}

function loadGrantAiAllowance() {
  // Lazy: only the production CLI path loads the billing route (and its
  // module-alias + Stripe deps). Unit tests inject deps.grantAiAllowance.
  require('module-alias')({ base: path.resolve(__dirname, '../..') });
  const { grantAiAllowance } = require('../routes/billing');
  if (typeof grantAiAllowance !== 'function') {
    throw new Error('grantAiAllowance is not exported by api/server/routes/billing.js');
  }
  return grantAiAllowance;
}

function snapshotRefill(balance) {
  if (!balance) {
    return {
      autoRefillEnabled: false,
      refillAmount: 0,
      refillIntervalValue: null,
      refillIntervalUnit: null,
      refillMode: null,
      lastRefill: null,
    };
  }
  return {
    autoRefillEnabled: Boolean(balance.autoRefillEnabled),
    refillAmount: balance.refillAmount ?? 0,
    refillIntervalValue: balance.refillIntervalValue ?? null,
    refillIntervalUnit: balance.refillIntervalUnit ?? null,
    refillMode: balance.refillMode ?? null,
    lastRefill: balance.lastRefill ? new Date(balance.lastRefill).toISOString() : null,
  };
}

function refillUpdateFields(now) {
  return {
    autoRefillEnabled: true,
    refillAmount: FOUNDING_MONTHLY_ALLOWANCE,
    refillIntervalValue: FOUNDING_REFILL_INTERVAL_VALUE,
    refillIntervalUnit: FOUNDING_REFILL_INTERVAL_UNIT,
    refillMode: FOUNDING_REFILL_MODE,
    lastRefill: now,
  };
}


async function creditFoundingAllowance(deps, { user, at }) {
  // Credits exactly FOUNDING_MONTHLY_ALLOWANCE once for the current 30-day
  // allowance period, through grantAiAllowance (the webhook path). Guards, in
  // order: (1) refill state, (2) an existing allowance transaction.
  // grantAiAllowance resolves whether it credited or the period was already
  // claimed (it returns nothing and throws only on failure), so a resolved
  // call is verified against the transactions: a fresh billing transaction
  // for this period proves this call credited it.
  const latest = deps.auditLogs ? await findLatestGrantAudit(deps.auditLogs, user._id) : null;
  const periodStart = allowancePeriodStart(at, latest ? latest.createdAt : null);
  const periodEnd = new Date(periodStart.getTime() + FOUNDING_REFILL_INTERVAL_VALUE * 24 * 60 * 60 * 1000);
  const windowStart = new Date(at.getTime() - FOUNDING_REFILL_INTERVAL_VALUE * 24 * 60 * 60 * 1000);
  const result = {
    credited: false,
    skipped: null,
    amount: FOUNDING_MONTHLY_ALLOWANCE,
    periodStart: periodStart.toISOString(),
    periodEnd: periodEnd.toISOString(),
    balanceBefore: null,
    balanceAfter: null,
    priorRefill: null,
  };
  // No allowance collaborators at all (e.g. legacy unit-test deps): the grant
  // itself still succeeds. The production CLI always provides them.
  if (!deps.balanceModel && !deps.grantAiAllowance && !deps.transactionModel) {
    result.skipped = 'allowance-not-configured';
    result.priorRefill = snapshotRefill(null);
    return result;
  }
  const balanceBefore = deps.balanceModel ? await deps.balanceModel.findOne({ user: user._id }) : null;
  result.balanceBefore = balanceBefore ? balanceBefore.tokenCredits ?? null : null;
  result.priorRefill = snapshotRefill(balanceBefore);
  if (
    balanceBefore &&
    balanceBefore.autoRefillEnabled &&
    balanceBefore.refillAmount === FOUNDING_MONTHLY_ALLOWANCE &&
    balanceBefore.lastRefill &&
    new Date(balanceBefore.lastRefill) >= windowStart
  ) {
    result.skipped = 'refill-already-enabled';
    result.balanceAfter = result.balanceBefore; // no credit was made
    console.info('[grant-founding] allowance already credited for this period (refill state); skipping', { user: user.email });
    return result;
  }
  if (deps.transactionModel) {
    const existing = await deps.transactionModel.findOne({
      user: user._id,
      context: 'billing',
      rawAmount: FOUNDING_MONTHLY_ALLOWANCE,
      createdAt: { $gte: windowStart },
    });
    if (existing) {
      result.skipped = 'allowance-transaction-exists';
    result.balanceAfter = result.balanceBefore; // no credit was made
      console.info('[grant-founding] allowance already credited for this period (transaction); skipping', { user: user.email });
      return result;
    }
  }
  const grantAiAllowance = deps.grantAiAllowance || loadGrantAiAllowance();
  const subscription = operatorSubscription(user._id, periodStart);
  try {
    // grantAiAllowance resolves whether it credited or this period was
    // already claimed (it returns nothing in both cases); it throws only
    // when the credit itself fails. So a resolved call is not proof that
    // the credit landed.
    await grantAiAllowance(user._id, 'founding', subscription);
  } catch (error) {
    throw new GrantError('allowance-failed', `grantAiAllowance failed for ${user.email}: ${error.message}`);
  }
  // Verify the credit landed: a fresh billing transaction for this period
  // proves this call credited it (the pre-call guard found none).
  const txFilter = { user: user._id, context: 'billing', rawAmount: FOUNDING_MONTHLY_ALLOWANCE, createdAt: { $gte: windowStart } };
  const creditedTx = deps.transactionModel ? await deps.transactionModel.findOne(txFilter) : null;
  const balanceAfter = deps.balanceModel ? await deps.balanceModel.findOne({ user: user._id }) : null;
  result.balanceAfter = balanceAfter ? balanceAfter.tokenCredits ?? null : null;
  if (creditedTx) {
    result.credited = true;
    console.info('[grant-founding] credited Founding allowance', { user: user.email, amount: FOUNDING_MONTHLY_ALLOWANCE });
    return result;
  }
  // The call resolved without a new transaction: either this period's claim
  // was already made, or the balance is disabled (grantAiAllowance returns
  // before claiming in that case). Tell them apart by the claim key when the
  // StripeEvent collection is available.
  const claimKey = allowanceClaimKey(subscription);
  const claimed = deps.stripeEventModel ? await deps.stripeEventModel.findOne({ eventId: claimKey }) : null;
  result.skipped = claimed ? 'already-claimed' : 'balance-disabled';
  console.info(`[grant-founding] allowance not credited for this period (${result.skipped}); skipping`, { user: user.email });
  return result;
}

async function enableFoundingRefill(deps, { user, at }) {
  const refill = refillUpdateFields(at);
  if (!deps.balanceModel) {
    return { enabled: false, skipped: 'no-balance-model', refill };
  }
  await deps.balanceModel.updateOne({ user: user._id }, { $set: refill }, { upsert: true });
  return { enabled: true, skipped: null, refill };
}

async function restorePriorRefill(deps, { user, priorRefill }) {
  if (!deps.balanceModel || !priorRefill) {
    return { restored: false };
  }
  const set = {};
  const unset = {};
  for (const [key, value] of Object.entries(priorRefill)) {
    if (value === null || value === undefined) {
      unset[key] = '';
    } else {
      set[key] = value;
    }
  }
  const update = { $set: set };
  if (Object.keys(unset).length > 0) {
    update.$unset = unset;
  }
  await deps.balanceModel.updateOne({ user: user._id }, update);
  return { restored: true, refill: priorRefill };
}

async function readBalanceSummary(deps, userId) {
  if (!deps.balanceModel) {
    return null;
  }
  const balance = await deps.balanceModel.findOne({ user: userId });
  if (!balance) {
    return null;
  }
  return {
    tokenCredits: balance.tokenCredits ?? null,
    autoRefillEnabled: Boolean(balance.autoRefillEnabled),
    refillAmount: balance.refillAmount ?? 0,
    refillIntervalValue: balance.refillIntervalValue ?? null,
    refillIntervalUnit: balance.refillIntervalUnit ?? null,
    refillMode: balance.refillMode ?? null,
    lastRefill: balance.lastRefill ? new Date(balance.lastRefill).toISOString() : null,
  };
}

async function grantFounding(deps, opts) {
  const { User, counters, recordAuditEntry } = deps;
  const { user, grantedBy, runId, force, now } = opts;
  const at = now || new Date();
  if (!user) {
    refuse('user-not-found', 'no user matches the given --email / --user-id');
  }
  if (user.stripeSubscriptionId) {
    refuse(
      'stripe-subscription',
      'user has a Stripe subscription; operator grants are for non-Stripe users only',
    );
  }
  const alreadyFounding = user.subscriptionPlan === 'founding';
  if (alreadyFounding && !force) {
    refuse('already-founding', 'user already has the Founding plan; re-run with --force to re-grant');
  }
  const previous = previousSubscription(user);
  const slotsLeftBefore = await foundingSlotsLeft(counters, User, deps.slotLimit);
  if (slotsLeftBefore <= 0 && !alreadyFounding) {
    refuse('no-slots-left', `no Founding slots left (${deps.slotLimit} slots, all claimed)`);
  }
  let claimed = false;
  if (!alreadyFounding) {
    claimed = await claimFoundingSlot(counters, User, deps.slotLimit);
    if (!claimed) {
      refuse('no-slots-left', `no Founding slots left (${deps.slotLimit} slots, all claimed)`);
    }
  }
  const slotsLeftAfter = alreadyFounding ? slotsLeftBefore : slotsLeftBefore - 1;
  const periodEnd = addMonths(at, 1);
  const lockedUntil = user.foundingLockedUntil || addMonths(at, deps.lockMonths);
  // C1: filled in by the allowance credit below (inside the try); declared here
  // so the catch can roll the refill back if the audit entry fails.
  let allowance = null;
  let refill = { enabled: false, refill: null };
  try {
    user.subscriptionPlan = 'founding';
    user.subscriptionStatus = 'active';
    user.currentPeriodEnd = periodEnd;
    user.trialEnd = undefined;
    user.graceUntil = undefined;
    user.foundingLockedUntil = lockedUntil;
    await user.save();
    // C1: credit the monthly Founding allowance through the same
    // grantAiAllowance path the Stripe webhook uses, then enable the monthly
    // refill on the user's balance. Both run before the audit entry so the
    // audit records them; a failure here rolls the whole grant back below.
    // Tokens already credited stay credited (no claw-back); a retry skips
    // re-crediting via the guards in creditFoundingAllowance.
    allowance = await creditFoundingAllowance(deps, { user, at });
    refill = await enableFoundingRefill(deps, { user, at });
    const audit = await recordAuditEntry(
      {
        action: 'grant.assigned',
        outcome: 'success',
        severity: 'info',
        actor: { type: 'user', name: grantedBy },
        target: { type: 'user', id: String(user._id), name: user.email },
        metadata: {
          plan: 'founding',
          capability: 'founding',
          source: 'operator-grant',
          script: SCRIPT_NAME,
          grantedBy,
          runId,
          previousPlan: previous.plan,
          previousStatus: previous.status,
          previousPeriodEnd: isoOrEmpty(previous.currentPeriodEnd),
          previousFoundingLockedUntil: isoOrEmpty(previous.foundingLockedUntil),
          allowance: {
            credited: allowance.credited,
            skipped: allowance.skipped,
            amount: allowance.amount,
            periodStart: allowance.periodStart,
            periodEnd: allowance.periodEnd,
            balanceBefore: allowance.balanceBefore,
            balanceAfter: allowance.balanceAfter,
          },
          refill: refill.refill,
          priorRefill: allowance.priorRefill,
          slotsLeft: String(slotsLeftAfter),
        },
        context: { requestId: runId },
      },
      { failClosed: true },
    );
    if (!audit) {
      throw new GrantError('audit-failed', 'audit entry was not recorded');
    }
    return {
      command: 'grant',
      runId,
      userId: String(user._id),
      email: user.email,
      previousPlan: previous.plan,
      previousStatus: previous.status,
      plan: 'founding',
      status: 'active',
      currentPeriodEnd: periodEnd.toISOString(),
      foundingLockedUntil: lockedUntil.toISOString(),
      slotsLeftBefore,
      slotsLeft: slotsLeftAfter,
      allowance,
      refill,
      auditId: String(audit._id),
      auditAction: 'grant.assigned',
      auditCreatedAt: new Date(audit.createdAt).toISOString(),
    };
  } catch (error) {
    // No grant without an audit line: restore the user and release the slot.
    try {
      user.subscriptionPlan = previous.plan;
      user.subscriptionStatus = previous.status;
      user.currentPeriodEnd = previous.currentPeriodEnd || undefined;
      user.trialEnd = previous.trialEnd || undefined;
      user.graceUntil = previous.graceUntil || undefined;
      user.foundingLockedUntil = previous.foundingLockedUntil || undefined;
      await user.save();
    } catch {
      // Best effort; the original error is the one that matters.
    }
    if (claimed) {
      try {
        await releaseFoundingSlot(counters);
      } catch {
        // Best effort; the original error is the one that matters.
      }
    }
    if (refill.enabled && allowance && allowance.priorRefill) {
      try {
        await restorePriorRefill(deps, { user, priorRefill: allowance.priorRefill });
      } catch (refillError) {
        console.error('[grant-founding] refill rollback failed', { error: refillError.message });
      }
    }
    throw error;
  }
}

/**
 * Revoke an operator grant: restore the plan recorded in the grant's audit
 * entry, release the slot, and write a "grant.removed" audit line.
 * Refuses Stripe-owned grants and grants with no audit entry to restore from.
 */
async function revokeFounding(deps, opts) {
  const { User, counters, auditLogs, recordAuditEntry } = deps;
  const { user, grantedBy, runId } = opts;
  if (!user) {
    refuse('user-not-found', 'no user matches the given --email / --user-id');
  }
  if (user.subscriptionPlan !== 'founding') {
    refuse('not-founding', 'user does not have the Founding plan');
  }
  if (user.stripeSubscriptionId) {
    refuse(
      'stripe-subscription',
      'user has a Stripe subscription; operator revoke would conflict with Stripe',
    );
  }
  const latest = await findLatestGrantAudit(auditLogs, user._id);
  if (!latest || latest.action !== 'grant.assigned' || !latest.metadata || !latest.metadata.previousPlan) {
    refuse(
      'no-grant-audit',
      'no grant.assigned audit entry found for this user; cannot restore the previous plan safely',
    );
  }
  const previous = {
    plan: latest.metadata.previousPlan,
    status: latest.metadata.previousStatus || 'free',
    currentPeriodEnd: dateOrUndefined(latest.metadata.previousPeriodEnd),
    foundingLockedUntil: dateOrUndefined(latest.metadata.previousFoundingLockedUntil),
  };
  const priorRefill = latest.metadata.priorRefill || null;
  const was = previousSubscription(user);
  const slotsLeftBefore = await foundingSlotsLeft(counters, User, deps.slotLimit);
  const slotsLeftAfter = Math.min(deps.slotLimit, slotsLeftBefore + 1);
  let released = false;
  try {
    user.subscriptionPlan = previous.plan;
    user.subscriptionStatus = previous.status;
    user.currentPeriodEnd = previous.currentPeriodEnd;
    user.trialEnd = undefined;
    user.graceUntil = undefined;
    user.foundingLockedUntil = previous.foundingLockedUntil;
    await user.save();
    // C1: restore the refill settings the grant recorded (or disable the
    // refill for a pre-C1 grant). Tokens already credited or spent are never
    // clawed back.
    let refillRestored;
    if (priorRefill) {
      refillRestored = await restorePriorRefill(deps, { user, priorRefill });
    } else if (deps.balanceModel) {
      await deps.balanceModel.updateOne(
        { user: user._id },
        { $set: { autoRefillEnabled: false, refillAmount: 0 } },
      );
      refillRestored = { restored: true, refill: { autoRefillEnabled: false, refillAmount: 0 } };
    } else {
      refillRestored = { restored: false };
    }
    await releaseFoundingSlot(counters);
    released = true;
    const audit = await recordAuditEntry(
      {
        action: 'grant.removed',
        outcome: 'success',
        severity: 'info',
        actor: { type: 'user', name: grantedBy },
        target: { type: 'user', id: String(user._id), name: user.email },
        metadata: {
          plan: 'founding',
          capability: 'founding',
          source: 'operator-revoke',
          script: SCRIPT_NAME,
          grantedBy,
          runId,
          restoredPlan: previous.plan,
          restoredStatus: previous.status,
          refillRestored: refillRestored.refill || null,
          allowanceClawedBack: false,
          slotsLeft: String(slotsLeftAfter),
        },
        context: { requestId: runId },
      },
      { failClosed: true },
    );
    if (!audit) {
      throw new GrantError('audit-failed', 'audit entry was not recorded');
    }
    return {
      command: 'revoke',
      runId,
      userId: String(user._id),
      email: user.email,
      previousPlan: 'founding',
      previousStatus: 'active',
      plan: previous.plan,
      status: previous.status,
      currentPeriodEnd: isoOrEmpty(previous.currentPeriodEnd),
      foundingLockedUntil: isoOrEmpty(previous.foundingLockedUntil),
      slotsLeftBefore,
      slotsLeft: slotsLeftAfter,
      refillRestored,
      auditId: String(audit._id),
      auditAction: 'grant.removed',
      auditCreatedAt: new Date(audit.createdAt).toISOString(),
    };
  } catch (error) {
    // Roll back: restore Founding and reclaim the slot if it was released.
    try {
      user.subscriptionPlan = 'founding';
      user.subscriptionStatus = 'active';
      user.currentPeriodEnd = was.currentPeriodEnd || undefined;
      user.trialEnd = was.trialEnd || undefined;
      user.graceUntil = was.graceUntil || undefined;
      user.foundingLockedUntil = was.foundingLockedUntil || undefined;
      await user.save();
    } catch {
      // Best effort; the original error is the one that matters.
    }
    if (released) {
      try {
        await claimFoundingSlot(counters, User, deps.slotLimit);
      } catch {
        // Best effort; the original error is the one that matters.
      }
    }
    throw error;
  }
}

/**
 * Read-only verification: current plan, slot count, and the latest grant audit
 * line for the user. Writes nothing, so the grant can be checked without
 * touching the database by hand.
 */
async function verifyGrant(deps, opts) {
  const { User, counters, auditLogs } = deps;
  const { user } = opts;
  if (!user) {
    refuse('user-not-found', 'no user matches the given --email / --user-id');
  }
  const slotsLeft = await foundingSlotsLeft(counters, User, deps.slotLimit);
  const latest = await findLatestGrantAudit(auditLogs, user._id);
  return {
    command: 'verify',
    userId: String(user._id),
    email: user.email,
    plan: user.subscriptionPlan || 'free',
    status: user.subscriptionStatus || 'free',
    currentPeriodEnd: isoOrEmpty(user.currentPeriodEnd),
    foundingLockedUntil: isoOrEmpty(user.foundingLockedUntil),
    slotsLeft,
    balance: await readBalanceSummary(deps, user._id),
    latestAudit: latest
      ? {
          action: latest.action,
          createdAt: new Date(latest.createdAt).toISOString(),
          actorName: (latest.actor && latest.actor.name) || '',
          grantedBy: (latest.metadata && latest.metadata.grantedBy) || '',
          runId: (latest.metadata && latest.metadata.runId) || '',
        }
      : null,
  };
}

function printResult(result) {
  const lines = [
    `${SCRIPT_NAME} ${result.command} ok`,
    `runId: ${result.runId || '-'}`,
    `user: ${result.email} (${result.userId})`,
  ];
  if (result.command === 'verify') {
    lines.push(`plan: ${result.plan}`);
    lines.push(`status: ${result.status}`);
    lines.push(`currentPeriodEnd: ${result.currentPeriodEnd || '-'}`);
    lines.push(`foundingLockedUntil: ${result.foundingLockedUntil || '-'}`);
    lines.push(`slotsLeft: ${result.slotsLeft}`);
    lines.push(
      result.latestAudit
        ? `latestAudit: ${result.latestAudit.action} by ${result.latestAudit.grantedBy || result.latestAudit.actorName} run ${result.latestAudit.runId} at ${result.latestAudit.createdAt}`
        : 'latestAudit: none',
    );
    if (result.balance) {
      lines.push(`balance: tokenCredits=${result.balance.tokenCredits} autoRefillEnabled=${result.balance.autoRefillEnabled} refillAmount=${result.balance.refillAmount} refillIntervalValue=${result.balance.refillIntervalValue} refillIntervalUnit=${result.balance.refillIntervalUnit} refillMode=${result.balance.refillMode} lastRefill=${result.balance.lastRefill}`);
    }
  } else {
    lines.push(`plan: ${result.previousPlan} -> ${result.plan}`);
    lines.push(`status: ${result.previousStatus} -> ${result.status}`);
    lines.push(`currentPeriodEnd: ${result.currentPeriodEnd || '-'}`);
    lines.push(`foundingLockedUntil: ${result.foundingLockedUntil || '-'}`);
    lines.push(`slotsLeft: ${result.slotsLeftBefore} -> ${result.slotsLeft}`);
    lines.push(`audit: ${result.auditAction} ${result.auditId} at ${result.auditCreatedAt}`);
    if (result.allowance) {
      lines.push(`allowance: ${result.allowance.credited ? `credited ${result.allowance.amount}` : `skipped (${result.allowance.skipped})`} period ${result.allowance.periodStart} -> ${result.allowance.periodEnd} balance ${result.allowance.balanceBefore} -> ${result.allowance.balanceAfter}`);
    }
    if (result.refill && result.refill.enabled) {
      lines.push(`refill: autoRefillEnabled=true refillAmount=${result.refill.refill.refillAmount} interval=${result.refill.refill.refillIntervalValue}${result.refill.refill.refillIntervalUnit} mode=${result.refill.refill.refillMode} lastRefill=${result.refill.refill.lastRefill}`);
    }
    if (result.refillRestored) {
      lines.push(`refillRestored: ${JSON.stringify(result.refillRestored.refill)}`);
    }
  }
  for (const line of lines) {
    console.log(line);
  }
  console.log(JSON.stringify(result));
}

async function main(argv) {
  const args = parseArgs(argv);
  const command = args._[0];
  if (!['grant', 'revoke', 'verify'].includes(command)) {
    refuse(
      'bad-command',
      'usage: grant-founding.js <grant|revoke|verify> --email <email>|--user-id <id> [--granted-by <name>] [--run-id <id>] [--force]',
    );
  }
  const target = resolveTarget(args);
  const grantedBy = typeof args['granted-by'] === 'string' ? args['granted-by'].trim() : '';
  if ((command === 'grant' || command === 'revoke') && !grantedBy) {
    refuse('bad-granted-by', '--granted-by <operator name> is required: the audit line records who granted');
  }
  const runId =
    typeof args['run-id'] === 'string' && args['run-id'].trim()
      ? args['run-id'].trim()
      : `grant-${new Date().toISOString().slice(0, 10)}-${crypto.randomUUID().slice(0, 8)}`;
  const force = args.force === 'true';
  const uri = loadMongoUri();
  mongoose.set('autoIndex', false); // operator run: skip background index builds
  await mongoose.connect(uri);
  try {
    const { createModels, createMethods } = require('@librechat/data-schemas');
    const { FOUNDING_SLOT_LIMIT, FOUNDING_LOCK_MONTHS } = require('@librechat/api');
    const { User, Balance, Transaction, StripeEvent } = createModels(mongoose);
    const { recordAuditEntry } = createMethods(mongoose);
    const counters = mongoose.connection.db.collection('counters');
    const auditLogs = mongoose.connection.db.collection('auditlogs');
    const deps = {
      User,
      counters,
      auditLogs,
      recordAuditEntry,
      balanceModel: Balance,
      transactionModel: Transaction,
  stripeEventModel: StripeEvent,
      slotLimit: FOUNDING_SLOT_LIMIT,
      lockMonths: FOUNDING_LOCK_MONTHS,
    };
    const user = await findUser(User, target);
    let result;
    if (command === 'grant') {
      result = await grantFounding(deps, { user, grantedBy, runId, force });
    } else if (command === 'revoke') {
      result = await revokeFounding(deps, { user, grantedBy, runId });
    } else {
      result = await verifyGrant(deps, { user });
    }
    printResult(result);
  } finally {
    await mongoose.disconnect();
  }
}

if (require.main === module) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(`error: ${error.code || 'unexpected'}: ${error.message}`);
    process.exit(error instanceof GrantError ? 2 : 1);
  });
}

module.exports = {
  GrantError,
  parseArgs,
  loadMongoUri,
  addMonths,
  claimFoundingSlot,
  releaseFoundingSlot,
  foundingSlotsLeft,
  resolveTarget,
  findUser,
  previousSubscription,
  findLatestGrantAudit,
  grantFounding,
  revokeFounding,
  verifyGrant,
  creditFoundingAllowance,
  enableFoundingRefill,
  restorePriorRefill,
  readBalanceSummary,
  allowancePeriodStart,
  operatorSubscription,
  allowanceClaimKey,
  FOUNDING_MONTHLY_ALLOWANCE,
  FOUNDING_REFILL_INTERVAL_VALUE,
  FOUNDING_REFILL_INTERVAL_UNIT,
  FOUNDING_REFILL_MODE,
};
