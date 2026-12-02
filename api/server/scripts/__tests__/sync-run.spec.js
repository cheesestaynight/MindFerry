'use strict';
// sync-run helper tests (Phase 3): cron lock claim/skip + best-effort
// completion/audit. Pure fakes only: no database, no network.
const { tryClaimCronRun, writeSyncAuditBestEffort, finishCronSyncRun } = require('../sync-run');

function createLog() {
  return {
    lines: [],
    errors: [],
    log(line) {
      this.lines.push(line);
    },
    error(line) {
      this.errors.push(line);
    },
  };
}

function createMethods(overrides = {}) {
  return {
    claimSyncRun: jest.fn().mockResolvedValue({
      claimed: true,
      run: { id: 'run-1', startedAt: new Date('2026-12-01T03:00:00Z') },
    }),
    completeSyncRun: jest.fn().mockResolvedValue({ id: 'run-1', status: 'success' }),
    recordAuditEntry: jest.fn().mockResolvedValue({ _id: 'audit-1' }),
    ...overrides,
  };
}

const run = { id: 'run-1', startedAt: new Date('2026-12-01T03:00:00Z') };

describe('tryClaimCronRun', () => {
  it('returns the claimed run and logs the claim', async () => {
    const methods = createMethods();
    const log = createLog();

    const claimed = await tryClaimCronRun(methods, 'raindrop', log);

    expect(claimed).toEqual({ id: 'run-1', startedAt: new Date('2026-12-01T03:00:00Z') });
    expect(methods.claimSyncRun).toHaveBeenCalledWith('raindrop', 'cron');
    expect(log.lines).toEqual(['[raindrop-sync] run run-1 claimed']);
  });

  it('returns null and logs a skip line when a run is already in progress', async () => {
    const methods = createMethods({
      claimSyncRun: jest.fn().mockResolvedValue({
        claimed: false,
        run: { id: 'run-9', startedAt: new Date('2026-12-01T02:55:00Z') },
      }),
    });
    const log = createLog();

    expect(await tryClaimCronRun(methods, 'skyloom', log)).toBeNull();
    expect(log.lines).toEqual([
      '[skyloom-sync] skip: sync already running (run run-9 started 2026-12-01T02:55:00.000Z)',
    ]);
  });

  it('propagates a claim database error (fatal, not a skip)', async () => {
    const methods = createMethods({
      claimSyncRun: jest.fn().mockRejectedValue(new Error('db down')),
    });

    await expect(tryClaimCronRun(methods, 'raindrop', createLog())).rejects.toThrow('db down');
  });
});

describe('writeSyncAuditBestEffort', () => {
  it('writes the entry with a schedule actor and sync_source target', async () => {
    const methods = createMethods();
    const log = createLog();

    await writeSyncAuditBestEffort(
      methods,
      'raindrop',
      'sync.started',
      'success',
      {
        source: 'raindrop',
        trigger: 'cron',
        runId: 'run-1',
      },
      log,
    );

    expect(methods.recordAuditEntry).toHaveBeenCalledWith({
      action: 'sync.started',
      outcome: 'success',
      actor: { type: 'schedule', name: 'raindrop-sync cron' },
      target: { type: 'sync_source', id: 'raindrop', name: 'raindrop' },
      metadata: { source: 'raindrop', trigger: 'cron', runId: 'run-1' },
    });
    expect(log.errors).toEqual([]);
  });

  it('logs and continues when the audit write fails', async () => {
    const methods = createMethods({
      recordAuditEntry: jest.fn().mockRejectedValue(new Error('audit down')),
    });
    const log = createLog();

    await expect(
      writeSyncAuditBestEffort(
        methods,
        'raindrop',
        'sync.completed',
        'success',
        {
          source: 'raindrop',
          trigger: 'cron',
          docsSynced: 3,
          runId: 'run-1',
        },
        log,
      ),
    ).resolves.toBeUndefined();
    expect(log.errors).toEqual([
      '[raindrop-sync] audit sync.completed failed (run run-1): audit down',
    ]);
  });
});

describe('finishCronSyncRun', () => {
  it('completes the run as success and writes sync.completed', async () => {
    const methods = createMethods();
    const log = createLog();

    const result = await finishCronSyncRun(
      methods,
      'skyloom',
      run,
      { docsSynced: 7, failedUsers: 0 },
      log,
    );

    expect(result).toEqual({ status: 'success' });
    expect(methods.completeSyncRun).toHaveBeenCalledWith('run-1', {
      status: 'success',
      docsSynced: 7,
      error: null,
    });
    expect(methods.recordAuditEntry).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'sync.completed',
        outcome: 'success',
        metadata: { source: 'skyloom', trigger: 'cron', docsSynced: 7, runId: 'run-1' },
      }),
    );
    expect(log.errors).toEqual([]);
  });

  it('completes the run as failed with partial-failure when users failed', async () => {
    const methods = createMethods();
    const log = createLog();

    const result = await finishCronSyncRun(
      methods,
      'raindrop',
      run,
      { docsSynced: 4, failedUsers: 2 },
      log,
    );

    expect(result).toEqual({ status: 'failed' });
    expect(methods.completeSyncRun).toHaveBeenCalledWith('run-1', {
      status: 'failed',
      docsSynced: 4,
      error: 'sync-partial-failure',
    });
    expect(methods.recordAuditEntry).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'sync.failed',
        outcome: 'failure',
        metadata: { source: 'raindrop', trigger: 'cron', docsSynced: 4, runId: 'run-1' },
      }),
    );
  });

  it('still writes the audit entry when the completion write fails', async () => {
    const methods = createMethods({
      completeSyncRun: jest.fn().mockRejectedValue(new Error('db down')),
    });
    const log = createLog();

    const result = await finishCronSyncRun(
      methods,
      'raindrop',
      run,
      { docsSynced: 0, failedUsers: 0 },
      log,
    );

    expect(result).toEqual({ status: 'success' });
    expect(log.errors).toEqual(['[raindrop-sync] SyncRun completion failed (run run-1): db down']);
    expect(methods.recordAuditEntry).toHaveBeenCalledTimes(1);
  });

  it('never throws when both writes fail', async () => {
    const methods = createMethods({
      completeSyncRun: jest.fn().mockRejectedValue(new Error('db down')),
      recordAuditEntry: jest.fn().mockRejectedValue(new Error('audit down')),
    });

    await expect(
      finishCronSyncRun(methods, 'raindrop', run, { docsSynced: 0, failedUsers: 0 }, createLog()),
    ).resolves.toEqual({ status: 'success' });
  });
});
