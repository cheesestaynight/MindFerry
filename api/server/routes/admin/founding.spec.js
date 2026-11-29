// Operator Founding grant/revoke endpoints (admin dashboard, Phase 1).
//
// HTTP layer over the real grantFounding / revokeFounding functions, with
// stateful in-memory fakes for the models. No live MongoDB, no Stripe, no
// network. Covers: grant credits exactly once per period, re-grant refusal,
// no-slots refusal, revoke restores the previous plan + slot + refill and
// never claws tokens back, and failure leaves the user untouched.
const express = require('express');
const request = require('supertest');

const SLOT_LIMIT = 25;
const ADMIN_ID = '6ab749ca509ec21a7a2594e9';
const OWNER_ID = '6ab749ca509ec21a7a2594e9';
const TARGET_ID = '6afd144d348bb445c8fdc292';

// Shared mutable harness state, reset before every test. The jest.mock
// factories below close over this object, so the router (required once)
// always sees the current test's fakes.
const harness = {
  users: [],
  balances: new Map(),
  txs: [],
  stripeEvents: [],
  auditEntries: [],
  counterClaimed: 1,
  grantAiAllowance: null,
  recordAuditEntry: null,
  invalidateCache: null,
};

function makeUser(overrides = {}) {
  const user = {
    _id: TARGET_ID,
    email: 'partner@example.com',
    name: 'Partner',
    subscriptionPlan: 'pro',
    subscriptionStatus: 'trialing',
    currentPeriodEnd: new Date('2026-11-18T14:16:59.000Z'),
    trialEnd: null,
    graceUntil: null,
    foundingLockedUntil: null,
    stripeSubscriptionId: null,
    ...overrides,
  };
  user.save = jest.fn(async () => user);
  return user;
}

function makeUserModel() {
  return {
    findById: jest.fn(
      async (id) => harness.users.find((u) => String(u._id) === String(id)) || null,
    ),
    countDocuments: jest.fn(
      async (filter) =>
        harness.users.filter((u) => u.subscriptionPlan === filter.subscriptionPlan).length,
    ),
  };
}

function makeCounters() {
  return {
    findOne: jest.fn(async () => ({ _id: 'foundingSlots', claimed: harness.counterClaimed })),
    findOneAndUpdate: jest.fn(async (filter, update) => {
      if (
        filter.claimed &&
        typeof filter.claimed.$lt === 'number' &&
        harness.counterClaimed >= filter.claimed.$lt
      ) {
        return null;
      }
      if (update?.$inc?.claimed) {
        harness.counterClaimed += update.$inc.claimed;
      }
      return { _id: 'foundingSlots', claimed: harness.counterClaimed };
    }),
    updateOne: jest.fn(async (_filter, update) => {
      if (update?.$inc?.claimed) {
        harness.counterClaimed += update.$inc.claimed;
      }
      if (update?.$set && typeof update.$set.claimed === 'number') {
        harness.counterClaimed = update.$set.claimed;
      }
      return {};
    }),
  };
}

function makeAuditLogs() {
  return {
    findOne: jest.fn(async (filter) => {
      const actions = filter.action?.$in || [];
      const targetId = filter['target.id'];
      const matches = harness.auditEntries
        .filter((e) => actions.includes(e.action) && String(e.target.id) === String(targetId))
        .sort((a, b) => b.createdAt - a.createdAt);
      return matches[0] || null;
    }),
  };
}

function makeBalanceModel() {
  return {
    findOne: jest.fn(async ({ user }) => harness.balances.get(String(user)) || null),
    updateOne: jest.fn(async ({ user }, update, options) => {
      const id = String(user);
      let doc = harness.balances.get(id);
      if (!doc && options?.upsert) {
        doc = { user: id, tokenCredits: 0 };
        harness.balances.set(id, doc);
      }
      if (!doc) {
        return {};
      }
      if (update.$set) {
        Object.assign(doc, update.$set);
      }
      if (update.$unset) {
        for (const key of Object.keys(update.$unset)) {
          delete doc[key];
        }
      }
      return {};
    }),
  };
}

function makeTransactionModel() {
  return {
    findOne: jest.fn(
      async (filter) =>
        harness.txs.find(
          (t) =>
            String(t.user) === String(filter.user) &&
            t.context === filter.context &&
            t.rawAmount === filter.rawAmount &&
            t.createdAt >= filter.createdAt.$gte,
        ) || null,
    ),
  };
}

function makeStripeEventModel() {
  return {
    findOne: jest.fn(
      async ({ eventId }) => harness.stripeEvents.find((e) => e.eventId === eventId) || null,
    ),
  };
}

const mockUserModel = makeUserModel();
const mockCounters = makeCounters();
const mockAuditLogs = makeAuditLogs();
const mockBalanceModel = makeBalanceModel();
const mockTransactionModel = makeTransactionModel();
const mockStripeEventModel = makeStripeEventModel();
const mockRecordAuditEntry = jest.fn(async (entry) => {
  const doc = { _id: `audit-${harness.auditEntries.length + 1}`, createdAt: new Date(), ...entry };
  harness.auditEntries.push(doc);
  return doc;
});
const mockInvalidateCache = jest.fn(async () => undefined);
// Simulates the real grantAiAllowance: claims the period once, writes the
// billing transaction and tops the balance up by exactly 5,000,000.
const mockGrantAiAllowance = jest.fn(async (userId, _plan, subscription) => {
  const claimKey = `ai-allowance:${subscription.id}:${subscription.current_period_start}`;
  if (harness.stripeEvents.some((e) => e.eventId === claimKey)) {
    return;
  }
  harness.stripeEvents.push({ eventId: claimKey });
  harness.txs.push({
    user: String(userId),
    context: 'billing',
    rawAmount: 5000000,
    createdAt: new Date(),
  });
  const balance = harness.balances.get(String(userId));
  if (balance) {
    balance.tokenCredits = (balance.tokenCredits ?? 0) + 5000000;
  }
});

jest.mock('~/server/middleware/roles/capabilities', () => ({
  requireCapability: () => (_req, _res, next) => next(),
}));
jest.mock('~/server/middleware', () => ({
  requireJwtAuth: (_req, _res, next) => next(),
}));
jest.mock('~/models', () => ({ recordAuditEntry: (...args) => mockRecordAuditEntry(...args) }));
jest.mock('../billing', () => ({ grantAiAllowance: (...args) => mockGrantAiAllowance(...args) }));
jest.mock('@librechat/data-schemas', () => ({
  SystemCapabilities: { ACCESS_ADMIN: 'access:admin', MANAGE_USERS: 'manage:users' },
  createModels: () => ({
    User: mockUserModel,
    Balance: mockBalanceModel,
    Transaction: mockTransactionModel,
    StripeEvent: mockStripeEventModel,
  }),
}));
jest.mock('@librechat/api', () => ({
  FOUNDING_LOCK_MONTHS: 12,
  FOUNDING_SLOT_LIMIT: 25,
  invalidateCachedAuthUserDoc: (...args) => mockInvalidateCache(...args),
}));
jest.mock('~/cache', () => ({ getLogStores: jest.fn(() => ({})) }));
jest.mock('librechat-data-provider', () => ({ CacheKeys: { AUTH_USER_DOC: 'authUserDoc' } }));
jest.mock('~/utils/logger', () => ({
  debug: jest.fn(),
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
}));
jest.mock('mongoose', () => ({
  connection: {
    db: {
      collection: (name) => (name === 'counters' ? mockCounters : mockAuditLogs),
    },
  },
}));

harness.grantAiAllowance = mockGrantAiAllowance;
harness.recordAuditEntry = mockRecordAuditEntry;
harness.invalidateCache = mockInvalidateCache;

const router = require('./billing');

function createApp() {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = { _id: ADMIN_ID, id: ADMIN_ID, name: 'Admin Operator', email: 'admin@example.com' };
    next();
  });
  app.use('/admin/users', router);
  app.use((err, _req, res, _next) =>
    res.status(500).json({ error: 'test-error', detail: err.message }),
  );
  return app;
}

function seedTarget(overrides = {}) {
  const target = makeUser(overrides);
  harness.users = [
    makeUser({
      _id: OWNER_ID,
      email: 'innovatorslab.sky@gmail.com',
      subscriptionPlan: 'founding',
      subscriptionStatus: 'active',
      currentPeriodEnd: new Date('2026-12-19T20:46:52.118Z'),
      foundingLockedUntil: new Date('2027-11-19T20:40:08.552Z'),
    }),
    target,
  ];
  harness.balances = new Map([
    [
      TARGET_ID,
      {
        user: TARGET_ID,
        tokenCredits: 1000,
        autoRefillEnabled: false,
        refillAmount: 0,
        refillIntervalValue: null,
        refillIntervalUnit: null,
        refillMode: null,
        lastRefill: null,
      },
    ],
  ]);
  return target;
}

function resetHarness() {
  harness.users = [];
  harness.balances = new Map();
  harness.txs = [];
  harness.stripeEvents = [];
  harness.auditEntries = [];
  harness.counterClaimed = 1;
  jest.clearAllMocks();
}

beforeEach(() => {
  resetHarness();
});

describe('POST /admin/users/:id/founding-grant', () => {
  it('grants Founding, credits exactly 5,000,000 once, enables refill, claims one slot', async () => {
    const target = seedTarget();
    const app = createApp();

    const res = await request(app).post(`/admin/users/${TARGET_ID}/founding-grant`).send({});

    expect(res.status).toBe(200);
    expect(res.body.plan).toBe('founding');
    expect(res.body.status).toBe('active');
    expect(res.body.previousPlan).toBe('pro');
    expect(res.body.slotsLeftBefore).toBe(24);
    expect(res.body.slotsLeft).toBe(23);
    expect(res.body.allowance.credited).toBe(true);
    expect(res.body.allowance.amount).toBe(5000000);
    expect(res.body.allowance.balanceBefore).toBe(1000);
    expect(res.body.allowance.balanceAfter).toBe(5001000);
    expect(res.body.refillEnabled).toBe(true);
    expect(res.body.auditAction).toBe('grant.assigned');
    expect(target.subscriptionPlan).toBe('founding');
    expect(target.foundingLockedUntil).not.toBeNull();
    const balance = harness.balances.get(TARGET_ID);
    expect(balance.autoRefillEnabled).toBe(true);
    expect(balance.refillAmount).toBe(5000000);
    expect(balance.refillIntervalValue).toBe(30);
    expect(balance.refillIntervalUnit).toBe('days');
    expect(balance.refillMode).toBe('reset');
    expect(harness.auditEntries).toHaveLength(1);
    expect(harness.auditEntries[0].action).toBe('grant.assigned');
    expect(harness.auditEntries[0].actor.name).toBe('Admin Operator');
    expect(mockInvalidateCache).toHaveBeenCalledWith(expect.anything(), { userId: TARGET_ID });
  });

  it('records an explicit grantedBy in the audit line', async () => {
    seedTarget();
    const app = createApp();

    const res = await request(app)
      .post(`/admin/users/${TARGET_ID}/founding-grant`)
      .send({ grantedBy: 'Kem Operator' });

    expect(res.status).toBe(200);
    expect(harness.auditEntries[0].actor.name).toBe('Kem Operator');
  });

  it('refuses a second grant without force and credits nothing twice', async () => {
    seedTarget();
    const app = createApp();
    await request(app).post(`/admin/users/${TARGET_ID}/founding-grant`).send({});
    const txCount = harness.txs.length;
    mockGrantAiAllowance.mockClear();

    const res = await request(app).post(`/admin/users/${TARGET_ID}/founding-grant`).send({});

    expect(res.status).toBe(409);
    expect(res.body.error).toBe('already-founding');
    expect(harness.txs).toHaveLength(txCount);
    expect(mockGrantAiAllowance).not.toHaveBeenCalled();
  });

  it('re-grants with force but does not credit the allowance twice in the same period', async () => {
    const target = seedTarget();
    const app = createApp();
    await request(app).post(`/admin/users/${TARGET_ID}/founding-grant`).send({});
    const balanceBefore = harness.balances.get(TARGET_ID).tokenCredits;
    mockGrantAiAllowance.mockClear();

    const res = await request(app)
      .post(`/admin/users/${TARGET_ID}/founding-grant`)
      .send({ force: true });

    expect(res.status).toBe(200);
    expect(res.body.plan).toBe('founding');
    expect(res.body.allowance.credited).toBe(false);
    expect(res.body.allowance.skipped).toBe('refill-already-enabled');
    expect(harness.balances.get(TARGET_ID).tokenCredits).toBe(balanceBefore);
    expect(target.subscriptionPlan).toBe('founding');
  });

  it('refuses when no Founding slots are left', async () => {
    const target = seedTarget();
    // The script reconciles the counter against the real Founding count, so
    // a full house needs 25 actual Founding users, not just a high counter.
    for (let i = 0; i < 24; i += 1) {
      harness.users.push(
        makeUser({
          _id: `6afda7108a70bcebad90e9${String(i).padStart(2, '0')}`,
          email: `founding-${i}@example.com`,
          subscriptionPlan: 'founding',
          subscriptionStatus: 'active',
        }),
      );
    }
    harness.counterClaimed = SLOT_LIMIT;
    const app = createApp();

    const res = await request(app).post(`/admin/users/${TARGET_ID}/founding-grant`).send({});

    expect(res.status).toBe(409);
    expect(res.body.error).toBe('no-slots-left');
    expect(target.subscriptionPlan).toBe('pro');
    expect(harness.txs).toHaveLength(0);
  });

  it('answers 404 for an unknown user', async () => {
    seedTarget();
    const app = createApp();

    const res = await request(app)
      .post('/admin/users/6afd144d348bb445c8fdc299/founding-grant')
      .send({});

    expect(res.status).toBe(404);
    expect(res.body.error).toBe('user-not-found');
  });

  it('refuses a user with a Stripe subscription', async () => {
    seedTarget({ stripeSubscriptionId: 'sub_test_123' });
    const app = createApp();

    const res = await request(app).post(`/admin/users/${TARGET_ID}/founding-grant`).send({});

    expect(res.status).toBe(400);
    expect(res.body.error).toBe('stripe-subscription');
    expect(harness.txs).toHaveLength(0);
  });

  it('rolls the user and the slot back when the allowance credit fails', async () => {
    const target = seedTarget();
    mockGrantAiAllowance.mockRejectedValueOnce(new Error('stripeEvent write failed'));
    const app = createApp();

    const res = await request(app).post(`/admin/users/${TARGET_ID}/founding-grant`).send({});

    expect(res.status).toBe(500);
    expect(res.body.error).toBe('allowance-failed');
    expect(res.body.message).toBe('Failed to credit the Founding allowance');
    expect(target.subscriptionPlan).toBe('pro');
    expect(target.subscriptionStatus).toBe('trialing');
    expect(harness.counterClaimed).toBe(1);
    expect(harness.txs).toHaveLength(0);
  });

  it('rejects a non-string grantedBy', async () => {
    seedTarget();
    const app = createApp();

    const res = await request(app)
      .post(`/admin/users/${TARGET_ID}/founding-grant`)
      .send({ grantedBy: 42 });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe('bad-granted-by');
  });
});

describe('POST /admin/users/:id/founding-revoke', () => {
  it('revokes an operator grant: restores the previous plan, releases the slot, keeps the tokens', async () => {
    const target = seedTarget();
    const app = createApp();
    await request(app).post(`/admin/users/${TARGET_ID}/founding-grant`).send({});
    const balanceAfterGrant = harness.balances.get(TARGET_ID).tokenCredits;
    expect(balanceAfterGrant).toBe(5001000);

    const res = await request(app).post(`/admin/users/${TARGET_ID}/founding-revoke`).send({});

    expect(res.status).toBe(200);
    expect(res.body.previousPlan).toBe('founding');
    expect(res.body.plan).toBe('pro');
    expect(res.body.status).toBe('trialing');
    expect(res.body.slotsLeftBefore).toBe(23);
    expect(res.body.slotsLeft).toBe(24);
    expect(res.body.allowanceClawedBack).toBe(false);
    expect(res.body.auditAction).toBe('grant.removed');
    expect(target.subscriptionPlan).toBe('pro');
    expect(target.foundingLockedUntil).toBeFalsy();
    expect(harness.balances.get(TARGET_ID).tokenCredits).toBe(balanceAfterGrant);
    const balance = harness.balances.get(TARGET_ID);
    expect(balance.autoRefillEnabled).toBe(false);
    expect(balance.refillAmount).toBe(0);
    expect(harness.counterClaimed).toBe(1);
    expect(harness.auditEntries).toHaveLength(2);
    expect(harness.auditEntries[1].action).toBe('grant.removed');
    expect(mockInvalidateCache).toHaveBeenCalledWith(expect.anything(), { userId: TARGET_ID });
  });

  it('refuses to revoke a user who is not on Founding', async () => {
    seedTarget();
    const app = createApp();

    const res = await request(app).post(`/admin/users/${TARGET_ID}/founding-revoke`).send({});

    expect(res.status).toBe(409);
    expect(res.body.error).toBe('not-founding');
  });

  it('refuses to revoke when no operator grant audit entry exists', async () => {
    seedTarget({ subscriptionPlan: 'founding', subscriptionStatus: 'active' });
    const app = createApp();

    const res = await request(app).post(`/admin/users/${TARGET_ID}/founding-revoke`).send({});

    expect(res.status).toBe(409);
    expect(res.body.error).toBe('no-grant-audit');
  });

  it('answers 404 for an unknown user', async () => {
    seedTarget();
    const app = createApp();

    const res = await request(app)
      .post('/admin/users/6afd144d348bb445c8fdc299/founding-revoke')
      .send({});

    expect(res.status).toBe(404);
    expect(res.body.error).toBe('user-not-found');
  });
});
