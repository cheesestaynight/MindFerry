import { TRIAL_DAYS } from './pricing';

/** Fields a new registration gets so it starts on a Pro trial. */
export interface RegistrationTrial {
  subscriptionPlan: 'pro';
  subscriptionStatus: 'trialing';
  trialEnd: Date;
}

/**
 * MindFerry onboarding (B4): every new registration gets a Pro trial.
 * Mongo-only: no Stripe customer, subscription, or checkout is created, and
 * no Stripe call is made. Expiry is handled by `getEntitlement`: a
 * `trialing` user whose `trialEnd` has passed is no longer Pro.
 */
export function getRegistrationTrial(now: Date = new Date()): RegistrationTrial {
  return {
    subscriptionPlan: 'pro',
    subscriptionStatus: 'trialing',
    trialEnd: new Date(now.getTime() + TRIAL_DAYS * 24 * 60 * 60 * 1000),
  };
}
