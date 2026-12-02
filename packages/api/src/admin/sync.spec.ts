import { Types } from 'mongoose';
import type { IAuditLog, SyncRunRecord } from '@librechat/data-schemas';
import type { Response } from 'express';
import type { ServerRequest } from '~/types/http';
import type { AdminSyncDeps } from './sync';
import { createAdminSyncHandlers } from './sync';

jest.mock('@librechat/data-schemas', () => ({
  ...jest.requireActual('@librechat/data-schemas'),
  logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));

const adminId = new Types.ObjectId();
const runId = new Types.ObjectId().toString();
const auditId = new Types.ObjectId();

function mockAuditEntry(): IAuditLog {
  return { _id: auditId } as IAuditLog;
}

function mockRun(overrides: Partial<SyncRunRecord> = {}): SyncRunRecord {
  return {
    id: runId,
    source: 'raindrop',
    status: 'running',
    startedAt: new Date('2026-12-01T03:00:00Z'),
    finishedAt: null,
    docsSynced: null,
    error: null,
    trigger: 'manual',
    startedBy: adminId.toString(),
    createdAt: new Date('2026-12-01T03:00:00Z'),
    updatedAt: new Date('2026-12-01T03:00:00Z'),
    ...overrides,
  };
}

function createReqRes(
  overrides: {
    params?: Record<string, string>;
    query?: Record<string, string | string[]>;
    user?: { _id?: Types.ObjectId; id?: string; role?: string; tenantId?: string } | null;
  } = {},
) {
  const req = {
    params: overrides.params ?? {},
    query: overrides.query ?? {},
    body: {},
    headers: { host: 'mindferry.boetha.com' },
    protocol: 'https',
    user:
      overrides.user === null
        ? undefined
        : (overrides.user ?? {
            _id: adminId,
            role: 'ADMIN',
            name: 'Admin',
            email: 'admin@example.com',
          }),
  } as unknown as ServerRequest;
  const json = jest.fn();
  const status = jest.fn().mockReturnValue({ json });
  const res = { status, json } as unknown as Response;

  return { req, res, status, json };
}

function createDeps(overrides: Partial<AdminSyncDeps> = {}): AdminSyncDeps {
  return {
    claimSyncRun: jest.fn().mockResolvedValue({ claimed: true, run: mockRun() }),
    completeSyncRun: jest.fn().mockResolvedValue(mockRun({ status: 'success' })),
    listLatestSyncRuns: jest.fn().mockResolvedValue([]),
    countLibraryDocumentsByProvider: jest.fn().mockResolvedValue(0),
    listSyncUsers: jest.fn().mockResolvedValue([]),
    syncUser: jest.fn().mockResolvedValue({ imported: 0, updated: 0 }),
    recordAuditEntry: jest.fn().mockResolvedValue(mockAuditEntry()),
    ...overrides,
  };
}

/** Lets the fire-and-forget background run finish (it awaits fakes only). */
async function flushBackgroundRun(): Promise<void> {
  for (let i = 0; i < 10; i++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

describe('createAdminSyncHandlers', () => {
  describe('getSyncStatus', () => {
    it('returns one row per source in order with schedules and totals', async () => {
      const deps = createDeps({
        listLatestSyncRuns: jest.fn().mockResolvedValue([
          mockRun({
            source: 'raindrop',
            status: 'success',
            finishedAt: new Date('2026-12-01T03:05:00Z'),
            docsSynced: 12,
            trigger: 'cron',
          }),
        ]),
        countLibraryDocumentsByProvider: jest
          .fn()
          .mockResolvedValueOnce(100)
          .mockResolvedValueOnce(50)
          .mockResolvedValueOnce(129),
      });
      const handlers = createAdminSyncHandlers(deps);
      const { req, res, status, json } = createReqRes();

      await handlers.getSyncStatus(req, res);

      expect(status).toHaveBeenCalledWith(200);
      const body = json.mock.calls[0][0];
      expect(body.sources.map((s: { source: string }) => s.source)).toEqual([
        'raindrop',
        'skyloom',
        'vault',
      ]);
      expect(body.sources[0]).toMatchObject({
        source: 'raindrop',
        schedule: 'daily (host cron)',
        runnable: true,
        lastRunAt: new Date('2026-12-01T03:00:00Z'),
        docsSynced: 12,
        totalDocs: 100,
        status: 'ok',
        error: null,
        trigger: 'cron',
      });
      expect(body.sources[1]).toMatchObject({
        source: 'skyloom',
        schedule: '03:00 UTC daily',
        runnable: true,
        lastRunAt: null,
        docsSynced: null,
        totalDocs: 50,
        status: 'unknown',
        error: null,
        trigger: null,
      });
      expect(body.sources[2]).toMatchObject({
        source: 'vault',
        schedule: '02:30 UTC daily',
        runnable: false,
        totalDocs: 129,
        status: 'unknown',
      });
      expect(deps.countLibraryDocumentsByProvider).toHaveBeenCalledWith('raindrop');
      expect(deps.countLibraryDocumentsByProvider).toHaveBeenCalledWith('skyloom');
      expect(deps.countLibraryDocumentsByProvider).toHaveBeenCalledWith('vault');
    });

    it('maps a running run to unknown with docsSynced null and its trigger', async () => {
      const deps = createDeps({
        listLatestSyncRuns: jest
          .fn()
          .mockResolvedValue([
            mockRun({ source: 'skyloom', status: 'running', trigger: 'manual' }),
          ]),
      });
      const handlers = createAdminSyncHandlers(deps);
      const { req, res, status, json } = createReqRes();

      await handlers.getSyncStatus(req, res);

      expect(status).toHaveBeenCalledWith(200);
      expect(json.mock.calls[0][0].sources[1]).toMatchObject({
        source: 'skyloom',
        lastRunAt: new Date('2026-12-01T03:00:00Z'),
        docsSynced: null,
        status: 'unknown',
        error: null,
        trigger: 'manual',
      });
    });

    it('maps a failed run to error with its fixed error code', async () => {
      const deps = createDeps({
        listLatestSyncRuns: jest.fn().mockResolvedValue([
          mockRun({
            source: 'raindrop',
            status: 'failed',
            finishedAt: new Date('2026-12-01T03:05:00Z'),
            docsSynced: 3,
            error: 'sync-partial-failure',
            trigger: 'cron',
          }),
        ]),
      });
      const handlers = createAdminSyncHandlers(deps);
      const { req, res, json } = createReqRes();

      await handlers.getSyncStatus(req, res);

      expect(json.mock.calls[0][0].sources[0]).toMatchObject({
        status: 'error',
        docsSynced: 3,
        error: 'sync-partial-failure',
        trigger: 'cron',
      });
    });

    it('returns 500 when the reads fail', async () => {
      const deps = createDeps({
        listLatestSyncRuns: jest.fn().mockRejectedValue(new Error('db down')),
      });
      const handlers = createAdminSyncHandlers(deps);
      const { req, res, status, json } = createReqRes();

      await handlers.getSyncStatus(req, res);

      expect(status).toHaveBeenCalledWith(500);
      expect(json).toHaveBeenCalledWith({ error: 'Failed to load sync status' });
    });
  });

  describe('runSync', () => {
    it('returns 400 unknown-source for any other source', async () => {
      const handlers = createAdminSyncHandlers(createDeps());
      const { req, res, status, json } = createReqRes({ params: { source: 'notion' } });

      await handlers.runSync(req, res);

      expect(status).toHaveBeenCalledWith(400);
      expect(json).toHaveBeenCalledWith({ error: 'unknown-source' });
    });

    it('returns 400 sync-external for vault', async () => {
      const handlers = createAdminSyncHandlers(createDeps());
      const { req, res, status, json } = createReqRes({ params: { source: 'vault' } });

      await handlers.runSync(req, res);

      expect(status).toHaveBeenCalledWith(400);
      expect(json).toHaveBeenCalledWith({ error: 'sync-external' });
    });

    it('returns 401 without a caller', async () => {
      const handlers = createAdminSyncHandlers(createDeps());
      const { req, res, status, json } = createReqRes({
        params: { source: 'raindrop' },
        user: null,
      });

      await handlers.runSync(req, res);

      expect(status).toHaveBeenCalledWith(401);
      expect(json).toHaveBeenCalledWith({ error: 'Authentication required' });
    });

    it('returns 409 with runId and startedAt when a run is already running', async () => {
      const running = mockRun({ status: 'running' });
      const deps = createDeps({
        claimSyncRun: jest.fn().mockResolvedValue({ claimed: false, run: running }),
      });
      const handlers = createAdminSyncHandlers(deps);
      const { req, res, status, json } = createReqRes({ params: { source: 'raindrop' } });

      await handlers.runSync(req, res);

      expect(status).toHaveBeenCalledWith(409);
      expect(json).toHaveBeenCalledWith({
        error: 'sync-already-running',
        runId: runId,
        startedAt: new Date('2026-12-01T03:00:00Z'),
      });
      expect(deps.listSyncUsers).not.toHaveBeenCalled();
    });

    it('returns 202 at once and runs the sync in the background', async () => {
      const deps = createDeps({
        listSyncUsers: jest.fn().mockResolvedValue([{ id: 'user-1' }, { id: 'user-2' }]),
        syncUser: jest
          .fn()
          .mockResolvedValueOnce({ imported: 5, updated: 2 })
          .mockResolvedValueOnce({ imported: 0, updated: 3 }),
      });
      const handlers = createAdminSyncHandlers(deps);
      const { req, res, status, json } = createReqRes({ params: { source: 'skyloom' } });

      await handlers.runSync(req, res);

      expect(status).toHaveBeenCalledWith(202);
      expect(json).toHaveBeenCalledWith({
        source: 'skyloom',
        runId,
        startedAt: new Date('2026-12-01T03:00:00Z'),
        status: 'running',
      });
      expect(deps.claimSyncRun).toHaveBeenCalledWith('skyloom', 'manual', adminId.toString());
      // The response is sent before the background run finishes.
      expect(deps.completeSyncRun).not.toHaveBeenCalled();

      await flushBackgroundRun();

      expect(deps.syncUser).toHaveBeenCalledTimes(2);
      expect(deps.syncUser).toHaveBeenCalledWith('skyloom', { id: 'user-1' });
      expect(deps.completeSyncRun).toHaveBeenCalledWith(runId, {
        status: 'success',
        docsSynced: 10,
        error: null,
      });
      const auditCalls = (deps.recordAuditEntry as jest.Mock).mock.calls;
      expect(auditCalls[0][0]).toMatchObject({
        action: 'sync.started',
        outcome: 'success',
        metadata: { source: 'skyloom', trigger: 'manual', runId },
      });
      expect(auditCalls[1][0]).toMatchObject({
        action: 'sync.completed',
        outcome: 'success',
        metadata: { source: 'skyloom', trigger: 'manual', docsSynced: 10, runId },
      });
    });

    it('marks the run failed with partial-failure when a user fails', async () => {
      const deps = createDeps({
        listSyncUsers: jest.fn().mockResolvedValue([{ id: 'user-1' }, { id: 'user-2' }]),
        syncUser: jest
          .fn()
          .mockResolvedValueOnce({ imported: 4, updated: 1 })
          .mockRejectedValueOnce(new Error('raindrop 429')),
      });
      const handlers = createAdminSyncHandlers(deps);
      const { req, res } = createReqRes({ params: { source: 'raindrop' } });

      await handlers.runSync(req, res);
      await flushBackgroundRun();

      expect(deps.completeSyncRun).toHaveBeenCalledWith(runId, {
        status: 'failed',
        docsSynced: 5,
        error: 'sync-partial-failure',
      });
      const auditCalls = (deps.recordAuditEntry as jest.Mock).mock.calls;
      expect(auditCalls[1][0]).toMatchObject({
        action: 'sync.failed',
        outcome: 'failure',
        metadata: { source: 'raindrop', trigger: 'manual', docsSynced: 5, runId },
      });
    });

    it('marks the run failed when listing users throws', async () => {
      const deps = createDeps({
        listSyncUsers: jest.fn().mockRejectedValue(new Error('db down')),
      });
      const handlers = createAdminSyncHandlers(deps);
      const { req, res } = createReqRes({ params: { source: 'raindrop' } });

      await handlers.runSync(req, res);
      await flushBackgroundRun();

      expect(deps.completeSyncRun).toHaveBeenCalledWith(runId, {
        status: 'failed',
        docsSynced: 0,
        error: 'sync-failed',
      });
      const auditCalls = (deps.recordAuditEntry as jest.Mock).mock.calls;
      expect(auditCalls[1][0].action).toBe('sync.failed');
    });

    it('returns 500 audit-failed and fails the run when the start audit fails', async () => {
      const deps = createDeps({
        recordAuditEntry: jest.fn().mockResolvedValue(null),
      });
      const handlers = createAdminSyncHandlers(deps);
      const { req, res, status, json } = createReqRes({ params: { source: 'raindrop' } });

      await handlers.runSync(req, res);

      expect(status).toHaveBeenCalledWith(500);
      expect(json).toHaveBeenCalledWith({ error: 'audit-failed' });
      expect(deps.listSyncUsers).not.toHaveBeenCalled();
      expect(deps.completeSyncRun).toHaveBeenCalledWith(runId, {
        status: 'failed',
        docsSynced: 0,
        error: 'sync-audit-failed',
      });
    });

    it('returns 500 audit-failed when the start audit throws', async () => {
      const deps = createDeps({
        recordAuditEntry: jest.fn().mockRejectedValue(new Error('audit down')),
      });
      const handlers = createAdminSyncHandlers(deps);
      const { req, res, status, json } = createReqRes({ params: { source: 'raindrop' } });

      await handlers.runSync(req, res);

      expect(status).toHaveBeenCalledWith(500);
      expect(json).toHaveBeenCalledWith({ error: 'audit-failed' });
      expect(deps.listSyncUsers).not.toHaveBeenCalled();
    });

    it('returns 500 when the claim throws', async () => {
      const deps = createDeps({
        claimSyncRun: jest.fn().mockRejectedValue(new Error('db down')),
      });
      const handlers = createAdminSyncHandlers(deps);
      const { req, res, status, json } = createReqRes({ params: { source: 'raindrop' } });

      await handlers.runSync(req, res);

      expect(status).toHaveBeenCalledWith(500);
      expect(json).toHaveBeenCalledWith({ error: 'Failed to start sync' });
    });
  });
});
