/**
 * Shared types for the Skyloom MCP bridge.
 *
 * Money is integer micro-USD end to end (1 USD = 1,000,000 micro), matching
 * skyloom-core. Tool results use the discriminated shape
 * `{ ok: true; ... } | { ok: false; error: { code, message } }` for every
 * expected failure; unexpected failures are mapped to SKYLOOM_INTERNAL with a
 * sanitized message (never a stack, request body, or credential).
 */

export const MICRO_PER_USD = 1_000_000;

export interface SkyloomErrorBody {
  code: string;
  message: string;
}

export type ToolResult<T> = ({ ok: true } & T) | { ok: false; error: SkyloomErrorBody };

export function errorResult(code: string, message: string): { ok: false; error: SkyloomErrorBody } {
  return { ok: false, error: { code, message } };
}

export function formatMicro(micro: number): string {
  const dollars = micro / MICRO_PER_USD;
  return '$' + dollars.toFixed(dollars >= 0.01 ? 2 : 4);
}

export function usdToMicro(usd: number): number {
  return Math.round(usd * MICRO_PER_USD);
}

export function microToUsd(micro: number): number {
  return micro / MICRO_PER_USD;
}

export class SkyloomBridgeError extends Error {
  code: string;
  status?: number;

  constructor(code: string, message: string, status?: number) {
    super(message);
    this.name = 'SkyloomBridgeError';
    this.code = code;
    this.status = status;
  }
}

export type Aspect = '9:16' | '16:9' | '1:1';
export type Resolution = '720p' | '1080p';
export type BatchMode = 'video' | 'image';
export type Strategy = 'priority' | 'cheapest';

export interface BatchRequestInput {
  ideas: string[];
  durationSec: number;
  aspect: Aspect;
  resolution: Resolution;
  mode: BatchMode;
  expandWithText: boolean;
  strategy: Strategy;
  budgetUsd: number;
}

export interface EstimateInput {
  ideas: string[];
  durationSec: number;
  aspect: Aspect;
  resolution: Resolution;
  mode: BatchMode;
  expandWithText: boolean;
  strategy: Strategy;
}

/** A batch the bridge queued in this process lifetime. */
export interface KnownBatch {
  /** Provisional id: `running-<startedAtMs>`; replaced by the real run id once done. */
  provisionalId: string;
  startedAt: number;
  totalIdeas: number;
  estimateMicro: number;
  budgetUsd: number;
}

export interface SkyloomConnectionDoc {
  userId: unknown;
  skyloomUrl: string;
  skyloomUser: string;
  passwordEnc: string;
}
