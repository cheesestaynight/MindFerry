import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import type { ISyncRun } from '~/types';
import {
  STALE_RUN_ERROR,
  STALE_RUN_TIMEOUT_MS,
  createSyncRunMethods,
  type SyncRunMethods,
} from './syncRun';
import libraryDocumentSchema from '~/schema/libraryDocument';
import { createSyncRunModel } from '~/models/syncRun';

let mongoServer: MongoMemoryServer;
let methods: SyncRunMethods;

beforeAll(async () => {
  mongoServer = await MongoMemoryServer.create();
  createSyncRunModel(mongoose);
  if (!mongoose.models.LibraryDocument) {
    mongoose.model('LibraryDocument', libraryDocumentSchema);
  }
  methods = createSyncRunMethods(mongoose);
  await mongoose.connect(mongoServer.getUri());
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongoServer.stop();
});

beforeEach(async () => {
  await mongoose.connection.dropDatabase();
  await Promise.all(Object.values(mongoose.models).map((model) => model.createIndexes()));
});

async function createRunningRun(source: 'raindrop' | 'skyloom', startedAt: Date) {
  return mongoose.models.SyncRun.create({
    source,
    status: 'running',
    startedAt,
    trigger: 'cron',
  });
}

async function createLibraryDoc(provider: string | undefined, userId: string) {
  return mongoose.models.LibraryDocument.create({
    userId: new mongoose.Types.ObjectId(userId),
    urlKey: `key-${provider ?? 'web'}-${Math.random()}`,
    normalizedUrl: 'https://example.test/post',
    kind: 'article',
    title: 'Test doc',
    contentHash: 'a'.repeat(64),
    wordCount: 5,
    readingMinutes: 1,
    fetchedAt: new Date(),
    ...(provider ? { source: { provider } } : {}),
  });
}

describe('claimSyncRun', () => {
  it('claims a run when none is running', async () => {
    const { claimed, run } = await methods.claimSyncRun('raindrop', 'manual', 'admin-1');
    expect(claimed).toBe(true);
    expect(run).toMatchObject({
      source: 'raindrop',
      status: 'running',
      trigger: 'manual',
      startedBy: 'admin-1',
      docsSynced: null,
      error: null,
    });
    expect(typeof run.id).toBe('string');
  });

  it('refuses a second claim while a run is in progress', async () => {
    const first = await methods.claimSyncRun('raindrop', 'cron');
    const second = await methods.claimSyncRun('raindrop', 'manual', 'admin-1');
    expect(first.claimed).toBe(true);
    expect(second.claimed).toBe(false);
    expect(second.run.id).toBe(first.run.id);
    expect(second.run.status).toBe('running');
  });

  it('lets exactly one of two concurrent claims win', async () => {
    const [a, b] = await Promise.all([
      methods.claimSyncRun('skyloom', 'manual', 'admin-1'),
      methods.claimSyncRun('skyloom', 'cron'),
    ]);
    const winners = [a, b].filter((result) => result.claimed);
    const losers = [a, b].filter((result) => !result.claimed);
    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(1);
    expect(losers[0].run.id).toBe(winners[0].run.id);
    expect(
      await mongoose.models.SyncRun.countDocuments({ source: 'skyloom', status: 'running' }),
    ).toBe(1);
  });

  it('claims are independent per source', async () => {
    const raindrop = await methods.claimSyncRun('raindrop', 'cron');
    const skyloom = await methods.claimSyncRun('skyloom', 'cron');
    expect(raindrop.claimed).toBe(true);
    expect(skyloom.claimed).toBe(true);
  });

  it('expires a stale running run and lets a new claim win', async () => {
    const stale = await createRunningRun(
      'raindrop',
      new Date(Date.now() - STALE_RUN_TIMEOUT_MS - 1000),
    );
    const { claimed, run } = await methods.claimSyncRun('raindrop', 'cron');
    expect(claimed).toBe(true);
    expect(run.id).not.toBe(String(stale._id));
    const expired = (await mongoose.models.SyncRun.findById(
      stale._id,
    ).lean()) as unknown as ISyncRun | null;
    expect(expired).toMatchObject({ status: 'failed', error: STALE_RUN_ERROR });
    expect(expired?.finishedAt).toBeInstanceOf(Date);
  });

  it('does not expire a fresh running run', async () => {
    const fresh = await createRunningRun('raindrop', new Date());
    const { claimed, run } = await methods.claimSyncRun('raindrop', 'cron');
    expect(claimed).toBe(false);
    expect(run.id).toBe(String(fresh._id));
  });
});

describe('completeSyncRun', () => {
  it('finishes a running run with docsSynced', async () => {
    const { run } = await methods.claimSyncRun('raindrop', 'manual', 'admin-1');
    const finished = await methods.completeSyncRun(run.id, {
      status: 'success',
      docsSynced: 12,
    });
    expect(finished).toMatchObject({
      id: run.id,
      status: 'success',
      docsSynced: 12,
      error: null,
    });
    expect(finished?.finishedAt).toBeInstanceOf(Date);
  });

  it('defaults docsSynced to 0 when omitted', async () => {
    const { run } = await methods.claimSyncRun('raindrop', 'manual', 'admin-1');
    const finished = await methods.completeSyncRun(run.id, {
      status: 'failed',
      error: 'sync-failed',
    });
    expect(finished).toMatchObject({ status: 'failed', docsSynced: 0, error: 'sync-failed' });
  });

  it('returns null for a run that is no longer running', async () => {
    const { run } = await methods.claimSyncRun('raindrop', 'manual', 'admin-1');
    await methods.completeSyncRun(run.id, { status: 'success', docsSynced: 1 });
    expect(await methods.completeSyncRun(run.id, { status: 'success', docsSynced: 2 })).toBeNull();
  });

  it('returns null for an invalid id', async () => {
    expect(await methods.completeSyncRun('not-an-id', { status: 'success' })).toBeNull();
  });
});

describe('latest and failed runs', () => {
  it('returns the latest run per source', async () => {
    const first = await methods.claimSyncRun('raindrop', 'cron');
    await methods.completeSyncRun(first.run.id, { status: 'success', docsSynced: 1 });
    const second = await methods.claimSyncRun('raindrop', 'manual', 'admin-1');
    expect(await methods.getLatestSyncRun('raindrop')).toMatchObject({ id: second.run.id });
    expect(await methods.getLatestSyncRun('skyloom')).toBeNull();
    const latest = await methods.listLatestSyncRuns();
    expect(latest.map((run) => run.source)).toEqual(['raindrop']);
  });

  it('lists failed runs newest first', async () => {
    const a = await methods.claimSyncRun('raindrop', 'cron');
    await methods.completeSyncRun(a.run.id, {
      status: 'failed',
      docsSynced: 0,
      error: 'sync-failed',
    });
    const b = await methods.claimSyncRun('skyloom', 'cron');
    await methods.completeSyncRun(b.run.id, {
      status: 'failed',
      docsSynced: 2,
      error: 'sync-partial-failure',
    });
    const c = await methods.claimSyncRun('raindrop', 'cron');
    await methods.completeSyncRun(c.run.id, { status: 'success', docsSynced: 5 });
    const failed = await methods.listRecentFailedSyncRuns();
    expect(failed.map((run) => run.source)).toEqual(['skyloom', 'raindrop']);
    expect(failed[0]).toMatchObject({ error: 'sync-partial-failure' });
  });
});

describe('countLibraryDocumentsByProvider', () => {
  it('counts docs per provider and all docs with no provider', async () => {
    const userId = new mongoose.Types.ObjectId().toString();
    await createLibraryDoc('raindrop', userId);
    await createLibraryDoc('raindrop', userId);
    await createLibraryDoc('skyloom', userId);
    await createLibraryDoc('vault', userId);
    await createLibraryDoc(undefined, userId);
    expect(await methods.countLibraryDocumentsByProvider('raindrop')).toBe(2);
    expect(await methods.countLibraryDocumentsByProvider('skyloom')).toBe(1);
    expect(await methods.countLibraryDocumentsByProvider('vault')).toBe(1);
    expect(await methods.countLibraryDocumentsByProvider()).toBe(5);
  });
});
