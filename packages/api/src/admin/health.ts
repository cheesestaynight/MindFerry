import { logger } from '@librechat/data-schemas';
import type {
  AdminAuditLogEntry,
  AdminCronStatus,
  AdminHealth,
  AdminRecentError,
  SyncRunRecord,
  SyncSource,
} from '@librechat/data-schemas';
import type { Response } from 'express';
import type { ServerRequest } from '~/types/http';

/**
 * Admin health surface (Phase 3): `GET /api/admin/health`. Read-only.
 *
 * The backend is 'ok' by construction (this handler runs). Mongo is pinged
 * with a cheap read and its latency reported; a failed ping is reported
 * in-band as `mongo.status: 'error'` when the other reads still succeed
 * (a transient blip), while a total DB outage fails the whole handler with
 * a fixed 500 — totals cannot be honestly reported without the database.
 * FreeLLMAPI is checked against `FREELLMAPI_BASE_URL` (see the wiring);
 * with no endpoint configured it reports 'unknown', never a fabricated
 * check. Disk is `fs.statfs` on the backend working directory; the exact
 * path checked is reported.
 *
 * Cron schedules are static, live-verified from the host crontab (read
 * 2026-12-02 during deploy verification, re-checked 2026-12-06): raindrop
 * and skyloom both run 03:30 UTC, vault 02:30 UTC, backup 03:30 UTC; lint
 * runs 03:30 UTC nightly. `lastRunAt` comes from SyncRun records for
 * raindrop/skyloom/vault — the sync cron scripts claim and finish a run
 * (see `api/server/scripts/sync-run.js`), and the vault export script does
 * the same (`api/server/scripts/export-vault.js` claims a 'vault' run
 * before writing files and finishes it after), so a vault run with no
 * record yet reads 'unknown', never a fabricated run — it never ran, or
 * its recording broke. Backup (host `mf-mongodump.sh`) and lint (host
 * `mf-l2-lint.py`) have no record source the backend can read — they run
 * on the host, log to host files the backend container cannot see, and
 * write nothing to Mongo — so they report 'untracked' instead of
 * 'unknown': the backend is saying "I cannot observe this job", not "I
 * don't know if it works".
 */

const RECENT_ERRORS_LIMIT = 10;

interface CronDefinition {
  name: string;
  schedule: string;
  source?: SyncSource;
  /**
   * False for host-only jobs the backend can never observe (no SyncRun
   * record, no audit action, no readable log): they report 'untracked'.
   * Defaults to true — a job with a record source but no run yet is
   * 'unknown', which is a real signal (it never ran, or its recording broke).
   */
  tracked?: boolean;
}

const ADMIN_CRONS: CronDefinition[] = [
  { name: 'raindrop-sync', schedule: '03:30 UTC daily', source: 'raindrop' },
  { name: 'skyloom-sync', schedule: '03:30 UTC daily', source: 'skyloom' },
  { name: 'vault-export', schedule: '02:30 UTC daily', source: 'vault' },
  { name: 'backup', schedule: '03:30 UTC daily', tracked: false },
  { name: 'lint', schedule: '03:30 UTC daily', tracked: false },
];

function toCronStatus(definition: CronDefinition, run: SyncRunRecord | undefined): AdminCronStatus {
  if (definition.tracked === false) {
    return {
      name: definition.name,
      schedule: definition.schedule,
      lastRunAt: null,
      status: 'untracked',
    };
  }
  if (!run) {
    return {
      name: definition.name,
      schedule: definition.schedule,
      lastRunAt: null,
      status: 'unknown',
    };
  }
  let status: AdminCronStatus['status'] = 'unknown';
  if (run.status === 'success') {
    status = 'ok';
  } else if (run.status === 'failed') {
    status = 'error';
  }
  return {
    name: definition.name,
    schedule: definition.schedule,
    lastRunAt: run.startedAt,
    status,
  };
}

/** Fixed text only: the action name and a metadata source, never raw text. */
function auditErrorSource(entry: AdminAuditLogEntry): string {
  const source = entry.metadata?.source;
  if (typeof source === 'string' && source !== '') {
    return source;
  }
  return entry.action.split('.')[0] ?? 'audit';
}

function toRecentErrors(
  failedRuns: SyncRunRecord[],
  failedAudit: AdminAuditLogEntry[],
): AdminRecentError[] {
  const errors: AdminRecentError[] = [
    ...failedRuns.map((run) => ({
      at: run.finishedAt ?? run.startedAt,
      source: run.source,
      message: `Sync run failed (${run.error ?? 'sync-failed'})`,
    })),
    ...failedAudit.map((entry) => ({
      at: new Date(entry.timestamp),
      source: auditErrorSource(entry),
      message: `Audit failure: ${entry.action}`,
    })),
  ];
  errors.sort((a, b) => b.at.getTime() - a.at.getTime());
  return errors.slice(0, RECENT_ERRORS_LIMIT);
}

export interface AdminHealthDeps {
  /** Cheap DB read; resolves with latency ms, rejects when the DB is down. */
  pingMongo: () => Promise<number>;
  /** Never throws: returns 'unknown' when no endpoint can be determined. */
  checkFreellmapi: () => Promise<{ status: 'ok' | 'error' | 'unknown'; detail?: string }>;
  getDiskUsage: () => Promise<{
    path: string;
    totalBytes: number;
    freeBytes: number;
    usedPercent: number;
  }>;
  getTotals: () => Promise<{ documents: number; users: number; balances?: number }>;
  listLatestSyncRuns: () => Promise<SyncRunRecord[]>;
  listRecentFailedSyncRuns: (limit: number) => Promise<SyncRunRecord[]>;
  /** Failed audit entries (`outcome: 'failure'`), newest first. */
  listFailedAuditEntries: (limit: number) => Promise<AdminAuditLogEntry[]>;
}

export function createAdminHealthHandlers(deps: AdminHealthDeps): {
  getHealth: (req: ServerRequest, res: Response) => Promise<Response>;
} {
  const {
    pingMongo,
    checkFreellmapi,
    getDiskUsage,
    getTotals,
    listLatestSyncRuns,
    listRecentFailedSyncRuns,
    listFailedAuditEntries,
  } = deps;

  async function getHealthHandler(req: ServerRequest, res: Response) {
    try {
      const mongoPromise = pingMongo().then(
        (latencyMs) => ({ status: 'ok' as const, latencyMs }),
        () => ({ status: 'error' as const, detail: 'mongo ping failed' }),
      );
      const freellmPromise = checkFreellmapi().catch(() => ({
        status: 'unknown' as const,
        detail: 'freellmapi check failed',
      }));
      const [mongo, freellmapi, totals, disk, runs, failedRuns, failedAudit] = await Promise.all([
        mongoPromise,
        freellmPromise,
        getTotals(),
        getDiskUsage(),
        listLatestSyncRuns(),
        listRecentFailedSyncRuns(RECENT_ERRORS_LIMIT),
        listFailedAuditEntries(RECENT_ERRORS_LIMIT),
      ]);
      const health: AdminHealth = {
        backend: { status: 'ok', uptimeSeconds: Math.floor(process.uptime()) },
        mongo,
        freellmapi,
        disk,
        totals,
        crons: ADMIN_CRONS.map((definition) =>
          toCronStatus(
            definition,
            definition.source ? runs.find((run) => run.source === definition.source) : undefined,
          ),
        ),
        recentErrors: toRecentErrors(failedRuns, failedAudit),
      };
      return res.status(200).json(health);
    } catch (error) {
      logger.error('[adminHealth] getHealth error:', error);
      return res.status(500).json({ error: 'Failed to load health status' });
    }
  }

  return {
    getHealth: getHealthHandler,
  };
}
