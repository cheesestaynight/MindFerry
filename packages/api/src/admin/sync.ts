import { logger } from '@librechat/data-schemas';
import type {
  AuditAction,
  AuditOutcome,
  IAuditLog,
  RecordAuditEntryInput,
  RecordAuditEntryOptions,
  SyncRunClaim,
  SyncRunRecord,
  SyncSource,
  SyncSourceStatus,
  SyncTrigger,
} from '@librechat/data-schemas';
import type { Response } from 'express';
import type { ServerRequest } from '~/types/http';
import { buildAuditContext } from './context';

/**
 * Admin sync surface (Phase 3).
 *
 * GET /api/admin/sync/status — per-source schedule, last run and Library
 * totals. Read-only.
 * POST /api/admin/sync/:source/run — starts one manual sync asynchronously
 * (202 at once, the run continues in the background) under the same
 * Mongo-atomic claim the cron scripts use, so a manual run and a cron run
 * for one source can never overlap.
 *
 * `docsSynced` is new + updated Library docs across the synced users (the
 * services return `{ imported, updated }` per user). A finished run always
 * carries a `docsSynced` number (0 when nothing synced) or an error — the
 * dashboard poll treats a completed run with `docsSynced` null and no error
 * as still running. The one exception is a stale run expired by a later
 * claim, which keeps `docsSynced` null and always carries the error
 * `sync-stale-expired`.
 */

const SYNC_SOURCES: readonly SyncSource[] = ['raindrop', 'skyloom', 'vault'] as const;

/**
 * Schedules are live-verified from the host crontab (read 2026-12-02 during
 * deploy verification): raindrop and skyloom both run 03:30 UTC, vault
 * 02:30 UTC. (An earlier version carried skyloom as 03:00 UTC from its
 * script comment; the real cron is 03:30.) Vault runs outside this backend.
 */
const SYNC_SCHEDULES: Record<SyncSource, string> = {
  raindrop: '03:30 UTC daily',
  skyloom: '03:30 UTC daily',
  vault: '02:30 UTC daily',
};

/** Vault exports run outside MindFerry, so the backend cannot trigger them. */
const SYNC_RUNNABLE: Record<SyncSource, boolean> = {
  raindrop: true,
  skyloom: true,
  vault: false,
};

/** Fixed safe code when some users fail while others sync. */
const SYNC_PARTIAL_FAILURE = 'sync-partial-failure';
/** Fixed safe code when the run itself aborts before finishing. */
const SYNC_FAILED = 'sync-failed';
/** Fixed safe code when the fail-closed `sync.started` audit write fails. */
const SYNC_AUDIT_FAILED = 'sync-audit-failed';

function isSyncSource(value: string): value is SyncSource {
  return (SYNC_SOURCES as readonly string[]).includes(value);
}

/** One user the manual trigger may sync: a Pro user with a connection. */
export interface SyncUser {
  id: string;
  name?: string;
  email?: string;
}

/** Per-user sync counts as the legacy services return them. */
export interface SyncUserResult {
  imported: number;
  updated: number;
}

export interface AdminSyncDeps {
  claimSyncRun: (
    source: SyncSource,
    trigger: SyncTrigger,
    startedBy?: string,
  ) => Promise<SyncRunClaim>;
  completeSyncRun: (
    runId: string,
    patch: { status: 'success' | 'failed'; docsSynced?: number; error?: string | null },
  ) => Promise<SyncRunRecord | null>;
  listLatestSyncRuns: () => Promise<SyncRunRecord[]>;
  countLibraryDocumentsByProvider: (provider?: SyncSource) => Promise<number>;
  /** Pro users with a connection for `source`, in sync order. */
  listSyncUsers: (source: SyncSource) => Promise<SyncUser[]>;
  /**
   * Syncs one user via the existing service (`syncRaindropsForUser` /
   * `syncSkyloomForUser`). Throws on a per-user failure; the trigger counts
   * the failure and continues with the next user.
   */
  syncUser: (source: SyncSource, user: SyncUser) => Promise<SyncUserResult>;
  /**
   * Fail-closed audit writer: the run-start returns 500 `audit-failed` when
   * it throws or resolves to `null`, because the response promises a durable
   * `sync.started` record.
   */
  recordAuditEntry: (
    input: RecordAuditEntryInput,
    options?: RecordAuditEntryOptions,
  ) => Promise<IAuditLog | null>;
}

interface CallerContext {
  userId: string;
  actorName: string;
  role: string;
  tenantId?: string;
}

function resolveCaller(req: ServerRequest): CallerContext | null {
  const user = req.user;
  if (!user) {
    return null;
  }
  const userId = user._id?.toString() ?? user.id;
  if (!userId || !user.role) {
    return null;
  }
  /** JWT-loaded `req.user` already carries name/username/email, so the actor
   * display name is available without a database round-trip. */
  const actorName = user.name || user.username || user.email || userId;
  return { userId, actorName, role: user.role, tenantId: user.tenantId };
}

function toSourceStatus(
  source: SyncSource,
  run: SyncRunRecord | undefined,
  totalDocs: number,
): SyncSourceStatus {
  const base = {
    source,
    schedule: SYNC_SCHEDULES[source],
    runnable: SYNC_RUNNABLE[source],
    totalDocs,
  };
  if (!run) {
    return {
      ...base,
      lastRunAt: null,
      docsSynced: null,
      status: 'unknown',
      error: null,
      trigger: null,
    };
  }
  if (run.status === 'running') {
    /**
     * No 'running' value exists in the status enum: a run in progress reads
     * as 'unknown' with `docsSynced` null, which the dashboard poll treats
     * as "still running".
     */
    return {
      ...base,
      lastRunAt: run.startedAt,
      docsSynced: null,
      status: 'unknown',
      error: null,
      trigger: run.trigger,
    };
  }
  return {
    ...base,
    lastRunAt: run.startedAt,
    docsSynced: run.docsSynced ?? null,
    status: run.status === 'success' ? 'ok' : 'error',
    error: run.error,
    trigger: run.trigger,
  };
}

export function createAdminSyncHandlers(deps: AdminSyncDeps): {
  getSyncStatus: (req: ServerRequest, res: Response) => Promise<Response>;
  runSync: (req: ServerRequest, res: Response) => Promise<Response>;
} {
  const {
    claimSyncRun,
    completeSyncRun,
    listLatestSyncRuns,
    countLibraryDocumentsByProvider,
    listSyncUsers,
    syncUser,
    recordAuditEntry,
  } = deps;

  async function writeAudit(
    req: ServerRequest,
    caller: CallerContext,
    action: AuditAction,
    outcome: AuditOutcome,
    metadata: Record<string, string | number | boolean | null>,
  ): Promise<string | null> {
    const sourceName = String(metadata.source ?? '');
    const input: RecordAuditEntryInput = {
      action,
      outcome,
      actor: { type: 'user', id: caller.userId, name: caller.actorName },
      target: { type: 'sync_source', id: sourceName, name: sourceName },
      metadata,
      context: buildAuditContext(req),
      tenantId: caller.tenantId,
    };
    const audit = await recordAuditEntry(input, { failClosed: true });
    if (!audit) {
      return null;
    }
    return audit._id.toString();
  }

  async function getSyncStatusHandler(req: ServerRequest, res: Response) {
    try {
      const [runs, counts] = await Promise.all([
        listLatestSyncRuns(),
        Promise.all(SYNC_SOURCES.map((source) => countLibraryDocumentsByProvider(source))),
      ]);
      const sources = SYNC_SOURCES.map((source, index) =>
        toSourceStatus(
          source,
          runs.find((run) => run.source === source),
          counts[index] ?? 0,
        ),
      );
      return res.status(200).json({ sources });
    } catch (error) {
      logger.error('[adminSync] getSyncStatus error:', error);
      return res.status(500).json({ error: 'Failed to load sync status' });
    }
  }

  /**
   * Runs one manual sync to completion in the background. Never throws: every
   * failure path completes the run as `failed` (so the lock is released and
   * the dashboard poll terminates) and writes the matching audit entry
   * best-effort — the audit write can fail without changing the run outcome,
   * because the run itself cannot be rolled back.
   */
  async function executeSyncRun(
    req: ServerRequest,
    caller: CallerContext,
    source: SyncSource,
    run: SyncRunRecord,
  ): Promise<void> {
    let docsSynced = 0;
    let failedUsers = 0;
    try {
      const users = await listSyncUsers(source);
      for (const user of users) {
        try {
          const counts = await syncUser(source, user);
          docsSynced += (counts.imported ?? 0) + (counts.updated ?? 0);
        } catch (error) {
          failedUsers += 1;
          logger.error('[adminSync] sync failed for user', user.id, error);
        }
      }
      const failed = failedUsers > 0;
      await completeSyncRun(run.id, {
        status: failed ? 'failed' : 'success',
        docsSynced,
        error: failed ? SYNC_PARTIAL_FAILURE : null,
      });
      try {
        await writeAudit(
          req,
          caller,
          failed ? 'sync.failed' : 'sync.completed',
          failed ? 'failure' : 'success',
          {
            source,
            trigger: 'manual',
            docsSynced,
            runId: run.id,
          },
        );
      } catch (error) {
        logger.error('[adminSync] completion audit failed (run already finished):', run.id, error);
      }
    } catch (error) {
      logger.error('[adminSync] run aborted:', run.id, error);
      try {
        await completeSyncRun(run.id, { status: 'failed', docsSynced, error: SYNC_FAILED });
      } catch (completeError) {
        logger.error('[adminSync] failed to mark run failed:', run.id, completeError);
      }
      try {
        await writeAudit(req, caller, 'sync.failed', 'failure', {
          source,
          trigger: 'manual',
          docsSynced,
          runId: run.id,
        });
      } catch (auditError) {
        logger.error(
          '[adminSync] failure audit failed (run already finished):',
          run.id,
          auditError,
        );
      }
    }
  }

  async function runSyncHandler(req: ServerRequest, res: Response) {
    try {
      const caller = resolveCaller(req);
      if (!caller) {
        return res.status(401).json({ error: 'Authentication required' });
      }
      const { source: rawSource } = req.params as { source: string };
      if (!isSyncSource(rawSource)) {
        return res.status(400).json({ error: 'unknown-source' });
      }
      const source = rawSource;
      if (!SYNC_RUNNABLE[source]) {
        return res.status(400).json({ error: 'sync-external' });
      }
      const { claimed, run } = await claimSyncRun(source, 'manual', caller.userId);
      if (!claimed) {
        return res
          .status(409)
          .json({ error: 'sync-already-running', runId: run.id, startedAt: run.startedAt });
      }
      let auditId: string | null = null;
      try {
        auditId = await writeAudit(req, caller, 'sync.started', 'success', {
          source,
          trigger: 'manual',
          runId: run.id,
        });
      } catch (error) {
        logger.error('[adminSync] run start audit failed (run claimed):', run.id, error);
      }
      if (!auditId) {
        try {
          await completeSyncRun(run.id, {
            status: 'failed',
            docsSynced: 0,
            error: SYNC_AUDIT_FAILED,
          });
        } catch (completeError) {
          logger.error(
            '[adminSync] failed to mark run failed after audit failure:',
            run.id,
            completeError,
          );
        }
        return res.status(500).json({ error: 'audit-failed' });
      }
      /** Do not await: the response answers at once and the run continues. */
      void executeSyncRun(req, caller, source, run).catch((error) => {
        logger.error('[adminSync] background run failed unexpectedly:', run.id, error);
      });
      return res
        .status(202)
        .json({ source, runId: run.id, startedAt: run.startedAt, status: 'running' });
    } catch (error) {
      logger.error('[adminSync] runSync error:', error);
      return res.status(500).json({ error: 'Failed to start sync' });
    }
  }

  return {
    getSyncStatus: getSyncStatusHandler,
    runSync: runSyncHandler,
  };
}
