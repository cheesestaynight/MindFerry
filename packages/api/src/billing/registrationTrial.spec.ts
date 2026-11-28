import { TRIAL_DAYS } from './pricing';
import { getEntitlement } from './entitlement';
import { getRegistrationTrial } from './registrationTrial';

describe('getRegistrationTrial (B4 onboarding trial)', () => {
  it('grants a Pro trial ending TRIAL_DAYS after registration', () => {
    const now = new Date('2026-11-24T00:00:00.000Z');
    const trial = getRegistrationTrial(now);
    expect(trial.subscriptionPlan).toBe('pro');
    expect(trial.subscriptionStatus).toBe('trialing');
    expect(trial.trialEnd.getTime()).toBe(now.getTime() + TRIAL_DAYS * 24 * 60 * 60 * 1000);
  });

  it('makes a new registrant Pro with Ask access until the trial ends', () => {
    const trial = getRegistrationTrial(new Date());
    const entitlement = getEntitlement({
      subscriptionPlan: trial.subscriptionPlan,
      subscriptionStatus: trial.subscriptionStatus,
      trialEnd: trial.trialEnd,
    });
    expect(entitlement.isPro).toBe(true);
    expect(entitlement.canAskLibrary).toBe(true);
  });

  it('does not stay Pro after the trial ends', () => {
    const past = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const entitlement = getEntitlement({
      subscriptionPlan: 'pro',
      subscriptionStatus: 'trialing',
      trialEnd: past,
    });
    expect(entitlement.isPro).toBe(false);
    expect(entitlement.canAskLibrary).toBe(false);
  });
});
