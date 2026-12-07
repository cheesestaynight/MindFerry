import type { Document } from 'mongoose';

/**
 * Sources the admin sync surface knows about. Raindrop and Skyloom sync into
 * the Library from inside this backend; the vault export runs elsewhere
 * (separate repo/cron) so the backend can never trigger it.
 */
export type SyncSource = 'raindrop' | 'skyloom' | 'vault';

/** Display order for the sync status list: raindrop, skyloom, vault. */
export const SYNC_SOURCES: readonly SyncSource[] = ['raindrop', 'skyloom', 'vault'] as const;

export type SyncRunStatus = 'running' | 'success' | 'failed';
export type SyncTrigger = 'cron' | 'manual';

/**
 * One sync run (manual or cron). The single source of truth for "last run"
 * per source, written by both the cron scripts and the manual trigger.
 * `error` carries a fixed safe code only (e.g. `sync-partial-failure`),
 * never raw error text or a stack.
 */
export interface ISyncRun extends Document {
  source: SyncSource;
  status: SyncRunStatus;
  startedAt: Date;
  finishedAt: Date | null;
  /** New + updated Library docs this run; null while the run is in progress. */
  docsSynced: number | null;
  error: string | null;
  trigger: SyncTrigger;
  /** Admin user id for manual runs; null for cron runs. */
  startedBy: string | null;
  createdAt: Date;
  updatedAt: Date;
}

/** Plain SyncRun record as the data layer returns it (no Mongoose internals). */
export interface SyncRunRecord {
  id: string;
  source: SyncSource;
  status: SyncRunStatus;
  startedAt: Date;
  finishedAt: Date | null;
  docsSynced: number | null;
  error: string | null;
  trigger: SyncTrigger;
  startedBy: string | null;
  createdAt: Date;
  updatedAt: Date;
}

/** Result of an atomic run claim: exactly one caller wins per source. */
export interface SyncRunClaim {
  claimed: boolean;
  run: SyncRunRecord;
}

/** One source's row in `GET /api/admin/sync/status` (dates serialize to ISO). */
export interface SyncSourceStatus {
  source: SyncSource;
  schedule: string | null;
  runnable: boolean;
  lastRunAt: Date | null;
  docsSynced: number | null;
  totalDocs: number;
  status: 'ok' | 'error' | 'unknown';
  error: string | null;
  trigger: SyncTrigger | null;
}

export interface SyncStatusResponse {
  sources: SyncSourceStatus[];
}

/** `POST /api/admin/sync/:source/run` success shape. */
export interface SyncRunResponse {
  source: SyncSource;
  runId: string;
  startedAt: Date;
  status: 'running';
}

/** One cron's row in `GET /api/admin/health`. */
export interface AdminCronStatus {
  name: string;
  schedule: string | null;
  lastRunAt: Date | null;
  /**
   * `ok` / `error` from the latest recorded run; `unknown` when the job has
   * a record source but never ran (or a run is still in flight); `untracked`
   * when the backend has no record source for the job at all — a host-only
   * job whose runs the backend can never observe — so the page never mistakes
   * "no record" for "not working".
   */
  status: 'ok' | 'error' | 'unknown' | 'untracked';
}

/** One recent error in `GET /api/admin/health` (safe fixed text only). */
export interface AdminRecentError {
  at: Date;
  source: string;
  message: string;
}

/** `GET /api/admin/health` response shape (dates serialize to ISO). */
export interface AdminHealth {
  backend: { status: 'ok'; uptimeSeconds: number };
  mongo: { status: 'ok' | 'error'; latencyMs?: number; detail?: string };
  freellmapi: { status: 'ok' | 'error' | 'unknown'; detail?: string };
  disk: { path: string; totalBytes: number; freeBytes: number; usedPercent: number };
  totals: { documents: number; users: number; balances?: number };
  crons: AdminCronStatus[];
  recentErrors: AdminRecentError[];
}
