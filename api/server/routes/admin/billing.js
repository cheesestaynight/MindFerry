/**
 * Admin billing routes — manual subscription grant/revoke.
 *
 * POST /api/admin/users/:id/subscription sets a user's plan/status by hand
 * (no Stripe call; source 'manual'). The change is recorded as a structured
 * audit log line: AUDIT_ACTIONS has no subscription action yet, so the
 * AuditLog collection cannot represent it (adding one is a follow-up).
 *
 * POST /api/admin/users/:id/founding-grant and
 * POST /api/admin/users/:id/founding-revoke wrap the operator grant script
 * (api/server/scripts/grant-founding.js): the same grantFounding /
 * revokeFounding functions, the same grantAiAllowance allowance path the
 * Stripe webhook uses, the same fail-closed audit entries. No allowance is
 * ever credited by hand here.
 */
const crypto = require('crypto');
const express = require('express');
const { SystemCapabilities } = require('@librechat/data-schemas');
const { requireCapability } = require('~/server/middleware/roles/capabilities');
const { requireJwtAuth } = require('~/server/middleware');
const { createModels } = require('@librechat/data-schemas');
const { CacheKeys } = require('librechat-data-provider');
const {
  FOUNDING_LOCK_MONTHS,
  FOUNDING_SLOT_LIMIT,
  invalidateCachedAuthUserDoc,
} = require('@librechat/api');
const { getLogStores } = require('~/cache');
const logger = require('~/utils/logger');
const mongoose = require('mongoose');
const db = require('~/models');
const { grantAiAllowance } = require('../billing');
const { GrantError, grantFounding, revokeFounding } = require('../../scripts/grant-founding');

const router = express.Router();
const requireAdminAccess = requireCapability(SystemCapabilities.ACCESS_ADMIN);
const requireManageUsers = requireCapability(SystemCapabilities.MANAGE_USERS);
const { User, Balance, Transaction, StripeEvent } = createModels(mongoose);
const authUserDocCacheStore = getLogStores(CacheKeys.AUTH_USER_DOC);

router.use(requireJwtAuth, requireAdminAccess);

const PLANS = ['free', 'pro', 'founding'];
const STATUSES = ['free', 'trialing', 'active', 'past_due', 'canceled', 'incomplete'];

/**
 * POST /:id/subscription — manually set a user's plan and status.
 * Body: { plan, status, currentPeriodEnd, reason }. No Stripe call is made;
 * the change is recorded with source 'manual' in the audit log line.
 */
router.post('/:id/subscription', requireManageUsers, async (req, res, next) => {
  try {
    const { plan, status, currentPeriodEnd, reason } = req.body || {};
    if (plan !== undefined && !PLANS.includes(plan)) {
      return res.status(400).json({ message: 'plan must be one of: free, pro, founding' });
    }
    if (status !== undefined && !STATUSES.includes(status)) {
      return res.status(400).json({ message: 'status must be a valid subscription status' });
    }
    const user = await User.findById(req.params.id);
    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }
    const before = { plan: user.subscriptionPlan, status: user.subscriptionStatus };
    if (plan !== undefined) {
      user.subscriptionPlan = plan;
    }
    if (status !== undefined) {
      user.subscriptionStatus = status;
    }
    if (currentPeriodEnd !== undefined) {
      user.currentPeriodEnd = currentPeriodEnd ? new Date(currentPeriodEnd) : undefined;
    }
    if (user.subscriptionPlan === 'founding' && !user.foundingLockedUntil) {
      const lockedUntil = new Date();
      lockedUntil.setMonth(lockedUntil.getMonth() + FOUNDING_LOCK_MONTHS);
      user.foundingLockedUntil = lockedUntil;
    }
    await user.save();
    logger.info('[billing:admin] Manual subscription change', {
      source: 'manual',
      actorId: String(req.user.id),
      targetUserId: String(user._id),
      before,
      after: { plan: user.subscriptionPlan, status: user.subscriptionStatus },
      reason: reason || null,
    });
    return res.status(200).json({
      id: String(user._id),
      plan: user.subscriptionPlan,
      status: user.subscriptionStatus,
      currentPeriodEnd: user.currentPeriodEnd || null,
      foundingLockedUntil: user.foundingLockedUntil || null,
    });
  } catch (error) {
    return next(error);
  }
});

/**
 * Operator Founding grant/revoke (admin dashboard, Phase 1).
 *
 * These wrap the operator grant script (api/server/scripts/grant-founding.js)
 * with no logic copied: the same grantFounding / revokeFounding functions,
 * the same grantAiAllowance allowance path the Stripe webhook uses, the same
 * fail-closed audit entries. The dashboard must never credit tokens by hand.
 *
 * POST /:id/founding-grant — Body: { grantedBy?, force? }.
 *   Grants Founding + exactly 5,000,000 tokens for the current 30-day period
 *   + monthly refill (mode 'reset'). Idempotent per period via the
 *   StripeEvent claim key; a re-grant in the same period credits nothing
 *   twice. `force: true` re-grants a user who already has Founding.
 * POST /:id/founding-revoke — Body: { grantedBy? }.
 *   Restores the plan recorded in the grant's audit entry, releases the
 *   slot, restores the prior refill settings, never claws back tokens.
 * `grantedBy` defaults to the calling admin's name/email; it is what the
 * audit line records. Both routes invalidate the auth user doc cache for the
 * affected user so a stale JWT cannot keep serving the old plan.
 */
const GRANT_ERROR_RESPONSES = {
  'user-not-found': [404, 'User not found'],
  'already-founding': [409, 'User already has the Founding plan'],
  'no-slots-left': [409, 'No Founding slots left'],
  'stripe-subscription': [400, 'User has a Stripe subscription; operator grants do not apply'],
  'not-founding': [409, 'User does not have the Founding plan'],
  'no-grant-audit': [409, 'No operator grant audit entry found for this user'],
  'allowance-failed': [500, 'Failed to credit the Founding allowance'],
  'audit-failed': [500, 'Failed to record the grant audit entry'],
};

/** Deps for the grant script, wired to the live models (no logic copied). */
function foundingGrantDeps() {
  return {
    User,
    counters: mongoose.connection.db.collection('counters'),
    auditLogs: mongoose.connection.db.collection('auditlogs'),
    recordAuditEntry: db.recordAuditEntry,
    balanceModel: Balance,
    transactionModel: Transaction,
    stripeEventModel: StripeEvent,
    grantAiAllowance,
    slotLimit: FOUNDING_SLOT_LIMIT,
    lockMonths: FOUNDING_LOCK_MONTHS,
  };
}

function newGrantRunId() {
  return `grant-${new Date().toISOString().slice(0, 10)}-${crypto.randomUUID().slice(0, 8)}`;
}

/** Operator name for the audit line: explicit body value, else the caller. */
function resolveGrantedBy(req) {
  const fromBody = req.body?.grantedBy;
  if (fromBody !== undefined) {
    if (typeof fromBody !== 'string' || fromBody.trim() === '') {
      return { ok: false };
    }
    return { ok: true, grantedBy: fromBody.trim() };
  }
  const caller = req.user?.name || req.user?.email || '';
  return { ok: true, grantedBy: caller.trim() || 'admin' };
}

/**
 * Map a GrantError to its safe HTTP response. Returns true when it answered.
 * Anything else is unexpected and goes to the error handler; the full error
 * is logged server-side, never forwarded (its message can carry provider text).
 */
function answerGrantError(res, error) {
  if (error instanceof GrantError && GRANT_ERROR_RESPONSES[error.code]) {
    const [status, message] = GRANT_ERROR_RESPONSES[error.code];
    return res.status(status).json({ error: error.code, message });
  }
  return false;
}

async function evictUserCacheBestEffort(userId) {
  try {
    await invalidateCachedAuthUserDoc(authUserDocCacheStore, { userId: String(userId) });
  } catch (error) {
    logger.warn('[billing:admin] Failed to evict auth user doc cache', {
      userId: String(userId),
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

function toGrantResponse(result) {
  return {
    userId: result.userId,
    email: result.email,
    previousPlan: result.previousPlan,
    previousStatus: result.previousStatus,
    plan: result.plan,
    status: result.status,
    currentPeriodEnd: result.currentPeriodEnd || null,
    foundingLockedUntil: result.foundingLockedUntil || null,
    slotsLeftBefore: result.slotsLeftBefore,
    slotsLeft: result.slotsLeft,
    auditId: result.auditId,
    auditAction: result.auditAction,
  };
}

router.post('/:id/founding-grant', requireManageUsers, async (req, res, next) => {
  try {
    const resolved = resolveGrantedBy(req);
    if (!resolved.ok) {
      return res
        .status(400)
        .json({ error: 'bad-granted-by', message: 'grantedBy must be a non-empty string' });
    }
    const user = await User.findById(req.params.id);
    if (!user) {
      return res.status(404).json({ error: 'user-not-found', message: 'User not found' });
    }
    const result = await grantFounding(foundingGrantDeps(), {
      user,
      grantedBy: resolved.grantedBy,
      runId: newGrantRunId(),
      force: req.body?.force === true,
      now: new Date(),
    });
    await evictUserCacheBestEffort(user._id);
    logger.info('[billing:admin] Operator Founding grant', {
      source: 'operator-grant',
      actorId: String(req.user.id),
      targetUserId: result.userId,
      auditId: result.auditId,
      allowanceCredited: result.allowance?.credited ?? false,
      slotsLeft: result.slotsLeft,
    });
    return res.status(200).json({
      ...toGrantResponse(result),
      allowance: result.allowance
        ? {
            credited: result.allowance.credited,
            skipped: result.allowance.skipped,
            amount: result.allowance.amount,
            periodStart: result.allowance.periodStart,
            periodEnd: result.allowance.periodEnd,
            balanceBefore: result.allowance.balanceBefore,
            balanceAfter: result.allowance.balanceAfter,
          }
        : null,
      refillEnabled: result.refill?.enabled ?? false,
    });
  } catch (error) {
    if (answerGrantError(res, error)) {
      return undefined;
    }
    logger.error('[billing:admin] Operator Founding grant failed', {
      targetUserId: req.params.id,
      error: error instanceof Error ? error.message : String(error),
    });
    return next(error);
  }
});

router.post('/:id/founding-revoke', requireManageUsers, async (req, res, next) => {
  try {
    const resolved = resolveGrantedBy(req);
    if (!resolved.ok) {
      return res
        .status(400)
        .json({ error: 'bad-granted-by', message: 'grantedBy must be a non-empty string' });
    }
    const user = await User.findById(req.params.id);
    if (!user) {
      return res.status(404).json({ error: 'user-not-found', message: 'User not found' });
    }
    const result = await revokeFounding(foundingGrantDeps(), {
      user,
      grantedBy: resolved.grantedBy,
      runId: newGrantRunId(),
    });
    await evictUserCacheBestEffort(user._id);
    logger.info('[billing:admin] Operator Founding revoke', {
      source: 'operator-revoke',
      actorId: String(req.user.id),
      targetUserId: result.userId,
      auditId: result.auditId,
      slotsLeft: result.slotsLeft,
    });
    return res.status(200).json({
      ...toGrantResponse(result),
      refillRestored: result.refillRestored?.refill ?? null,
      allowanceClawedBack: false,
    });
  } catch (error) {
    if (answerGrantError(res, error)) {
      return undefined;
    }
    logger.error('[billing:admin] Operator Founding revoke failed', {
      targetUserId: req.params.id,
      error: error instanceof Error ? error.message : String(error),
    });
    return next(error);
  }
});

module.exports = router;
