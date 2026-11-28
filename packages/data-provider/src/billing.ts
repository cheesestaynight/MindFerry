/** Billing (subscription) response/request types for the MindFerry plans API. */

export type TBillingPlanId = 'free' | 'pro' | 'founding';
export type TBillingStatus =
  | 'free'
  | 'trialing'
  | 'active'
  | 'past_due'
  | 'canceled'
  | 'incomplete';

export type TBillingPlan = {
  id: TBillingPlanId;
  name: string;
  monthly: number;
  yearly?: number;
  libraryCap?: number;
  slots?: number;
  slotsLeft?: number;
  lockMonths?: number;
};

export type TBillingPlansResponse = {
  plans: TBillingPlan[];
  trialDays: number;
};

export type TBillingSubscriptionResponse = {
  plan: TBillingPlanId;
  status: TBillingStatus;
  isPro: boolean;
  inTrial: boolean;
  inGrace: boolean;
  currentPeriodEnd: string | null;
  trialEnd: string | null;
  graceUntil: string | null;
  foundingLockedUntil: string | null;
  libraryCap: number | null;
  aiCreditsMonthly: number;
  aiCreditsDailyBurst: number;
  foundingSlotsLeft: number;
};

export type TBillingCheckoutRequest = {
  plan: 'pro' | 'founding';
  interval?: 'monthly' | 'yearly';
};

export type TBillingCheckoutResponse = {
  url: string;
};

export type TBillingPortalResponse = {
  url: string;
};
