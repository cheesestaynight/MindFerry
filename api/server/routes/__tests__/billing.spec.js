// A2: Founding checkout must carry the same 14-day trial as Pro.
// The Stripe client is mocked; no network call and no payment is made.
const express = require('express');
const request = require('supertest');

const mockCreateCheckoutSession = jest.fn(async () => ({
  id: 'cs_test_trial',
  url: 'https://checkout.stripe.test/pay/cs_test_trial',
}));
const mockCreateCustomer = jest.fn(async () => ({ id: 'cus_test_123' }));
const mockUserSave = jest.fn(async () => {});
const mockUser = {
  _id: '507f1f77bcf86cd799439011',
  email: 'test@example.com',
  stripeCustomerId: undefined,
  foundingSlotClaimed: false,
  save: mockUserSave,
};
const mockUserModel = {
  // Mongoose: findById() returns a Query; .select() resolves to the user.
  findById: jest.fn(() => ({ select: jest.fn(async () => mockUser) })),
  countDocuments: jest.fn(async () => 0),
};
const mockCounters = {
  findOne: jest.fn(async () => ({ claimed: 0 })),
  findOneAndUpdate: jest.fn(async () => ({ claimed: 1 })),
  updateOne: jest.fn(async () => ({})),
};

jest.mock('stripe', () =>
  jest.fn().mockImplementation(() => ({
    checkout: { sessions: { create: (...args) => mockCreateCheckoutSession(...args) } },
    customers: { create: (...args) => mockCreateCustomer(...args) },
    subscriptions: { retrieve: jest.fn(async () => ({})) },
    billingPortal: { sessions: { create: jest.fn(async () => ({ url: 'https://billing.stripe.test/portal' })) } },
    webhooks: { constructEvent: jest.fn(() => ({})) },
  })),
);
jest.mock('../../middleware/requireJwtAuth', () => (_req, _res, next) => next());
jest.mock('../../../models', () => ({ createTransaction: jest.fn() }));
jest.mock('../../../server/services/Config', () => ({ getAppConfig: jest.fn(async () => ({})) }));
jest.mock('../../../utils/logger', () => ({
  debug: jest.fn(),
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
}));
jest.mock('@librechat/data-schemas', () => ({
  createModels: () => ({ User: mockUserModel, StripeEvent: { findOne: jest.fn() } }),
}));
jest.mock('mongoose', () => ({
  connection: { db: { collection: () => mockCounters } },
}));
jest.mock('@librechat/api', () => {
  const actual = jest.requireActual('@librechat/api');
  return {
    ...actual,
    getEntitlement: jest.fn(() => ({ plan: 'free' })),
    getBalanceConfig: jest.fn(() => ({})),
  };
});

const billingRouter = require('../billing');

function createApp() {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = { _id: '507f1f77bcf86cd799439011', id: '507f1f77bcf86cd799439011' };
    next();
  });
  app.use('/billing', billingRouter);
  app.use((err, _req, _res, next) => {
    console.log('[TEST APP ERROR]', err && err.stack ? err.stack : err);
    next(err);
  });
  return app;
}

describe('POST /billing/checkout trial', () => {
  beforeAll(() => {
    process.env.STRIPE_SECRET_KEY = 'sk_test_fake';
    process.env.STRIPE_PRICE_FOUNDING_MONTHLY = 'price_test_founding';
    process.env.STRIPE_PRICE_PRO_MONTHLY = 'price_test_pro';
    process.env.STRIPE_PRICE_PRO_YEARLY = 'price_test_pro_yearly';
  });

  beforeEach(() => {
    jest.clearAllMocks();
    mockUser.stripeCustomerId = undefined;
    mockUser.foundingSlotClaimed = false;
  });

  it('attaches trial_period_days=14 to a Founding checkout session', async () => {
    const app = createApp();
    const res = await request(app).post('/billing/checkout').send({ plan: 'founding' });
    expect(res.status).toBe(200);
    expect(res.body.url).toBe('https://checkout.stripe.test/pay/cs_test_trial');
    expect(mockCreateCheckoutSession).toHaveBeenCalledTimes(1);
    const params = mockCreateCheckoutSession.mock.calls[0][0];
    expect(params.mode).toBe('subscription');
    expect(params.line_items).toEqual([{ price: 'price_test_founding', quantity: 1 }]);
    expect(params.subscription_data.trial_period_days).toBe(14);
  });

  it('keeps trial_period_days=14 on a Pro checkout session', async () => {
    const app = createApp();
    const res = await request(app).post('/billing/checkout').send({ plan: 'pro' });
    expect(res.status).toBe(200);
    expect(mockCreateCheckoutSession).toHaveBeenCalledTimes(1);
    const params = mockCreateCheckoutSession.mock.calls[0][0];
    expect(params.line_items).toEqual([{ price: 'price_test_pro', quantity: 1 }]);
    expect(params.subscription_data.trial_period_days).toBe(14);
  });
});

// A3 (finish-line): the Founding counter must be computed from the number of
// users with a REAL Founding grant, excluding test transactions. In the live
// data that is 2 real grants while the stored counter reads 4, because two
// abandoned/test checkouts claimed a slot without ever creating a grant.
describe('GET /billing/plans - Founding counter (A3)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockUserModel.countDocuments.mockResolvedValue(2);
    mockCounters.findOne.mockResolvedValue({ claimed: 4 });
  });

  it('reads 2 claimed and repairs the stored counter from 4 to 2', async () => {
    const res = await request(createApp()).get('/billing/plans');
    expect(res.status).toBe(200);
    const founding = res.body.plans.find((plan) => plan.id === 'founding');
    expect(founding).toMatchObject({ slots: 25, slotsLeft: 23 });
    expect(mockCounters.updateOne).toHaveBeenCalledWith(
      { _id: 'foundingSlots' },
      { $set: { claimed: 2 } },
      { upsert: true },
    );
    expect(await billingRouter.reconcileFoundingCounter()).toBe(2);
  });

  it('does not rewrite the stored counter when it already reads 2', async () => {
    mockCounters.findOne.mockResolvedValue({ claimed: 2 });
    const res = await request(createApp()).get('/billing/plans');
    expect(res.status).toBe(200);
    const founding = res.body.plans.find((plan) => plan.id === 'founding');
    expect(founding).toMatchObject({ slots: 25, slotsLeft: 23 });
    expect(mockCounters.updateOne).not.toHaveBeenCalled();
  });
});
