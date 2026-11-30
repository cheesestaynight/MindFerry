/**
 * Bridge-side input validation. Mirrors Skyloom's own `validateBatch`
 * (skyloom-app/src/service.ts: 1–500 ideas, each 1–2000 chars, durationSec
 * 1–120, budgetUsd 0–100000) and tightens it for chat: at most 100 ideas per
 * `queue_batch` call, and `budgetUsd` must be a positive hard cap. Pure
 * functions, no I/O — unit-tested without any server.
 */
import type {
  Aspect,
  BatchMode,
  BatchRequestInput,
  EstimateInput,
  Resolution,
  Strategy,
} from './types';
import { errorResult } from './types';
import type { ToolResult } from './types';

export const MAX_CHAT_IDEAS = 100;
export const MAX_SKYLOOM_IDEAS = 500;
export const MAX_IDEA_CHARS = 2000;
export const MIN_DURATION_SEC = 1;
export const MAX_DURATION_SEC = 120;
export const MAX_BUDGET_USD = 100_000;

const ASPECTS: Aspect[] = ['9:16', '16:9', '1:1'];
const RESOLUTIONS: Resolution[] = ['720p', '1080p'];
const MODES: BatchMode[] = ['video', 'image'];
const STRATEGIES: Strategy[] = ['priority', 'cheapest'];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function invalid(message: string): { ok: false; error: { code: string; message: string } } {
  return errorResult('SKYLOOM_VALIDATION', message);
}

function validateIdeas(
  ideas: unknown,
  maxIdeas: number,
): { ok: true; value: string[] } | { ok: false; error: { code: string; message: string } } {
  if (!Array.isArray(ideas) || ideas.length === 0) {
    return invalid('Give at least one idea.');
  }
  if (ideas.length > maxIdeas) {
    return invalid(`At most ${maxIdeas} ideas per batch from chat (got ${ideas.length}).`);
  }
  for (const idea of ideas) {
    if (typeof idea !== 'string' || idea.length === 0 || idea.length > MAX_IDEA_CHARS) {
      return invalid('Each idea needs text and must be at most 2000 characters.');
    }
  }
  return { ok: true, value: ideas as string[] };
}

function validateDurationSec(
  durationSec: unknown,
): { ok: true; value: number } | { ok: false; error: { code: string; message: string } } {
  if (
    typeof durationSec !== 'number' ||
    !Number.isFinite(durationSec) ||
    !Number.isInteger(durationSec) ||
    durationSec < MIN_DURATION_SEC ||
    durationSec > MAX_DURATION_SEC
  ) {
    return invalid('Clip length must be a whole number of seconds from 1 to 120.');
  }
  return { ok: true, value: durationSec };
}

function validateEnum<T extends string>(
  value: unknown,
  allowed: T[],
  label: string,
  fallback: T,
): { ok: true; value: T } | { ok: false; error: { code: string; message: string } } {
  if (value === undefined) {
    return { ok: true, value: fallback };
  }
  if (typeof value !== 'string' || !allowed.includes(value as T)) {
    return invalid(`${label} must be one of ${allowed.join(', ')}.`);
  }
  return { ok: true, value: value as T };
}

function validateBoolean(
  value: unknown,
  fallback: boolean,
): { ok: true; value: boolean } | { ok: false; error: { code: string; message: string } } {
  if (value === undefined) {
    return { ok: true, value: fallback };
  }
  if (typeof value !== 'boolean') {
    return invalid('expandWithText must be true or false.');
  }
  return { ok: true, value };
}

function validateShared(input: unknown): ToolResult<{ estimate: EstimateInput }> {
  if (!isRecord(input)) {
    return invalid('The batch request must be an object.');
  }
  const ideas = validateIdeas(input.ideas, MAX_CHAT_IDEAS);
  if (!ideas.ok) {
    return ideas;
  }
  const duration = validateDurationSec(input.durationSec);
  if (!duration.ok) {
    return duration;
  }
  const aspect = validateEnum(input.aspect, ASPECTS, 'Aspect', '9:16' as Aspect);
  if (!aspect.ok) {
    return aspect;
  }
  const resolution = validateEnum(
    input.resolution,
    RESOLUTIONS,
    'Resolution',
    '720p' as Resolution,
  );
  if (!resolution.ok) {
    return resolution;
  }
  const mode = validateEnum(input.mode, MODES, 'Mode', 'video' as BatchMode);
  if (!mode.ok) {
    return mode;
  }
  const expandWithText = validateBoolean(input.expandWithText, false);
  if (!expandWithText.ok) {
    return expandWithText;
  }
  const strategy = validateEnum(input.strategy, STRATEGIES, 'Strategy', 'cheapest' as Strategy);
  if (!strategy.ok) {
    return strategy;
  }
  return {
    ok: true,
    estimate: {
      ideas: ideas.value,
      durationSec: duration.value,
      aspect: aspect.value,
      resolution: resolution.value,
      mode: mode.value,
      expandWithText: expandWithText.value,
      strategy: strategy.value,
    },
  };
}

/** Validate an `estimate_cost` call (no budget, no confirmation). */
export function validateEstimateInput(input: unknown): ToolResult<{ estimate: EstimateInput }> {
  return validateShared(input);
}

/** Validate a `queue_batch` call, including the hard cap and the confirmation. */
export function validateQueueInput(
  input: unknown,
): ToolResult<{ batch: BatchRequestInput; confirmEstimateUsd: number }> {
  const shared = validateShared(input);
  if (!shared.ok) {
    return shared;
  }
  if (!isRecord(input)) {
    return invalid('The batch request must be an object.');
  }
  const budgetUsd = input.budgetUsd;
  if (
    typeof budgetUsd !== 'number' ||
    !Number.isFinite(budgetUsd) ||
    budgetUsd <= 0 ||
    budgetUsd > MAX_BUDGET_USD
  ) {
    return invalid('budgetUsd is required and must be more than $0 and at most $100,000.');
  }
  const confirmEstimateUsd = input.confirmEstimateUsd;
  if (
    typeof confirmEstimateUsd !== 'number' ||
    !Number.isFinite(confirmEstimateUsd) ||
    confirmEstimateUsd < 0
  ) {
    return invalid(
      'confirmEstimateUsd is required and must be the total the estimate just showed.',
    );
  }
  return {
    ok: true,
    batch: { ...shared.estimate, budgetUsd },
    confirmEstimateUsd,
  };
}
