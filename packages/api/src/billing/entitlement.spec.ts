import { getEntitlement, isProActive, type EntitlementUser } from './entitlement';

const NOW = new Date('2026-11-17T12:00:00.000Z');
const FUTURE = new Date('2026-12-17T12:00:00.000Z');
const PAST = new Date('2026-10-17T12:00:00.000Z');

const freeUser: EntitlementUser = {};
const proUser: EntitlementUser = {
  subscriptionPlan: 'pro',
  subscriptionStatus: 'active',
  currentPeriodEnd: FUTURE,
};
const foundingUser: EntitlementUser = {
  subscriptionPlan: 'founding',
  subscriptionStatus: 'active',
  currentPeriodEnd: FUTURE,
  foundingLockedUntil: new Date('2027-11-17T12:00:00.000Z'),
};
const trialUser: EntitlementUser = {
  subscriptionPlan: 'pro',
  subscriptionStatus: 'trialing',
  currentPeriodEnd: FUTURE,
  trialEnd: FUTURE,
};

describe('getEntitlement', () => {
  it('defaults a user with no subscription fields to Free', () => {
    const e = getEntitlement(freeUser, NOW);
    expect(e.plan).toBe('free');
    expect(e.status).toBe('free');
    expect(e.isPro).toBe(false);
    expect(e.libraryCap).toBe(25);
    expect(e.canAskLibrary).toBe(false);
    expect(e.canNewsletter).toBe(false);
    expect(e.canExport).toBe(false);
    expect(e.canArchiveSearch).toBe(false);
    expect(e.aiCreditsMonthly).toBe(500_000);
    expect(e.aiCreditsDailyBurst).toBe(50_000);
  });

  it('gives an active Pro user full access and the Pro AI allowance', () => {
    const e = getEntitlement(proUser, NOW);
    expect(e.isPro).toBe(true);
    expect(e.libraryCap).toBe(Number.POSITIVE_INFINITY);
    expect(e.canAskLibrary).toBe(true);
    expect(e.canNewsletter).toBe(true);
    expect(e.canExport).toBe(true);
    expect(e.canArchiveSearch).toBe(true);
    expect(e.aiCreditsMonthly).toBe(5_000_000);
    expect(e.aiCreditsDailyBurst).toBe(500_000);
  });

  it('gives a founding user full access and the Pro AI allowance', () => {
    const e = getEntitlement(foundingUser, NOW);
    expect(e.isPro).toBe(true);
    expect(e.aiCreditsMonthly).toBe(5_000_000);
    expect(e.libraryCap).toBe(Number.POSITIVE_INFINITY);
  });

  it('gives a trial user Pro access and the Pro AI allowance', () => {
    const e = getEntitlement(trialUser, NOW);
    expect(e.isPro).toBe(true);
    expect(e.inTrial).toBe(true);
    expect(e.aiCreditsMonthly).toBe(5_000_000);
  });

  it('drops a trial user to Free once trialEnd has passed', () => {
    const ended: EntitlementUser = { ...trialUser, trialEnd: PAST, currentPeriodEnd: PAST };
    const e = getEntitlement(ended, NOW);
    expect(e.isPro).toBe(false);
    expect(e.inTrial).toBe(false);
    expect(e.aiCreditsMonthly).toBe(500_000);
    expect(e.libraryCap).toBe(25);
  });

  it('keeps Pro until period end after cancel, then drops to Free', () => {
    const canceled: EntitlementUser = {
      ...proUser,
      subscriptionStatus: 'canceled',
      currentPeriodEnd: FUTURE,
    };
    expect(getEntitlement(canceled, NOW).isPro).toBe(true);
    const expired: EntitlementUser = { ...canceled, currentPeriodEnd: PAST };
    expect(getEntitlement(expired, NOW).isPro).toBe(false);
  });

  it('keeps Pro during the past-due grace window, then drops to Free', () => {
    const grace: EntitlementUser = {
      ...proUser,
      subscriptionStatus: 'past_due',
      graceUntil: FUTURE,
    };
    const e = getEntitlement(grace, NOW);
    expect(e.isPro).toBe(true);
    expect(e.inGrace).toBe(true);
    const expired: EntitlementUser = { ...grace, graceUntil: PAST };
    expect(getEntitlement(expired, NOW).isPro).toBe(false);
  });

  it('gives no Pro access for an incomplete subscription', () => {
    const incomplete: EntitlementUser = {
      subscriptionPlan: 'pro',
      subscriptionStatus: 'incomplete',
      currentPeriodEnd: FUTURE,
    };
    expect(isProActive(incomplete, NOW)).toBe(false);
    expect(getEntitlement(incomplete, NOW).aiCreditsMonthly).toBe(500_000);
  });
});
