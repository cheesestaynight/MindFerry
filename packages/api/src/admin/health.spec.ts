import { Types } from 'mongoose';
import type { AdminAuditLogEntry, SyncRunRecord } from '@librechat/data-schemas';
import type { Response } from 'express';
import type { ServerRequest } from '~/types/http';
import type { AdminHealthDeps } from './health';
import { createAdminHealthHandlers } from './health';

jest.mock('@librechat/data-schemas', () => ({
  ...jest.requireActual('@librechat/data-schemas'),
  logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));

const runId = new Types.ObjectId().toString();

function mockRun(overrides: Partial<SyncRunRecord> = {}): SyncRunRecord {
  return {
    id: runId,
    source: 'raindrop',
    status: 'success',
    startedAt: new Date('2026-12-01T03:00:00Z'),
    finishedAt: new Date('2026-12-01T03:05:00Z'),
    docsSynced: 12,
    error: null,
    trigger: 'cron',
    startedBy: null,
    createdAt: new Date('2026-12-01T03:00:00Z'),
    updatedAt: new Date('2026-12-01T03:05:00Z'),
    ...overrides,
  };
}

function mockFailedAudit(overrides: Partial<AdminAuditLogEntry> = {}): AdminAuditLogEntry {
  return {
    id: new Types.ObjectId().toString(),
    schemaVersion: 1,
    category: 'sync',
    action: 'sync.failed',
    outcome: 'failure',
    severity: 'warning',
    actor: { type: 'schedule', name: 'skyloom-sync cron' },
    target: { type: 'sync_source', id: 'skyloom', name: 'skyloom' },
    metadata: { source: 'skyloom', trigger: 'cron', docsSynced: 2, runId },
    integrity: { seq: 7, hash: 'h', prevHash: 'p' },
    timestamp: '2026-12-01T03:06:00.000Z',
    ...overrides,
  };
}

function createReqRes() {
  const req = {
    params: {},
    query: {},
    body: {},
    headers: { host: 'mindferry.boetha.com' },
    protocol: 'https',
    user: { _id: new Types.ObjectId(), role: 'ADMIN', name: 'Admin', email: 'admin@example.com' },
  } as unknown as ServerRequest;
  const json = jest.fn();
  const status = jest.fn().mockReturnValue({ json });
  const res = { status, json } as unknown as Response;

  return { req, res, status, json };
}

function createDeps(overrides: Partial<AdminHealthDeps> = {}): AdminHealthDeps {
  return {
    pingMongo: jest.fn().mockResolvedValue(4),
    checkFreellmapi: jest.fn().mockResolvedValue({ status: 'ok' }),
    getDiskUsage: jest
      .fn()
      .mockResolvedValue({ path: '/app', totalBytes: 1000, freeBytes: 400, usedPercent: 60 }),
    getTotals: jest.fn().mockResolvedValue({ documents: 279, users: 42, balances: 123456 }),
    listLatestSyncRuns: jest.fn().mockResolvedValue([]),
    listRecentFailedSyncRuns: jest.fn().mockResolvedValue([]),
    listFailedAuditEntries: jest.fn().mockResolvedValue([]),
    ...overrides,
  };
}

describe('createAdminHealthHandlers', () => {
  describe('getHealth', () => {
    it('returns backend, mongo, freellmapi, disk, totals, crons and errors', async () => {
      const deps = createDeps({
        listLatestSyncRuns: jest.fn().mockResolvedValue([
          mockRun({ source: 'raindrop', status: 'success' }),
          mockRun({
            source: 'skyloom',
            status: 'failed',
            finishedAt: new Date('2026-12-01T03:07:00Z'),
            docsSynced: 2,
            error: 'sync-partial-failure',
          }),
        ]),
        listRecentFailedSyncRuns: jest.fn().mockResolvedValue([
          mockRun({
            source: 'skyloom',
            status: 'failed',
            finishedAt: new Date('2026-12-01T03:07:00Z'),
            docsSynced: 2,
            error: 'sync-partial-failure',
          }),
        ]),
        listFailedAuditEntries: jest.fn().mockResolvedValue([mockFailedAudit()]),
      });
      const handlers = createAdminHealthHandlers(deps);
      const { req, res, status, json } = createReqRes();

      await handlers.getHealth(req, res);

      expect(status).toHaveBeenCalledWith(200);
      const body = json.mock.calls[0][0];
      expect(body.backend.status).toBe('ok');
      expect(typeof body.backend.uptimeSeconds).toBe('number');
      expect(body.mongo).toEqual({ status: 'ok', latencyMs: 4 });
      expect(body.freellmapi).toEqual({ status: 'ok' });
      expect(body.disk).toEqual({
        path: '/app',
        totalBytes: 1000,
        freeBytes: 400,
        usedPercent: 60,
      });
      expect(body.totals).toEqual({ documents: 279, users: 42, balances: 123456 });
      expect(body.crons).toEqual([
        {
          name: 'raindrop-sync',
          schedule: '03:30 UTC daily',
          lastRunAt: new Date('2026-12-01T03:00:00Z'),
          status: 'ok',
        },
        {
          name: 'skyloom-sync',
          schedule: '03:30 UTC daily',
          lastRunAt: new Date('2026-12-01T03:00:00Z'),
          status: 'error',
        },
        { name: 'vault-export', schedule: '02:30 UTC daily', lastRunAt: null, status: 'unknown' },
        { name: 'backup', schedule: '03:30 UTC daily', lastRunAt: null, status: 'untracked' },
        { name: 'lint', schedule: '03:30 UTC daily', lastRunAt: null, status: 'untracked' },
      ]);
      // Newest first: the failed run finished at 03:07, the failed audit
      // entry was written at 03:06, so the run sorts first.
      expect(body.recentErrors).toEqual([
        {
          at: new Date('2026-12-01T03:07:00Z'),
          source: 'skyloom',
          message: 'Sync run failed (sync-partial-failure)',
        },
        {
          at: new Date('2026-12-01T03:06:00.000Z'),
          source: 'skyloom',
          message: 'Audit failure: sync.failed',
        },
      ]);
    });

    it('maps a running run to an unknown cron status', async () => {
      const deps = createDeps({
        listLatestSyncRuns: jest
          .fn()
          .mockResolvedValue([
            mockRun({ source: 'raindrop', status: 'running', docsSynced: null, finishedAt: null }),
          ]),
      });
      const handlers = createAdminHealthHandlers(deps);
      const { req, res, status, json } = createReqRes();

      await handlers.getHealth(req, res);

      expect(status).toHaveBeenCalledWith(200);
      expect(json.mock.calls[0][0].crons[0]).toEqual({
        name: 'raindrop-sync',
        schedule: '03:30 UTC daily',
        lastRunAt: new Date('2026-12-01T03:00:00Z'),
        status: 'unknown',
      });
    });

    it('reports host-only jobs as untracked, never unknown', async () => {
      // Backup and lint run on the host and write nothing the backend can
      // read, so no SyncRun record can ever exist for them: the page must
      // say "untracked" (cannot observe) rather than "unknown" (never ran).
      const deps = createDeps({
        listLatestSyncRuns: jest
          .fn()
          .mockResolvedValue([
            mockRun({ source: 'raindrop', status: 'success' }),
            mockRun({ source: 'skyloom', status: 'success' }),
          ]),
      });
      const handlers = createAdminHealthHandlers(deps);
      const { req, res, status, json } = createReqRes();

      await handlers.getHealth(req, res);

      expect(status).toHaveBeenCalledWith(200);
      const crons = json.mock.calls[0][0].crons as Array<{
        name: string;
        lastRunAt: unknown;
        status: string;
      }>;
      expect(crons.find((cron) => cron.name === 'backup')).toEqual({
        name: 'backup',
        schedule: '03:30 UTC daily',
        lastRunAt: null,
        status: 'untracked',
      });
      expect(crons.find((cron) => cron.name === 'lint')).toEqual({
        name: 'lint',
        schedule: '03:30 UTC daily',
        lastRunAt: null,
        status: 'untracked',
      });
      // Vault has a record source but no run yet: still 'unknown', a real
      // signal that it never ran or its recording broke.
      expect(crons.find((cron) => cron.name === 'vault-export')).toEqual({
        name: 'vault-export',
        schedule: '02:30 UTC daily',
        lastRunAt: null,
        status: 'unknown',
      });
    });

    it('reports a successful vault run as ok with its last run', async () => {
      const deps = createDeps({
        listLatestSyncRuns: jest.fn().mockResolvedValue([
          mockRun({
            source: 'vault',
            status: 'success',
            startedAt: new Date('2026-12-07T02:30:00Z'),
            finishedAt: new Date('2026-12-07T02:31:00Z'),
            docsSynced: 70,
          }),
        ]),
      });
      const handlers = createAdminHealthHandlers(deps);
      const { req, res, status, json } = createReqRes();

      await handlers.getHealth(req, res);

      expect(status).toHaveBeenCalledWith(200);
      const crons = json.mock.calls[0][0].crons as Array<{
        name: string;
        schedule: string;
        lastRunAt: unknown;
        status: string;
      }>;
      expect(crons.find((cron) => cron.name === 'vault-export')).toEqual({
        name: 'vault-export',
        schedule: '02:30 UTC daily',
        lastRunAt: new Date('2026-12-07T02:30:00Z'),
        status: 'ok',
      });
    });

    it('reports a failed vault run as error', async () => {
      const deps = createDeps({
        listLatestSyncRuns: jest.fn().mockResolvedValue([
          mockRun({
            source: 'vault',
            status: 'failed',
            startedAt: new Date('2026-12-07T02:30:00Z'),
            finishedAt: new Date('2026-12-07T02:30:30Z'),
            docsSynced: 0,
            error: 'sync-failed',
          }),
        ]),
        listRecentFailedSyncRuns: jest.fn().mockResolvedValue([
          mockRun({
            source: 'vault',
            status: 'failed',
            startedAt: new Date('2026-12-07T02:30:00Z'),
            finishedAt: new Date('2026-12-07T02:30:30Z'),
            docsSynced: 0,
            error: 'sync-failed',
          }),
        ]),
      });
      const handlers = createAdminHealthHandlers(deps);
      const { req, res, status, json } = createReqRes();

      await handlers.getHealth(req, res);

      expect(status).toHaveBeenCalledWith(200);
      const body = json.mock.calls[0][0];
      const crons = body.crons as Array<{
        name: string;
        schedule: string;
        lastRunAt: unknown;
        status: string;
      }>;
      expect(crons.find((cron) => cron.name === 'vault-export')).toEqual({
        name: 'vault-export',
        schedule: '02:30 UTC daily',
        lastRunAt: new Date('2026-12-07T02:30:00Z'),
        status: 'error',
      });
      expect(body.recentErrors).toEqual([
        {
          at: new Date('2026-12-07T02:30:30Z'),
          source: 'vault',
          message: 'Sync run failed (sync-failed)',
        },
      ]);
    });

    it('reports mongo error in-band when the ping fails but reads succeed', async () => {
      const deps = createDeps({
        pingMongo: jest.fn().mockRejectedValue(new Error('connection refused')),
      });
      const handlers = createAdminHealthHandlers(deps);
      const { req, res, status, json } = createReqRes();

      await handlers.getHealth(req, res);

      expect(status).toHaveBeenCalledWith(200);
      expect(json.mock.calls[0][0].mongo).toEqual({ status: 'error', detail: 'mongo ping failed' });
      expect(json.mock.calls[0][0].totals).toEqual({ documents: 279, users: 42, balances: 123456 });
    });

    it('passes freellmapi unknown through without fabricating a check', async () => {
      const deps = createDeps({
        checkFreellmapi: jest.fn().mockResolvedValue({
          status: 'unknown',
          detail: 'no freellmapi endpoint configured/found',
        }),
      });
      const handlers = createAdminHealthHandlers(deps);
      const { req, res, status, json } = createReqRes();

      await handlers.getHealth(req, res);

      expect(status).toHaveBeenCalledWith(200);
      expect(json.mock.calls[0][0].freellmapi).toEqual({
        status: 'unknown',
        detail: 'no freellmapi endpoint configured/found',
      });
    });

    it('caps recent errors at 10 newest', async () => {
      const failedRuns = Array.from({ length: 12 }, (_, i) =>
        mockRun({
          id: new Types.ObjectId().toString(),
          status: 'failed',
          finishedAt: new Date(Date.UTC(2026, 11, 1, 3, i, 0)),
          docsSynced: 0,
          error: 'sync-failed',
        }),
      );
      const deps = createDeps({
        listRecentFailedSyncRuns: jest.fn().mockResolvedValue(failedRuns),
      });
      const handlers = createAdminHealthHandlers(deps);
      const { req, res, json } = createReqRes();

      await handlers.getHealth(req, res);

      const errors = json.mock.calls[0][0].recentErrors;
      expect(errors).toHaveLength(10);
      expect(errors[0].at).toEqual(new Date(Date.UTC(2026, 11, 1, 3, 11, 0)));
      expect(errors[9].at).toEqual(new Date(Date.UTC(2026, 11, 1, 3, 2, 0)));
      expect(
        errors.every((e: { message: string }) => e.message === 'Sync run failed (sync-failed)'),
      ).toBe(true);
    });

    it('returns 500 when the totals read fails', async () => {
      const deps = createDeps({
        getTotals: jest.fn().mockRejectedValue(new Error('db down')),
      });
      const handlers = createAdminHealthHandlers(deps);
      const { req, res, status, json } = createReqRes();

      await handlers.getHealth(req, res);

      expect(status).toHaveBeenCalledWith(500);
      expect(json).toHaveBeenCalledWith({ error: 'Failed to load health status' });
    });

    it('returns 500 when the disk read fails', async () => {
      const deps = createDeps({
        getDiskUsage: jest.fn().mockRejectedValue(new Error('statfs failed')),
      });
      const handlers = createAdminHealthHandlers(deps);
      const { req, res, status, json } = createReqRes();

      await handlers.getHealth(req, res);

      expect(status).toHaveBeenCalledWith(500);
      expect(json).toHaveBeenCalledWith({ error: 'Failed to load health status' });
    });
  });
});
