import type { IUser } from '@librechat/data-schemas';
import {
  AI_CREDITS_DAILY_BURST,
  AI_CREDITS_MONTHLY,
  FREE_LIBRARY_DOC_CAP,
} from './pricing';

export type SubscriptionPlan = 'free' | 'pro' | 'founding';
export type SubscriptionStatus =
  | 'free'
  | 'trialing'
  | 'active'
  | 'past_due'
  | 'canceled'
  | 'incomplete';

/** The subscription fields entitlement needs (a subset of IUser). */
export type EntitlementUser = Pick<
  IUser,
  | 'subscriptionPlan'
  | 'subscriptionStatus'
  | 'currentPeriodEnd'
  | 'trialEnd'
  | 'graceUntil'
  | 'foundingLockedUntil'
>;

export interface Entitlement {
  plan: SubscriptionPlan;
  status: SubscriptionStatus;
  /** Paid access right now (active/trialing, canceled-until-period-end, or in the past-due grace window). */
  isPro: boolean;
  inTrial: boolean;
  inGrace: boolean;
  /** Max library documents; Number.POSITIVE_INFINITY for Pro/Founding. */
  libraryCap: number;
  canAskLibrary: boolean;
  canNewsletter: boolean;
  canExport: boolean;
  /** contextHub/MCP archive search (Pro-only). The library archive location stays ungated. */
  canArchiveSearch: boolean;
  aiCreditsMonthly: number;
  aiCreditsDailyBurst: number;
}

function toDate(value: Date | string | undefined | null): Date | undefined {
  if (value == null) {
    return undefined;
  }
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

function isAfter(date: Date | undefined, now: Date): boolean {
  return date != null && date.getTime() > now.getTime();
}

/**
 * Whether the user has paid access right now.
 * - active/trialing: currentPeriodEnd (or trialEnd) must be in the future.
 * - canceled: Pro until the end of the paid period, then Free.
 * - past_due: Pro continues for the 3-day grace window (graceUntil), then Free.
 * - incomplete/free: no paid access.
 */
export function isProActive(user: EntitlementUser, now: Date = new Date()): boolean {
  const plan = user.subscriptionPlan ?? 'free';
  if (plan === 'free') {
    return false;
  }
  const status = user.subscriptionStatus ?? 'free';
  const periodEnd = toDate(user.currentPeriodEnd);
  if (status === 'active' || status === 'canceled') {
    return isAfter(periodEnd, now);
  }
  if (status === 'trialing') {
    return isAfter(toDate(user.trialEnd) ?? periodEnd, now);
  }
  if (status === 'past_due') {
    return isAfter(toDate(user.graceUntil), now);
  }
  return false;
}

/**
 * Derived entitlement for one user. Pure function of the user doc + now, so
 * it is unit-testable without Mongo. Trial users get the Pro AI allowance.
 * Chat itself is metered by the existing Balance system (checkBalanceBeforeRun);
 * the monthly allowance is granted as Balance tokenCredits on subscription
 * events (webhook invoice.payment_succeeded / admin grant).
 */
export function getEntitlement(user: EntitlementUser, now: Date = new Date()): Entitlement {
  const plan = (user.subscriptionPlan ?? 'free') as SubscriptionPlan;
  const status = (user.subscriptionStatus ?? 'free') as SubscriptionStatus;
  const isPro = isProActive(user, now);
  const inTrial =
    status === 'trialing' && isAfter(toDate(user.trialEnd), now);
  const inGrace =
    status === 'past_due' && isAfter(toDate(user.graceUntil), now);
  const aiPlan: SubscriptionPlan = isPro ? plan : inTrial ? 'pro' : 'free';
  return {
    plan,
    status,
    isPro,
    inTrial,
    inGrace,
    libraryCap: isPro ? Number.POSITIVE_INFINITY : FREE_LIBRARY_DOC_CAP,
    canAskLibrary: isPro,
    canNewsletter: isPro,
    canExport: isPro,
    canArchiveSearch: isPro,
    aiCreditsMonthly: AI_CREDITS_MONTHLY[aiPlan],
    aiCreditsDailyBurst: AI_CREDITS_DAILY_BURST[aiPlan],
  };
}
