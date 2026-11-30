import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import { SpendLedger } from '../src/budget';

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

describe('SpendLedger', () => {
  test('checkCaps passes under the caps and reports the remainder', async () => {
    const ledger = new SpendLedger({ dailyCapMicro: 10_000_000, monthlyCapMicro: 50_000_000 });
    const check = await ledger.checkCaps(userId, 840_000);
    expect(check.ok).toBe(true);
    if (check.ok) {
      expect(check.remainingDailyMicro).toBe(10_000_000);
      expect(check.remainingMonthlyMicro).toBe(50_000_000);
    }
  });

  test('checkCaps refuses an estimate that would pass the daily cap', async () => {
    const ledger = new SpendLedger({ dailyCapMicro: 10_000_000, monthlyCapMicro: 50_000_000 });
    const check = await ledger.checkCaps(userId, 10_000_001);
    expect(check.ok).toBe(false);
    if (!check.ok) {
      expect(check.error.code).toBe('SKYLOOM_CAP_EXCEEDED');
    }
  });

  test('recordSpend counts a batch once even when recorded twice', async () => {
    const ledger = new SpendLedger({ dailyCapMicro: 10_000_000, monthlyCapMicro: 50_000_000 });
    await ledger.recordSpend(userId, 'run-1', 840_000);
    await ledger.recordSpend(userId, 'run-1', 840_000);
    expect(await ledger.spentOn(userId, new Date().toISOString().slice(0, 10))).toBe(840_000);
  });

  test('recordSpend accumulates different batches and feeds the cap check', async () => {
    const ledger = new SpendLedger({ dailyCapMicro: 1_000_000, monthlyCapMicro: 50_000_000 });
    await ledger.recordSpend(userId, 'run-1', 600_000);
    await ledger.recordSpend(userId, 'run-2', 300_000);
    const check = await ledger.checkCaps(userId, 200_000);
    expect(check.ok).toBe(false);
    const under = await ledger.checkCaps(userId, 100_000);
    expect(under.ok).toBe(true);
    if (under.ok) {
      expect(under.remainingDailyMicro).toBe(100_000);
    }
  });

  test('spentInMonth sums the day documents', async () => {
    const ledger = new SpendLedger({ dailyCapMicro: 10_000_000, monthlyCapMicro: 50_000_000 });
    const month = new Date().toISOString().slice(0, 7);
    await ledger.recordSpend(userId, 'run-1', 500_000, new Date());
    const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000);
    await ledger.recordSpend(userId, 'run-2', 700_000, yesterday);
    expect(await ledger.spentInMonth(userId, month)).toBe(1_200_000);
  });
});
