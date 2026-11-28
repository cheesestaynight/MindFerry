/**
 * MindFerry subscription pricing (billing v1).
 *
 * This is subscription pricing. It is intentionally separate from
 * `packages/api/src/endpoints/pricing.ts`, which is tokenomics (per-model
 * token costs) and is not used for subscriptions.
 *
 * Prices below are display/plan values. Stripe Price IDs are never hard-coded
 * here or in the client; they come from env (STRIPE_PRICE_PRO_MONTHLY,
 * STRIPE_PRICE_PRO_YEARLY, STRIPE_PRICE_FOUNDING_MONTHLY) and are read by the
 * billing routes at runtime.
 *
 * FOUNDING GUARDRAIL (adopted 2026-11-17, Vincent delegated to Kem): if paid AI
 * spend per founding user exceeds $4.00/mo for 2 consecutive months, drop the
 * founding cap to 3,000,000 credits or revisit price. This session does NOT
 * build automatic spend monitoring; the guardrail is a manual review rule.
 * Founding is $4.99/mo, 25 slots, locked for 12 months (foundingLockedUntil).
 */

export type SubscriptionPlanId = 'free' | 'pro' | 'founding';

export const PRO_MONTHLY_PRICE_USD = 7.99;
export const PRO_YEARLY_PRICE_USD = 79;
export const FOUNDING_MONTHLY_PRICE_USD = 4.99;

export const FOUNDING_SLOT_LIMIT = 25;
export const FOUNDING_LOCK_MONTHS = 12;
export const TRIAL_DAYS = 30;
export const GRACE_DAYS = 3;

/** Free library cap: 25 documents. Pro and Founding are unlimited. */
export const FREE_LIBRARY_DOC_CAP = 25;

/**
 * AI allowance in Balance tokenCredits (1,000 credits = $0.001 list cost).
 * Trial users get the Pro allowance for 30 days.
 */
export const AI_CREDITS_MONTHLY: Record<SubscriptionPlanId, number> = {
  free: 500_000,
  pro: 5_000_000,
  founding: 5_000_000,
};

export const AI_CREDITS_DAILY_BURST: Record<SubscriptionPlanId, number> = {
  free: 50_000,
  pro: 500_000,
  founding: 500_000,
};

/** Founding guardrail thresholds (see the comment at the top of this file). */
export const FOUNDING_GUARDRAIL_SPEND_USD_PER_MONTH = 4.0;
export const FOUNDING_GUARDRAIL_REDUCED_CAP = 3_000_000;

export function aiCreditsMonthlyForPlan(plan: SubscriptionPlanId): number {
  return AI_CREDITS_MONTHLY[plan] ?? AI_CREDITS_MONTHLY.free;
}

export function aiCreditsDailyBurstForPlan(plan: SubscriptionPlanId): number {
  return AI_CREDITS_DAILY_BURST[plan] ?? AI_CREDITS_DAILY_BURST.free;
}

/**
 * B2 (cost caps): real provider USD prices for the models the library
 * (Ask / summary / brief) can spend on. Prices are per 1,000,000 tokens,
 * from the vendors published pricing: Anthropic lists claude-haiku-4-5 at
 * $1.00 input / $5.00 output per MTok and claude-sonnet-4-5 at $3.00 / $15.00
 * per MTok (September 2025 launch pricing). FreeLLMAPI models are free, so
 * they price at $0. Unknown models also price at $0 and are flagged, so a
 * cost is never invented for a model with no listed price.
 */
export interface LlmUsdPrice {
  inputPerMillion: number;
  outputPerMillion: number;
  known: boolean;
}

export const LLM_USD_PRICES_PER_MILLION: Record<string, { input: number; output: number }> = {
  'claude-haiku-4-5-20251001': { input: 1, output: 5 },
  'claude-sonnet-4-5-20250929': { input: 3, output: 15 },
};

export function getLlmUsdPrice(model: string): LlmUsdPrice {
  const normalized = model.split('/').pop() ?? model;
  const exact = LLM_USD_PRICES_PER_MILLION[normalized];
  if (exact) {
    return { inputPerMillion: exact.input, outputPerMillion: exact.output, known: true };
  }
  if (normalized.startsWith('claude-haiku-4-5')) {
    return { inputPerMillion: 1, outputPerMillion: 5, known: true };
  }
  if (normalized.startsWith('claude-sonnet-4-5')) {
    return { inputPerMillion: 3, outputPerMillion: 15, known: true };
  }
  return { inputPerMillion: 0, outputPerMillion: 0, known: false };
}

export function computeLlmCostUsd(
  model: string,
  inputTokens: number,
  outputTokens: number,
): { costUsd: number; knownPrice: boolean } {
  const price = getLlmUsdPrice(model);
  const costUsd =
    (inputTokens * price.inputPerMillion + outputTokens * price.outputPerMillion) / 1_000_000;
  return { costUsd, knownPrice: price.known };
}

/** B2 (cost caps): defaults for contextHub.library.costCaps (mirrored in configSchema). */
export const DEFAULT_COST_CAPS: { perUserDailyUsd: number; deploymentTotalUsd: number } = {
  perUserDailyUsd: 2,
  deploymentTotalUsd: 100,
};
