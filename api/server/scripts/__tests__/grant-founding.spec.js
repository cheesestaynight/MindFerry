'use strict';

/**
 * Focused tests for api/server/scripts/grant-founding.js (finish-line C2).
 *
 * The script's core logic takes its dependencies (User model, counters and
 * auditlogs collections, recordAuditEntry) as arguments, so these tests use
 * in-memory fakes and never touch a live MongoDB. They cover:
 *  - a grant writes exactly one audit line and consumes one slot,
 *  - a second grant without --force is refused,
 *  - an unknown user is rejected,
 *  - a grant can be verified (and revoked) without a manual DB edit.
 */

const {
  GrantError,
  parseArgs,
  addMonths,
  claimFoundingSlot,
  releaseFoundingSlot,
  foundingSlotsLeft,
  resolveTarget,
  findUser,
  findLatestGrantAudit,
  grantFounding,
  revokeFounding,
  verifyGrant,
  creditFoundingAllowance, enableFoundingRefill, restorePriorRefill,
  readBalanceSummary, allowancePeriodStart, operatorSubscription,
  allowanceClaimKey,
  FOUNDING_MONTHLY_ALLOWANCE, FOUNDING_REFILL_INTERVAL_VALUE,
  FOUNDING_REFILL_INTERVAL_UNIT, FOUNDING_REFILL_MODE,
} = require('../grant-founding');
const fs = require('fs');
const path = require('path');

const SLOT_LIMIT = 25;
const LOCK_MONTHS = 12;
const NOW = new Date('2026-11-25T07:00:00.000Z');
const RUN_ID = 'grant-2026-11-25-c2-test';
const GRANTED_BY = 'c2-operator-test';

const OWNER_ID = '6ab749ca509ec21a7a2594e9';
const FOUNDING_ID = '6afda7108a70bcebad90e9d1';
const TEST_ID = '6afd144d348bb445c8fdc292';
const FREECAP_ID = '6afda7108a70bcebad90e9d2';
const PREVIOUS_PERIOD_END = new Date('2026-11-18T14:16:59.000Z');
const PREVIOUS_LOCK = new Date('2027-11-18T14:17:03.899Z');

function makeUser(overrides = {}) {
  const user = {
    _id: TEST_ID,
    email: 'e2e-test-20261118@example.com',
    subscriptionPlan: 'pro',
    subscriptionStatus: 'trialing',
    currentPeriodEnd: PREVIOUS_PERIOD_END,
    trialEnd: null,
    graceUntil: null,
    foundingLockedUntil: null,
    stripeSubscriptionId: null,
    ...overrides,
  };
  user.save = jest.fn(async () => user);
  return user;
}

/** Seeded state: the two real Founding users plus the target under test. */
function seededUsers(target) {
  return [
    makeUser({
      _id: OWNER_ID,
      email: 'innovatorslab.sky@gmail.com',
      subscriptionPlan: 'founding',
      subscriptionStatus: 'active',
      currentPeriodEnd: new Date('2026-12-19T20:46:52.118Z'),
      foundingLockedUntil: new Date('2027-11-19T20:40:08.552Z'),
    }),
    makeUser({
      _id: FOUNDING_ID,
      email: 'e2e-founding-20261118@example.com',
      subscriptionPlan: 'founding',
      subscriptionStatus: 'active',
      stripeSubscriptionId: 'sub_1Ud9fVAKJLeguLbONkwR0aG0',
    }),
    target,
  ];
}

function makeUserModel(users) {
  return {
    countDocuments: jest.fn(async (filter) =>
      users.filter((u) => u.subscriptionPlan === filter.subscriptionPlan).length,
    ),
    findOne: jest.fn(async (filter) => users.find((u) => u.email === filter.email) || null),
    findById: jest.fn(async (id) => users.find((u) => String(u._id) === String(id)) || null),
  };
}

/** Emulates the counters.foundingSlots document and its atomic updates. */
function makeCounters(initialClaimed) {
  let claimed = initialClaimed;
  const counters = {
    get claimed() {
      return claimed;
    },
    findOne: jest.fn(async () =>
      claimed === null ? null : { _id: 'foundingSlots', claimed },
    ),
    findOneAndUpdate: jest.fn(async (filter, update) => {
      if (claimed === null) {
        claimed = 0;
      }
      if (filter.claimed && typeof filter.claimed.$lt === 'number' && claimed >= filter.claimed.$lt) {
        return null;
      }
      if (update && update.$inc && typeof update.$inc.claimed === 'number') {
        claimed += update.$inc.claimed;
      }
      return { _id: 'foundingSlots', claimed };
    }),
    updateOne: jest.fn(async (filter, update) => {
      if (update && update.$set && typeof update.$set.claimed === 'number') {
        claimed = update.$set.claimed;
      }
      if (update && update.$inc && typeof update.$inc.claimed === 'number') {
        if (filter.claimed && typeof filter.claimed.$gt === 'number' && claimed <= filter.claimed.$gt) {
          return { acknowledged: true };
        }
        claimed += update.$inc.claimed;
      }
      return { acknowledged: true };
    }),
  };
  return counters;
}

function makeAuditLogs(entry) {
  return {
    findOne: jest.fn(async () => entry),
  };
}

function makeRecordAuditEntry(entries, failWith) {
  return jest.fn(async (input) => {
    if (failWith) {
      throw failWith;
    }
    const entry = { _id: `audit-${entries.length + 1}`, createdAt: NOW, ...input };
    entries.push(entry);
    return entry;
  });
}

function makeDeps({ users, claimed = 2, auditEntry = null, auditError = null } = {}) {
  const auditEntries = [];
  const counters = makeCounters(claimed);
  const User = makeUserModel(users);
  const auditLogs = makeAuditLogs(auditEntry);
  const recordAuditEntry = makeRecordAuditEntry(auditEntries, auditError);
  const deps = {
    User,
    counters,
    auditLogs,
    recordAuditEntry,
    slotLimit: SLOT_LIMIT,
    lockMonths: LOCK_MONTHS,
  };
  return { deps, counters, User, auditLogs, recordAuditEntry, auditEntries };
}

// --- C1 allowance fakes ----------------------------------------------------
function makeBalanceModel(initial = {}) {
  const store = new Map(Object.entries(initial));
  const model = {
    _store: store,
    findOne: jest.fn(async ({ user }) => store.get(String(user)) || null),
    updateOne: jest.fn(async (filter, update) => {
      const key = String(filter.user);
      let doc = store.get(key);
      if (!doc) {
        doc = { user: filter.user, tokenCredits: 0 };
        store.set(key, doc);
      }
      if (update.$set) {
        Object.assign(doc, update.$set);
      }
      if (update.$unset) {
        for (const field of Object.keys(update.$unset)) {
          delete doc[field];
        }
      }
      return { acknowledged: true, matchedCount: 1, modifiedCount: 1 };
    }),
  };
  return model;
}

function makeTransactionModel(initial = []) {
  const rows = [...initial];
  return {
    _rows: rows,
    findOne: jest.fn(async (filter) => rows.find((row) => {
      if (filter.user !== undefined && String(row.user) !== String(filter.user)) {
        return false;
      }
      if (filter.context !== undefined && row.context !== filter.context) {
        return false;
      }
      if (filter.rawAmount !== undefined && row.rawAmount !== filter.rawAmount) {
        return false;
      }
      if (filter.createdAt && filter.createdAt.$gte && !(row.createdAt >= filter.createdAt.$gte)) {
        return false;
      }
      return true;
    }) || null),
  };
}

function makeStripeEventModel(initial = []) {
  const store = new Map(initial.map((e) => [e.eventId, e]));
  return {
    _store: store,
    findOne: jest.fn(async ({ eventId }) => store.get(eventId) || null),
    create: jest.fn(async (doc) => {
      store.set(doc.eventId, doc);
      return doc;
    }),
  };
}

function makeGrantAiAllowance(balanceModel, transactionModel, stripeEventModel, outcome = 'credited') {
  // Mirrors billing.js grantAiAllowance: it resolves (undefined) whether it
  // credited or the period was already claimed, and throws only on failure.
  return jest.fn(async (userId, plan, subscription) => {
    if (outcome === 'throw') {
      throw new Error('simulated grantAiAllowance failure');
    }
    if (outcome === 'balance-disabled') {
      return undefined;
    }
    const claimKey = allowanceClaimKey(subscription);
    if (stripeEventModel._store.has(claimKey)) {
      return undefined;
    }
    await stripeEventModel.create({ eventId: claimKey, type: 'ai-allowance', processedAt: NOW });
    const key = String(userId);
    let doc = balanceModel._store.get(key);
    if (!doc) {
      doc = { user: userId, tokenCredits: 0 };
      balanceModel._store.set(key, doc);
    }
    doc.tokenCredits = (doc.tokenCredits ?? 0) + FOUNDING_MONTHLY_ALLOWANCE;
    transactionModel._rows.push({
      user: userId,
      context: 'billing',
      rawAmount: FOUNDING_MONTHLY_ALLOWANCE,
      createdAt: NOW,
    });
    return undefined;
  });
}

function makeAllowanceDeps({ users, claimed = 2, auditEntry = null, auditError = null, balance = {}, transactions = [], stripeEvents = [], allowanceOutcome = 'credited' } = {}) {
  const base = makeDeps({ users, claimed, auditEntry, auditError });
  const balanceModel = makeBalanceModel(balance);
  const transactionModel = makeTransactionModel(transactions);
  const stripeEventModel = makeStripeEventModel(stripeEvents);
  const grantAiAllowance = makeGrantAiAllowance(balanceModel, transactionModel, stripeEventModel, allowanceOutcome);
  base.deps.balanceModel = balanceModel;
  base.deps.transactionModel = transactionModel;
  base.deps.stripeEventModel = stripeEventModel;
  base.deps.grantAiAllowance = grantAiAllowance;
  return { ...base, balanceModel, transactionModel, stripeEventModel, grantAiAllowance };
}

function grantAuditEntry() {
  return {
    _id: 'audit-1',
    action: 'grant.assigned',
    createdAt: NOW,
    actor: { type: 'user', name: GRANTED_BY },
    target: { type: 'user', id: TEST_ID, name: 'e2e-test-20261118@example.com' },
    metadata: {
      plan: 'founding',
      capability: 'founding',
      source: 'operator-grant',
      script: 'grant-founding.js',
      grantedBy: GRANTED_BY,
      runId: RUN_ID,
      previousPlan: 'pro',
      previousStatus: 'trialing',
      previousPeriodEnd: PREVIOUS_PERIOD_END.toISOString(),
      previousFoundingLockedUntil: '',
      slotsLeft: '22',
    },
  };
}

function grantedTarget() {
  return makeUser({
    subscriptionPlan: 'founding',
    subscriptionStatus: 'active',
    currentPeriodEnd: addMonths(NOW, 1),
    foundingLockedUntil: addMonths(NOW, LOCK_MONTHS),
  });
}

async function expectRefusal(promise, code) {
  let caught;
  try {
    await promise;
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(GrantError);
  expect(caught.code).toBe(code);
  return caught;
}

function expectSyncRefusal(fn, code) {
  let caught;
  try {
    fn();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(GrantError);
  expect(caught.code).toBe(code);
  return caught;
}

describe('grantFounding', () => {
  test('grants Founding, writes exactly one audit line, and consumes one slot', async () => {
    const target = makeUser();
    const { deps, counters, recordAuditEntry, auditEntries } = makeDeps({
      users: seededUsers(target),
      claimed: 2,
    });
    const result = await grantFounding(deps, {
      user: target,
      grantedBy: GRANTED_BY,
      runId: RUN_ID,
      force: false,
      now: NOW,
    });
    expect(result.command).toBe('grant');
    expect(result.runId).toBe(RUN_ID);
    expect(result.userId).toBe(TEST_ID);
    expect(result.previousPlan).toBe('pro');
    expect(result.previousStatus).toBe('trialing');
    expect(result.plan).toBe('founding');
    expect(result.status).toBe('active');
    expect(result.currentPeriodEnd).toBe(addMonths(NOW, 1).toISOString());
    expect(result.foundingLockedUntil).toBe(addMonths(NOW, LOCK_MONTHS).toISOString());
    expect(result.slotsLeftBefore).toBe(23);
    expect(result.slotsLeft).toBe(22);
    expect(result.auditAction).toBe('grant.assigned');
    expect(result.auditId).toBe('audit-1');
    expect(result.auditCreatedAt).toBe(NOW.toISOString());
    expect(target.subscriptionPlan).toBe('founding');
    expect(target.subscriptionStatus).toBe('active');
    expect(target.currentPeriodEnd).toEqual(addMonths(NOW, 1));
    expect(target.foundingLockedUntil).toEqual(addMonths(NOW, LOCK_MONTHS));
    expect(target.trialEnd).toBeUndefined();
    expect(target.graceUntil).toBeUndefined();
    expect(target.save).toHaveBeenCalledTimes(1);
    expect(counters.claimed).toBe(3);
    expect(recordAuditEntry).toHaveBeenCalledTimes(1);
    expect(recordAuditEntry.mock.calls[0][1]).toEqual({ failClosed: true });
    expect(auditEntries).toHaveLength(1);
    const [entry] = auditEntries;
    expect(entry.action).toBe('grant.assigned');
    expect(entry.outcome).toBe('success');
    expect(entry.severity).toBe('info');
    expect(entry.actor).toEqual({ type: 'user', name: GRANTED_BY });
    expect(entry.target).toEqual({
      type: 'user',
      id: TEST_ID,
      name: 'e2e-test-20261118@example.com',
    });
    expect(entry.context).toEqual({ requestId: RUN_ID });
    expect(entry.metadata.plan).toBe('founding');
    expect(entry.metadata.capability).toBe('founding');
    expect(entry.metadata.source).toBe('operator-grant');
    expect(entry.metadata.script).toBe('grant-founding.js');
    expect(entry.metadata.grantedBy).toBe(GRANTED_BY);
    expect(entry.metadata.runId).toBe(RUN_ID);
    expect(entry.metadata.previousPlan).toBe('pro');
    expect(entry.metadata.previousStatus).toBe('trialing');
    expect(entry.metadata.previousPeriodEnd).toBe(PREVIOUS_PERIOD_END.toISOString());
    expect(entry.metadata.previousFoundingLockedUntil).toBe('');
    expect(entry.metadata.slotsLeft).toBe('22');
  });

  test('refuses a second grant without --force and changes nothing', async () => {
    const target = grantedTarget();
    const { deps, counters, recordAuditEntry } = makeDeps({
      users: seededUsers(target),
      claimed: 3,
    });
    await expectRefusal(
      grantFounding(deps, { user: target, grantedBy: GRANTED_BY, runId: RUN_ID, now: NOW }),
      'already-founding',
    );
    expect(target.subscriptionPlan).toBe('founding');
    expect(target.currentPeriodEnd).toEqual(addMonths(NOW, 1));
    expect(target.save).not.toHaveBeenCalled();
    expect(counters.claimed).toBe(3);
    expect(counters.findOneAndUpdate).not.toHaveBeenCalled();
    expect(recordAuditEntry).not.toHaveBeenCalled();
  });

  test('re-grants with --force without claiming another slot and keeps the lock', async () => {
    const target = grantedTarget();
    target.foundingLockedUntil = PREVIOUS_LOCK;
    const { deps, counters, recordAuditEntry, auditEntries } = makeDeps({
      users: seededUsers(target),
      claimed: 3,
    });
    const result = await grantFounding(deps, {
      user: target,
      grantedBy: GRANTED_BY,
      runId: RUN_ID,
      force: true,
      now: NOW,
    });
    expect(result.plan).toBe('founding');
    expect(result.slotsLeftBefore).toBe(22);
    expect(result.slotsLeft).toBe(22);
    expect(target.foundingLockedUntil).toEqual(PREVIOUS_LOCK);
    expect(target.currentPeriodEnd).toEqual(addMonths(NOW, 1));
    expect(counters.claimed).toBe(3);
    expect(counters.findOneAndUpdate).not.toHaveBeenCalled();
    expect(recordAuditEntry).toHaveBeenCalledTimes(1);
    expect(auditEntries).toHaveLength(1);
    expect(auditEntries[0].metadata.slotsLeft).toBe('22');
  });

  test('rejects an unknown user', async () => {
    const { deps, counters, recordAuditEntry } = makeDeps({
      users: seededUsers(makeUser()),
      claimed: 2,
    });
    await expectRefusal(
      grantFounding(deps, { user: null, grantedBy: GRANTED_BY, runId: RUN_ID, now: NOW }),
      'user-not-found',
    );
    expect(counters.claimed).toBe(2);
    expect(recordAuditEntry).not.toHaveBeenCalled();
  });

  test('refuses when no slots are left', async () => {
    const target = makeUser();
    const full = Array.from({ length: 25 }, (_, i) =>
      makeUser({
        _id: `seed-founding-${i}`,
        email: `seed-founding-${i}@example.com`,
        subscriptionPlan: 'founding',
        subscriptionStatus: 'active',
      }),
    );
    const { deps, counters, recordAuditEntry } = makeDeps({
      users: [...full, target],
      claimed: 25,
    });
    await expectRefusal(
      grantFounding(deps, { user: target, grantedBy: GRANTED_BY, runId: RUN_ID, now: NOW }),
      'no-slots-left',
    );
    expect(target.subscriptionPlan).toBe('pro');
    expect(target.save).not.toHaveBeenCalled();
    expect(counters.claimed).toBe(25);
    expect(counters.findOneAndUpdate).not.toHaveBeenCalled();
    expect(recordAuditEntry).not.toHaveBeenCalled();
  });

  test('rolls back the user and releases the slot when the audit write fails', async () => {
    const target = makeUser();
    const { deps, counters, auditEntries } = makeDeps({
      users: seededUsers(target),
      claimed: 2,
      auditError: new Error('audit store down'),
    });
    await expect(
      grantFounding(deps, { user: target, grantedBy: GRANTED_BY, runId: RUN_ID, now: NOW }),
    ).rejects.toThrow('audit store down');
    expect(target.subscriptionPlan).toBe('pro');
    expect(target.subscriptionStatus).toBe('trialing');
    expect(target.currentPeriodEnd).toEqual(PREVIOUS_PERIOD_END);
    expect(target.foundingLockedUntil).toBeUndefined();
    expect(target.trialEnd).toBeUndefined();
    expect(target.save).toHaveBeenCalledTimes(2);
    expect(counters.claimed).toBe(2);
    expect(auditEntries).toHaveLength(0);
  });

  test('refuses a Stripe-owned user', async () => {
    const target = makeUser({ stripeSubscriptionId: 'sub_test123' });
    const { deps, counters, recordAuditEntry } = makeDeps({
      users: seededUsers(target),
      claimed: 2,
    });
    await expectRefusal(
      grantFounding(deps, { user: target, grantedBy: GRANTED_BY, runId: RUN_ID, now: NOW }),
      'stripe-subscription',
    );
    expect(target.subscriptionPlan).toBe('pro');
    expect(target.save).not.toHaveBeenCalled();
    expect(counters.claimed).toBe(2);
    expect(recordAuditEntry).not.toHaveBeenCalled();
  });
});

// --- C1: operator grants credit the Founding allowance + monthly refill -----
describe('grantFounding allowance (C1)', () => {
  test('allowance constant matches the Stripe path (5,000,000)', () => {
    expect(FOUNDING_MONTHLY_ALLOWANCE).toBe(5000000);
    const pricing = fs.readFileSync(path.join(__dirname, '..', '..', '..', '..', 'packages', 'api', 'src', 'billing', 'pricing.ts'), 'utf8');
    expect(pricing).toMatch(/founding:\s*5_000_000/);
    expect(FOUNDING_REFILL_INTERVAL_VALUE).toBe(30);
    expect(FOUNDING_REFILL_INTERVAL_UNIT).toBe('days');
    expect(FOUNDING_REFILL_MODE).toBe('reset');
  });

  test('credits exactly 5,000,000 once and enables the monthly refill', async () => {
    const target = makeUser();
    const initialCredits = 123456;
    const { deps, counters, auditEntries, balanceModel, grantAiAllowance } = makeAllowanceDeps({
      users: seededUsers(target),
      balance: { [TEST_ID]: { user: TEST_ID, tokenCredits: initialCredits } },
    });
    const result = await grantFounding(deps, { user: target, grantedBy: GRANTED_BY, runId: RUN_ID, now: NOW });
    expect(result.plan).toBe('founding');
    expect(result.allowance.credited).toBe(true);
    expect(result.allowance.amount).toBe(5000000);
    expect(result.allowance.balanceBefore).toBe(initialCredits);
    expect(result.allowance.balanceAfter).toBe(initialCredits + 5000000);
    expect(result.allowance.periodStart).toBe(NOW.toISOString());
    expect(grantAiAllowance).toHaveBeenCalledTimes(1);
    const subscription = grantAiAllowance.mock.calls[0][2];
    expect(subscription.id).toBe(`operator-grant:${TEST_ID}`);
    expect(subscription.current_period_start).toBe(Math.floor(NOW.getTime() / 1000));
    expect(subscription.current_period_end).toBe(Math.floor(NOW.getTime() / 1000) + 30 * 24 * 60 * 60);
    const balance = await balanceModel.findOne({ user: TEST_ID });
    expect(balance.tokenCredits).toBe(initialCredits + 5000000);
    expect(balance.autoRefillEnabled).toBe(true);
    expect(balance.refillAmount).toBe(5000000);
    expect(balance.refillIntervalValue).toBe(30);
    expect(balance.refillIntervalUnit).toBe('days');
    expect(balance.refillMode).toBe('reset');
    expect(balance.lastRefill).toEqual(NOW);
    expect(result.refill.enabled).toBe(true);
    expect(result.refill.refill.refillAmount).toBe(5000000);
    expect(result.refill.refill.lastRefill).toEqual(NOW);
    expect(auditEntries).toHaveLength(1);
    expect(auditEntries[0].metadata.allowance).toEqual(expect.objectContaining({ credited: true, amount: 5000000 }));
    expect(auditEntries[0].metadata.refill).toEqual(expect.objectContaining({ autoRefillEnabled: true, refillAmount: 5000000 }));
    expect(auditEntries[0].metadata.priorRefill).toEqual(expect.objectContaining({ autoRefillEnabled: false, refillAmount: 0 }));
    expect(counters.claimed).toBe(3);
  });

  test('--force re-grant in the same period does not credit a second allowance', async () => {
    const target = makeUser();
    const { deps, counters, auditEntries, balanceModel, grantAiAllowance } = makeAllowanceDeps({ users: seededUsers(target) });
    const first = await grantFounding(deps, { user: target, grantedBy: GRANTED_BY, runId: RUN_ID, now: NOW });
    expect(first.allowance.credited).toBe(true);
    const second = await grantFounding(deps, { user: target, grantedBy: GRANTED_BY, runId: 'grant-2026-11-25-c1-regrant', force: true, now: NOW });
    expect(second.allowance.credited).toBe(false);
    expect(second.allowance.skipped).toBe('refill-already-enabled');
    expect(second.allowance.balanceBefore).toBe(5000000);
    expect(second.allowance.balanceAfter).toBe(5000000);
    expect(grantAiAllowance).toHaveBeenCalledTimes(1);
    const balance = await balanceModel.findOne({ user: TEST_ID });
    expect(balance.tokenCredits).toBe(5000000);
    expect(counters.claimed).toBe(3);
    expect(auditEntries).toHaveLength(2);
  });

  test('skips the credit when an allowance transaction already exists for the period', async () => {
    const target = makeUser();
    const { deps, balanceModel, grantAiAllowance } = makeAllowanceDeps({
      users: seededUsers(target),
      balance: { [TEST_ID]: { user: TEST_ID, tokenCredits: 5000000 } },
      transactions: [{ user: TEST_ID, context: 'billing', rawAmount: 5000000, createdAt: NOW }],
    });
    const result = await grantFounding(deps, { user: target, grantedBy: GRANTED_BY, runId: RUN_ID, now: NOW });
    expect(result.allowance.credited).toBe(false);
    expect(result.allowance.skipped).toBe('allowance-transaction-exists');
    expect(result.allowance.balanceBefore).toBe(5000000);
    expect(result.allowance.balanceAfter).toBe(5000000);
    expect(grantAiAllowance).not.toHaveBeenCalled();
    const balance = await balanceModel.findOne({ user: TEST_ID });
    expect(balance.autoRefillEnabled).toBe(true);
    expect(balance.refillAmount).toBe(5000000);
  });

  test('skips the credit when the webhook claim was already made for the period', async () => {
    const target = makeUser();
    const { deps, grantAiAllowance } = makeAllowanceDeps({
      users: seededUsers(target),
      stripeEvents: [{ eventId: allowanceClaimKey(operatorSubscription(TEST_ID, NOW)), type: 'ai-allowance', processedAt: NOW }],
    });
    const result = await grantFounding(deps, { user: target, grantedBy: GRANTED_BY, runId: RUN_ID, now: NOW });
    expect(result.allowance.credited).toBe(false);
    expect(result.allowance.skipped).toBe('already-claimed');
    expect(grantAiAllowance).toHaveBeenCalledTimes(1);
  });

  test('grants the plan and refill but credits nothing when the balance is disabled', async () => {
    const target = makeUser();
    const { deps, balanceModel, grantAiAllowance } = makeAllowanceDeps({ users: seededUsers(target), allowanceOutcome: 'balance-disabled' });
    const result = await grantFounding(deps, { user: target, grantedBy: GRANTED_BY, runId: RUN_ID, now: NOW });
    expect(result.plan).toBe('founding');
    expect(result.allowance.credited).toBe(false);
    expect(result.allowance.skipped).toBe('balance-disabled');
    expect(grantAiAllowance).toHaveBeenCalledTimes(1);
    const balance = await balanceModel.findOne({ user: TEST_ID });
    expect(balance.tokenCredits).toBe(0);
    expect(balance.autoRefillEnabled).toBe(true);
  });

  test('rolls the grant back when the allowance credit fails', async () => {
    const target = makeUser();
    const { deps, counters, recordAuditEntry, grantAiAllowance } = makeAllowanceDeps({ users: seededUsers(target), allowanceOutcome: 'throw' });
    await expectRefusal(
      grantFounding(deps, { user: target, grantedBy: GRANTED_BY, runId: RUN_ID, now: NOW }),
      'allowance-failed',
    );
    expect(target.subscriptionPlan).toBe('pro');
    expect(target.subscriptionStatus).toBe('trialing');
    expect(target.currentPeriodEnd).toEqual(PREVIOUS_PERIOD_END);
    expect(counters.claimed).toBe(2);
    expect(recordAuditEntry).not.toHaveBeenCalled();
    expect(grantAiAllowance).toHaveBeenCalledTimes(1);
  });

  test('revoke restores the prior refill settings and does not claw back tokens', async () => {
    const target = grantedTarget();
    const priorRefill = {
      autoRefillEnabled: false,
      refillAmount: 0,
      refillIntervalValue: 30,
      refillIntervalUnit: 'days',
      refillMode: 'add',
      lastRefill: PREVIOUS_PERIOD_END.toISOString(),
    };
    const entry = grantAuditEntry();
    entry.metadata.priorRefill = priorRefill;
    const { deps, balanceModel, auditEntries } = makeAllowanceDeps({
      users: seededUsers(target),
      claimed: 3,
      auditEntry: entry,
      balance: { [TEST_ID]: { user: TEST_ID, tokenCredits: 5000000, autoRefillEnabled: true, refillAmount: 5000000, refillIntervalValue: 30, refillIntervalUnit: 'days', refillMode: 'reset', lastRefill: NOW } },
    });
    const result = await revokeFounding(deps, { user: target, grantedBy: GRANTED_BY, runId: 'revoke-2026-11-25-c1-test' });
    expect(result.plan).toBe('pro');
    expect(result.refillRestored.restored).toBe(true);
    expect(result.refillRestored.refill).toEqual(priorRefill);
    const balance = await balanceModel.findOne({ user: TEST_ID });
    expect(balance.tokenCredits).toBe(5000000);
    expect(balance.autoRefillEnabled).toBe(false);
    expect(balance.refillAmount).toBe(0);
    expect(balance.refillMode).toBe('add');
    expect(balance.lastRefill).toBe(PREVIOUS_PERIOD_END.toISOString());
    expect(auditEntries).toHaveLength(1);
    expect(auditEntries[0].metadata.refillRestored).toEqual(priorRefill);
    expect(auditEntries[0].metadata.allowanceClawedBack).toBe(false);
  });

  test('revoke of a pre-C1 grant disables the refill without touching the balance', async () => {
    const target = grantedTarget();
    const { deps, balanceModel } = makeAllowanceDeps({
      users: seededUsers(target),
      claimed: 3,
      auditEntry: grantAuditEntry(),
      balance: { [TEST_ID]: { user: TEST_ID, tokenCredits: 4000000, autoRefillEnabled: true, refillAmount: 5000000 } },
    });
    const result = await revokeFounding(deps, { user: target, grantedBy: GRANTED_BY, runId: 'revoke-2026-11-25-c1-pre' });
    expect(result.refillRestored.restored).toBe(true);
    expect(result.refillRestored.refill.autoRefillEnabled).toBe(false);
    expect(result.refillRestored.refill.refillAmount).toBe(0);
    const balance = await balanceModel.findOne({ user: TEST_ID });
    expect(balance.tokenCredits).toBe(4000000);
    expect(balance.autoRefillEnabled).toBe(false);
    expect(balance.refillAmount).toBe(0);
  });

  test('verify reports the balance and refill settings', async () => {
    const target = grantedTarget();
    const { deps } = makeAllowanceDeps({
      users: seededUsers(target),
      claimed: 3,
      auditEntry: grantAuditEntry(),
      balance: { [TEST_ID]: { user: TEST_ID, tokenCredits: 5000000, autoRefillEnabled: true, refillAmount: 5000000, refillIntervalValue: 30, refillIntervalUnit: 'days', refillMode: 'reset', lastRefill: NOW } },
    });
    const result = await verifyGrant(deps, { user: target });
    expect(result.plan).toBe('founding');
    expect(result.balance).toEqual({
      tokenCredits: 5000000,
      autoRefillEnabled: true,
      refillAmount: 5000000,
      refillIntervalValue: 30,
      refillIntervalUnit: 'days',
      refillMode: 'reset',
      lastRefill: NOW.toISOString(),
    });
  });

  test('operator subscription uses a synthetic id and a 30-day period', () => {
    const subscription = operatorSubscription(TEST_ID, NOW);
    expect(subscription.id).toBe(`operator-grant:${TEST_ID}`);
    expect(subscription.current_period_start).toBe(Math.floor(NOW.getTime() / 1000));
    expect(subscription.current_period_end).toBe(Math.floor(NOW.getTime() / 1000) + 30 * 24 * 60 * 60);
  });

  test('allowance period anchors to the original grant inside the window', () => {
    const anchor = new Date(NOW.getTime() - 10 * 24 * 60 * 60 * 1000);
    expect(allowancePeriodStart(NOW, anchor)).toEqual(anchor);
    expect(allowancePeriodStart(NOW, null)).toEqual(NOW);
    const old = new Date(NOW.getTime() - 40 * 24 * 60 * 60 * 1000);
    expect(allowancePeriodStart(NOW, old)).toEqual(NOW);
  });
});

describe('revokeFounding', () => {
  test('revokes a grant, restores the previous plan, and writes grant.removed', async () => {
    const target = grantedTarget();
    const revokeRunId = 'revoke-2026-11-25-c2-test';
    const { deps, counters, recordAuditEntry, auditEntries } = makeDeps({
      users: seededUsers(target),
      claimed: 3,
      auditEntry: grantAuditEntry(),
    });
    const result = await revokeFounding(deps, {
      user: target,
      grantedBy: GRANTED_BY,
      runId: revokeRunId,
    });
    expect(result.command).toBe('revoke');
    expect(result.runId).toBe(revokeRunId);
    expect(result.previousPlan).toBe('founding');
    expect(result.plan).toBe('pro');
    expect(result.status).toBe('trialing');
    expect(result.currentPeriodEnd).toBe(PREVIOUS_PERIOD_END.toISOString());
    expect(result.foundingLockedUntil).toBe('');
    expect(result.slotsLeftBefore).toBe(22);
    expect(result.slotsLeft).toBe(23);
    expect(result.auditAction).toBe('grant.removed');
    expect(target.subscriptionPlan).toBe('pro');
    expect(target.subscriptionStatus).toBe('trialing');
    expect(target.currentPeriodEnd).toEqual(PREVIOUS_PERIOD_END);
    expect(target.foundingLockedUntil).toBeUndefined();
    expect(target.save).toHaveBeenCalledTimes(1);
    expect(counters.claimed).toBe(2);
    expect(recordAuditEntry).toHaveBeenCalledTimes(1);
    expect(recordAuditEntry.mock.calls[0][1]).toEqual({ failClosed: true });
    expect(auditEntries).toHaveLength(1);
    const [entry] = auditEntries;
    expect(entry.action).toBe('grant.removed');
    expect(entry.outcome).toBe('success');
    expect(entry.actor).toEqual({ type: 'user', name: GRANTED_BY });
    expect(entry.target).toEqual({
      type: 'user',
      id: TEST_ID,
      name: 'e2e-test-20261118@example.com',
    });
    expect(entry.metadata.source).toBe('operator-revoke');
    expect(entry.metadata.script).toBe('grant-founding.js');
    expect(entry.metadata.grantedBy).toBe(GRANTED_BY);
    expect(entry.metadata.runId).toBe(revokeRunId);
    expect(entry.metadata.restoredPlan).toBe('pro');
    expect(entry.metadata.restoredStatus).toBe('trialing');
    expect(entry.metadata.slotsLeft).toBe('23');
  });

  test('refuses to revoke when there is no grant audit entry', async () => {
    const target = grantedTarget();
    const { deps, counters, recordAuditEntry } = makeDeps({
      users: seededUsers(target),
      claimed: 3,
      auditEntry: null,
    });
    await expectRefusal(
      revokeFounding(deps, { user: target, grantedBy: GRANTED_BY, runId: RUN_ID }),
      'no-grant-audit',
    );
    expect(target.subscriptionPlan).toBe('founding');
    expect(target.save).not.toHaveBeenCalled();
    expect(counters.claimed).toBe(3);
    expect(recordAuditEntry).not.toHaveBeenCalled();
  });

  test('refuses to revoke a Stripe-owned grant and a non-Founding user', async () => {
    const stripeTarget = grantedTarget();
    stripeTarget.stripeSubscriptionId = 'sub_test123';
    const stripeDeps = makeDeps({ users: seededUsers(stripeTarget), claimed: 3 });
    await expectRefusal(
      revokeFounding(stripeDeps.deps, { user: stripeTarget, grantedBy: GRANTED_BY, runId: RUN_ID }),
      'stripe-subscription',
    );
    expect(stripeTarget.save).not.toHaveBeenCalled();
    const freeTarget = makeUser();
    const freeDeps = makeDeps({ users: seededUsers(freeTarget), claimed: 2 });
    await expectRefusal(
      revokeFounding(freeDeps.deps, { user: freeTarget, grantedBy: GRANTED_BY, runId: RUN_ID }),
      'not-founding',
    );
    expect(freeTarget.save).not.toHaveBeenCalled();
  });
});

describe('verifyGrant', () => {
  test('reports the plan, slots left, and latest audit without writing anything', async () => {
    const target = grantedTarget();
    const { deps, counters, recordAuditEntry } = makeDeps({
      users: seededUsers(target),
      claimed: 3,
      auditEntry: grantAuditEntry(),
    });
    const result = await verifyGrant(deps, { user: target });
    expect(result.command).toBe('verify');
    expect(result.plan).toBe('founding');
    expect(result.status).toBe('active');
    expect(result.currentPeriodEnd).toBe(addMonths(NOW, 1).toISOString());
    expect(result.foundingLockedUntil).toBe(addMonths(NOW, LOCK_MONTHS).toISOString());
    expect(result.slotsLeft).toBe(22);
    expect(result.latestAudit).toEqual({
      action: 'grant.assigned',
      createdAt: NOW.toISOString(),
      actorName: GRANTED_BY,
      grantedBy: GRANTED_BY,
      runId: RUN_ID,
    });
    expect(target.save).not.toHaveBeenCalled();
    expect(counters.claimed).toBe(3);
    expect(counters.updateOne).not.toHaveBeenCalled();
    expect(counters.findOneAndUpdate).not.toHaveBeenCalled();
    expect(recordAuditEntry).not.toHaveBeenCalled();
  });

  test('reports no audit line for a user with no grant history', async () => {
    const target = makeUser({ _id: FREECAP_ID, email: 'e2e-freecap-20261118@example.com', subscriptionPlan: 'free', subscriptionStatus: 'free', currentPeriodEnd: null });
    const { deps } = makeDeps({ users: seededUsers(target), claimed: 2, auditEntry: null });
    const result = await verifyGrant(deps, { user: target });
    expect(result.plan).toBe('free');
    expect(result.status).toBe('free');
    expect(result.slotsLeft).toBe(23);
    expect(result.latestAudit).toBeNull();
  });

  test('rejects an unknown user', async () => {
    const { deps } = makeDeps({ users: seededUsers(makeUser()), claimed: 2 });
    await expectRefusal(verifyGrant(deps, { user: null }), 'user-not-found');
  });
});

describe('slot counter', () => {
  test('foundingSlotsLeft repairs a drifted stored counter from the real count', async () => {
    const target = makeUser();
    const { deps, counters } = makeDeps({ users: seededUsers(target), claimed: 5 });
    await expect(foundingSlotsLeft(deps.counters, deps.User, SLOT_LIMIT)).resolves.toBe(23);
    expect(counters.claimed).toBe(2);
    expect(counters.updateOne).toHaveBeenCalledWith(
      { _id: 'foundingSlots' },
      { $set: { claimed: 2 } },
      { upsert: true },
    );
  });

  test('claimFoundingSlot repairs a full counter when real usage is below the limit', async () => {
    const target = makeUser();
    const { deps, counters } = makeDeps({ users: seededUsers(target), claimed: 25 });
    await expect(claimFoundingSlot(deps.counters, deps.User, SLOT_LIMIT)).resolves.toBe(true);
    expect(counters.claimed).toBe(3);
  });

  test('claimFoundingSlot refuses when the counter and real usage are both full', async () => {
    const full = Array.from({ length: 25 }, (_, i) =>
      makeUser({
        _id: `seed-founding-${i}`,
        email: `seed-founding-${i}@example.com`,
        subscriptionPlan: 'founding',
        subscriptionStatus: 'active',
      }),
    );
    const { deps, counters } = makeDeps({ users: full, claimed: 25 });
    await expect(claimFoundingSlot(deps.counters, deps.User, SLOT_LIMIT)).resolves.toBe(false);
    expect(counters.claimed).toBe(25);
  });

  test('releaseFoundingSlot releases one slot and never goes below zero', async () => {
    const { deps, counters } = makeDeps({ users: seededUsers(makeUser()), claimed: 3 });
    await releaseFoundingSlot(deps.counters);
    expect(counters.claimed).toBe(2);
    const empty = makeDeps({ users: seededUsers(makeUser()), claimed: 0 });
    await releaseFoundingSlot(empty.deps.counters);
    expect(empty.counters.claimed).toBe(0);
  });
});

describe('target resolution and lookup', () => {
  test('parseArgs reads --key value pairs and --flag switches', () => {
    expect(parseArgs(['grant', '--email', 'a@b.com', '--granted-by', 'Op Name', '--force'])).toEqual({
      _: ['grant'],
      email: 'a@b.com',
      'granted-by': 'Op Name',
      force: 'true',
    });
    expect(parseArgs(['verify', '--user-id', TEST_ID])).toEqual({
      _: ['verify'],
      'user-id': TEST_ID,
    });
    expect(parseArgs([])).toEqual({ _: [] });
  });

  test('resolveTarget accepts exactly one of --email or --user-id', () => {
    expect(resolveTarget({ email: 'a@b.com' })).toEqual({ email: 'a@b.com' });
    expect(resolveTarget({ 'user-id': TEST_ID })).toEqual({ userId: TEST_ID });
  });

  test('resolveTarget rejects both, malformed, and missing targets', () => {
    expectSyncRefusal(() => resolveTarget({ email: 'a@b.com', 'user-id': TEST_ID }), 'bad-target');
    expectSyncRefusal(() => resolveTarget({ email: 'not-an-email' }), 'bad-target');
    expectSyncRefusal(() => resolveTarget({ 'user-id': 'xyz' }), 'bad-target');
    expectSyncRefusal(() => resolveTarget({}), 'bad-target');
  });

  test('findUser looks up by email or by id', async () => {
    const target = makeUser();
    const { deps, User } = makeDeps({ users: seededUsers(target), claimed: 2 });
    await expect(findUser(User, { email: 'e2e-test-20261118@example.com' })).resolves.toBe(target);
    expect(User.findOne).toHaveBeenCalledWith({ email: 'e2e-test-20261118@example.com' });
    expect(User.findById).not.toHaveBeenCalled();
    await expect(findUser(User, { userId: TEST_ID })).resolves.toBe(target);
    expect(User.findById).toHaveBeenCalledWith(TEST_ID);
    await expect(findUser(User, { email: 'missing@example.com' })).resolves.toBeNull();
  });

  test('findLatestGrantAudit returns the newest grant line for the user', async () => {
    const { deps, auditLogs } = makeDeps({
      users: seededUsers(makeUser()),
      claimed: 2,
      auditEntry: grantAuditEntry(),
    });
    await expect(findLatestGrantAudit(deps.auditLogs, TEST_ID)).resolves.toEqual(grantAuditEntry());
    expect(auditLogs.findOne).toHaveBeenCalledWith(
      { action: { $in: ['grant.assigned', 'grant.removed'] }, 'target.id': TEST_ID },
      { sort: { createdAt: -1 } },
    );
    const none = makeDeps({ users: seededUsers(makeUser()), claimed: 2, auditEntry: null });
    await expect(findLatestGrantAudit(none.deps.auditLogs, TEST_ID)).resolves.toBeNull();
  });

  test('addMonths shifts by whole months', () => {
    expect(addMonths(new Date('2026-11-25T07:00:00.000Z'), 1)).toEqual(
      new Date('2026-12-25T07:00:00.000Z'),
    );
    expect(addMonths(new Date('2026-11-25T07:00:00.000Z'), 12)).toEqual(
      new Date('2027-11-25T07:00:00.000Z'),
    );
  });
});
