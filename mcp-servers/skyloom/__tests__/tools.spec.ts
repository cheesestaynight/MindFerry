import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import { SpendLedger } from '../src/budget';
import { ProgressCache } from '../src/skyloomClient';
import { createToolHandlers } from '../src/tools';
import type { SkyloomConnectionDoc } from '../src/types';

let mongod: MongoMemoryServer;
const userId = new mongoose.Types.ObjectId();

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
}, 120000);

afterAll(async () => {
  await mongoose.disconnect();
  await mongod.stop();
});

afterEach(async () => {
  await mongoose.connection.db?.dropDatabase();
});

const connection: SkyloomConnectionDoc = {
  userId,
  skyloomUrl: 'https://skyloom.test',
  skyloomUser: 'admin',
  passwordEnc: 'enc',
};

const batchInput = {
  ideas: ['a cat cafe at sunset', 'a lighthouse at dawn'],
  durationSec: 5,
  aspect: '9:16',
  resolution: '720p',
  mode: 'video',
  expandWithText: false,
  strategy: 'cheapest',
  budgetUsd: 5,
  confirmEstimateUsd: 0.84,
};

function makeHandlers(
  fakeClient: Record<string, unknown>,
  caps = { dailyCapMicro: 10_000_000, monthlyCapMicro: 50_000_000 },
) {
  const ledger = new SpendLedger(caps);
  return {
    ledger,
    handlers: createToolHandlers({
      ledger,
      progress: new ProgressCache(),
      knownBatches: new Map(),
      loadConnection: async () => connection,
      decryptPassword: async () => 'pw',
      makeClient: () => fakeClient as never,
    }),
  };
}

describe('queueBatch', () => {
  test('queues with a fresh matching estimate and returns the server provisional id', async () => {
    const startedAt = 1796000000000;
    const { handlers } = makeHandlers({
      estimate: async () => ({
        ok: true,
        perItem: 420000,
        total: 840000,
        text: '2 video × $0.42 ≈ $0.84',
      }),
      queueBatch: async () => ({ queued: true, startedAt }),
      ensureLogin: async () => 'cookie',
    });
    const result = await handlers.queueBatch(batchInput);
    expect(result).toEqual({
      ok: true,
      batchId: `running-${startedAt}`,
      state: 'running',
      startedAt: new Date(startedAt).toISOString(),
      estimate: { perItemMicro: 420000, totalMicro: 840000, text: '2 video × $0.42 ≈ $0.84' },
      budgetUsd: 5,
    });
  });

  test('refuses when the fresh estimate moved more than 10% from the confirmation', async () => {
    const { handlers } = makeHandlers({
      estimate: async () => ({
        ok: true,
        perItem: 500000,
        total: 1000000,
        text: '2 video × $0.50 ≈ $1.00',
      }),
    });
    const result = await handlers.queueBatch(batchInput);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect((result as { error: { code: string } }).error.code).toBe('SKYLOOM_ESTIMATE_MISMATCH');
    }
  });

  test('returns structured busy on a 409, not an error', async () => {
    const startedAt = 1796000000000;
    const { handlers } = makeHandlers({
      estimate: async () => ({
        ok: true,
        perItem: 420000,
        total: 840000,
        text: '2 video × $0.42 ≈ $0.84',
      }),
      queueBatch: async () => ({ queued: false, busy: true, startedAt }),
    });
    const result = await handlers.queueBatch(batchInput);
    expect(result).toEqual({
      ok: true,
      state: 'busy',
      currentBatch: {
        batchId: `running-${startedAt}`,
        startedAt: new Date(startedAt).toISOString(),
      },
    });
  });

  test('refuses when the estimate would pass the daily cap', async () => {
    const { handlers, ledger } = makeHandlers(
      {
        estimate: async () => ({
          ok: true,
          perItem: 420000,
          total: 840000,
          text: '2 video × $0.42 ≈ $0.84',
        }),
      },
      { dailyCapMicro: 500_000, monthlyCapMicro: 50_000_000 },
    );
    await ledger.recordSpend(userId, 'old-run', 100_000);
    const result = await handlers.queueBatch(batchInput);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect((result as { error: { code: string } }).error.code).toBe('SKYLOOM_CAP_EXCEEDED');
    }
  });

  test('refuses when budgetUsd alone exceeds the day remainder', async () => {
    // Daily cap $1: the $0.02 estimate passes the cap check, but the $5
    // budget exceeds the $1 left today, so the budget check must refuse.
    const { handlers } = makeHandlers(
      {
        estimate: async () => ({
          ok: true,
          perItem: 10000,
          total: 20000,
          text: '2 video × $0.01 ≈ $0.02',
        }),
      },
      { dailyCapMicro: 1_000_000, monthlyCapMicro: 50_000_000 },
    );
    const result = await handlers.queueBatch({ ...batchInput, confirmEstimateUsd: 0.02 });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect((result as { error: { code: string } }).error.code).toBe('SKYLOOM_CAP_EXCEEDED');
    }
  });
});

describe('checkBatchStatus + spend recording', () => {
  const doneCurrent = {
    state: 'done' as const,
    startedAt: 1796000000000,
    outcome: {
      items: [
        {
          idea: 'a cat cafe at sunset',
          ok: true,
          provider: 'kling',
          costMicro: 420000,
          file: 'videos/001.mp4',
        },
        { idea: 'a lighthouse at dawn', ok: false, error: 'provider error' },
      ],
      spentMicro: 420000,
      cancelled: false,
      outputDir: '2026-11-30T03-00-00-000Z',
    },
  };

  test('a done batch records its spend exactly once across repeated polls', async () => {
    const { handlers, ledger } = makeHandlers({
      current: async () => doneCurrent,
    });
    const first = await handlers.checkBatchStatus({});
    expect(first.ok).toBe(true);
    expect((first as { state: string }).state).toBe('done');
    expect((first as { spentMicro: number }).spentMicro).toBe(420000);
    await handlers.checkBatchStatus({});
    const day = new Date().toISOString().slice(0, 10);
    expect(await ledger.spentOn(userId, day)).toBe(420000);
  });

  test('an idle server reports idle with a null batch id', async () => {
    const { handlers } = makeHandlers({ current: async () => ({ state: 'idle' }) });
    expect(await handlers.checkBatchStatus({})).toEqual({ ok: true, batchId: null, state: 'idle' });
  });
});

describe('getBatchDetail', () => {
  test('returns per-item detail with session media URLs and no secrets', async () => {
    const { handlers } = makeHandlers({
      history: async () => [
        {
          id: '2026-11-30T03-00-00-000Z',
          createdAt: '2026-11-30T03:00:00.000Z',
          count: 1,
          okCount: 1,
          spentMicro: 420000,
          cancelled: false,
          items: [
            {
              idea: 'a cat cafe at sunset',
              ok: true,
              provider: 'kling',
              costMicro: 420000,
              file: 'videos/001.mp4',
            },
          ],
        },
      ],
    });
    const result = await handlers.getBatchDetail({ batchId: '2026-11-30T03-00-00-000Z' });
    expect(result.ok).toBe(true);
    const items = (result as { items: { mediaUrl: string }[] }).items;
    expect(items[0].mediaUrl).toBe(
      'https://skyloom.test/media/2026-11-30T03-00-00-000Z/videos/001.mp4',
    );
    expect(JSON.stringify(result)).not.toContain('pw');
    expect(JSON.stringify(result)).not.toContain('sky_session');
  });

  test('refuses a provisional running id', async () => {
    const { handlers } = makeHandlers({});
    const result = await handlers.getBatchDetail({ batchId: 'running-1796000000000' });
    expect(result.ok).toBe(false);
  });
});

describe('cancelBatch', () => {
  test('reports nothing to cancel when idle', async () => {
    const { handlers } = makeHandlers({ current: async () => ({ state: 'idle' }) });
    const result = await handlers.cancelBatch({});
    expect(result).toEqual({ ok: true, cancelled: false, message: 'No batch is running.' });
  });
});
