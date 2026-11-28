/**
 * B2 (cost caps): USD cost ledger and cap checks for library LLM spend
 * (Ask / summary / brief). Every capped LLM call records one document in the
 * llmcosts collection (tokens + model + computed USD cost) and logs one
 * llm_cost line. Caps are checked before a call starts; there is no
 * reservation, so one call can overshoot a cap by the cost of that call.
 *
 * The per-user cap resets at 00:00 UTC. The deployment cap is cumulative
 * across all users and never resets. General chat completions are recorded
 * with feature chat and logged, but do not count toward either cap; B3s brief
 * reuses this module with feature brief.
 * Ask conversations are recognised by the library-ask tag on the conversation
 * (set when Ask creates it); the importer assigns new ids, so the
 * library-ask-* message ids do not survive the import.
 *
 * If the ledger is unavailable the check fails open (the request is allowed
 * and the failure is logged) so a Mongo hiccup never takes the library down.
 */
import mongoose from 'mongoose';
import type { Collection } from 'mongodb';
import { computeLlmCostUsd, DEFAULT_COST_CAPS } from '../billing/pricing';
import { logger } from '@librechat/data-schemas';

export type LlmCostFeature = 'ask' | 'summary' | 'brief' | 'chat';

/** Features whose spend counts toward the caps. */
export const CAPPED_LLM_COST_FEATURES: readonly LlmCostFeature[] = ['ask', 'summary', 'brief'];

export const LLM_COST_COLLECTION = 'llmcosts';

/**
 * Tag applied to conversations created by Library Ask. The importer that
 * creates the conversation assigns new ids, so the library-ask-* message
 * ids in the Ask payload do not survive; the tag is what marks the
 * conversation as Ask usage for the cost log.
 */
export const LIBRARY_ASK_CONVERSATION_TAG: string = 'library-ask';

const CONVERSATIONS_COLLECTION = 'conversations';

export interface LlmCostCaps {
  perUserDailyUsd: number;
  deploymentTotalUsd: number;
}

export interface LlmCostRecordInput {
  userId: string;
  feature: LlmCostFeature;
  model: string;
  endpoint?: string;
  inputTokens: number;
  outputTokens: number;
  conversationId?: string;
}

export interface LlmCostTotals {
  userTodayUsd: number;
  deploymentTotalUsd: number;
  userTodayInputTokens?: number;
  userTodayOutputTokens?: number;
}

export interface LlmCostCheck {
  allowed: boolean;
  scope?: 'user' | 'deployment';
  userTodayUsd: number;
  deploymentTotalUsd: number;
  perUserDailyUsd: number;
  deploymentTotalUsdCap: number;
  ledgerUnavailable?: boolean;
}

/** UTC calendar day (YYYY-MM-DD) for the per-user daily cap. */
export function getLlmCostDay(date: Date = new Date()): string {
  return date.toISOString().slice(0, 10);
}

export function getLlmCostCollection(): Collection | null {
  const db = mongoose.connection.db;
  if (!db) {
    return null;
  }
  return db.collection(LLM_COST_COLLECTION);
}

/**
 * Mark a conversation as created by Library Ask. Never throws: a tagging
 * failure is logged and the conversation is simply logged as chat.
 */
export async function markLibraryAskConversation(
  conversationId: string,
  conversations?: Collection | null,
): Promise<void> {
  try {
    const collection =
      conversations ?? mongoose.connection.db?.collection(CONVERSATIONS_COLLECTION) ?? null;
    if (!collection) {
      return;
    }
    await collection.updateOne(
      { conversationId },
      { $addToSet: { tags: LIBRARY_ASK_CONVERSATION_TAG } },
    );
  } catch (error) {
    logger.warn('[library] Failed to tag Ask conversation', error);
  }
}

/**
 * Whether a conversation was created by Library Ask (by its tag).
 * Fail-open: false when the ledger is unavailable or on any error.
 */
export async function isLibraryAskConversation(
  conversationId: string,
  conversations?: Collection | null,
): Promise<boolean> {
  try {
    const collection =
      conversations ?? mongoose.connection.db?.collection(CONVERSATIONS_COLLECTION) ?? null;
    if (!collection) {
      return false;
    }
    const doc = await collection.findOne(
      { conversationId },
      { projection: { tags: 1 } },
    );
    const tags = (doc as { tags?: unknown } | null)?.tags;
    return Array.isArray(tags) && tags.includes(LIBRARY_ASK_CONVERSATION_TAG);
  } catch (error) {
    logger.warn('[library] Failed to check Ask conversation tag', error);
    return false;
  }
}

/** Pure cap decision, given the totals and the caps. */
export function decideLlmCostCap(totals: LlmCostTotals, caps: LlmCostCaps): LlmCostCheck {
  const base = {
    userTodayUsd: totals.userTodayUsd,
    deploymentTotalUsd: totals.deploymentTotalUsd,
    perUserDailyUsd: caps.perUserDailyUsd,
    deploymentTotalUsdCap: caps.deploymentTotalUsd,
  };
  if (totals.userTodayUsd >= caps.perUserDailyUsd) {
    return { allowed: false, scope: 'user', ...base };
  }
  if (totals.deploymentTotalUsd >= caps.deploymentTotalUsd) {
    return { allowed: false, scope: 'deployment', ...base };
  }
  return { allowed: true, ...base };
}


export async function getLlmCostTotals(
  userId: string,
  collection: ReturnType<typeof getLlmCostCollection> = getLlmCostCollection(),
): Promise<LlmCostTotals> {
  const empty: LlmCostTotals = { userTodayUsd: 0, deploymentTotalUsd: 0, userTodayInputTokens: 0, userTodayOutputTokens: 0 };
  if (!collection) {
    return empty;
  }
  const day = getLlmCostDay();
  const matchCapped = { feature: { $in: [...CAPPED_LLM_COST_FEATURES] } };
  const [userRows, totalRows] = await Promise.all([
    collection
      .aggregate([
        { $match: { userId, day, ...matchCapped } },
        { $group: { _id: null, total: { $sum: '$costUsd' }, inputTokens: { $sum: '$inputTokens' }, outputTokens: { $sum: '$outputTokens' } } },
      ])
      .toArray(),
    collection
      .aggregate([
        { $match: matchCapped },
        { $group: { _id: null, total: { $sum: '$costUsd' } } },
      ])
      .toArray(),
  ]);
  return {
    userTodayUsd: Number(userRows[0]?.total ?? 0),
    deploymentTotalUsd: Number(totalRows[0]?.total ?? 0),
    userTodayInputTokens: Number(userRows[0]?.inputTokens ?? 0),
    userTodayOutputTokens: Number(userRows[0]?.outputTokens ?? 0),
  };
}

export async function checkLlmCostCaps(
  userId: string,
  caps: LlmCostCaps = DEFAULT_COST_CAPS,
  collection: ReturnType<typeof getLlmCostCollection> = getLlmCostCollection(),
): Promise<LlmCostCheck> {
  try {
    const totals = await getLlmCostTotals(userId, collection);
    const check = decideLlmCostCap(totals, caps);
    if (!collection) {
      return { ...check, ledgerUnavailable: true };
    }
    return check;
  } catch (error) {
    logger.error('[library] Cost-cap check failed; allowing request', error);
    return {
      allowed: true,
      userTodayUsd: 0,
      deploymentTotalUsd: 0,
      perUserDailyUsd: caps.perUserDailyUsd,
      deploymentTotalUsdCap: caps.deploymentTotalUsd,
      ledgerUnavailable: true,
    };
  }
}

/** Computes the USD cost of one LLM call, logs it, and records it in the ledger. */
/** The log line is the per-call cost record; the ledger row is the cap source of truth. */
export async function recordLlmCost(
  input: LlmCostRecordInput,
  collection: ReturnType<typeof getLlmCostCollection> = getLlmCostCollection(),
): Promise<number> {
  const { costUsd, knownPrice } = computeLlmCostUsd(input.model, input.inputTokens, input.outputTokens);
  const day = getLlmCostDay();
  logger.info(
    '[library] llm_cost feature=' + input.feature +
    ' user=' + input.userId +
    ' model=' + input.model +
    ' endpoint=' + (input.endpoint ?? 'unknown') +
    ' inputTokens=' + input.inputTokens +
    ' outputTokens=' + input.outputTokens +
    ' costUsd=' + costUsd.toFixed(6) +
    ' knownPrice=' + knownPrice +
    ' day=' + day,
  );
  try {
    if (collection) {
      await collection.insertOne({
        ...input,
        costUsd,
        knownPrice,
        day,
        createdAt: new Date(),
      });
    }
  } catch (error) {
    logger.error('[library] Failed to record LLM cost', error);
  }
  return costUsd;
}
