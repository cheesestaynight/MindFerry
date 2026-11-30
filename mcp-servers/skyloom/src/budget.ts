/**
 * Spend ledger: per-day / per-month caps for bridge-queued batches.
 *
 * Skyloom's own `Budget` is per-batch only; it knows nothing about yesterday.
 * This ledger counts only bridge-queued batches (batches run directly in the
 * Skyloom web UI bypass it — stated plainly, fast follow is a 2a-sync
 * reconciliation). One document per (user, UTC day); the monthly total is
 * computed from the day documents, so there is no second rollup to drift.
 *
 * `recordSpend` is idempotent per batch id: a batch that is polled twice is
 * counted once. Caps come from the environment (SKYLOOM_DAILY_CAP_USD,
 * SKYLOOM_MONTHLY_CAP_USD); there is no unlimited mode.
 */
import mongoose from 'mongoose';
import { MICRO_PER_USD, SkyloomBridgeError, errorResult, formatMicro } from './types';

export const DEFAULT_DAILY_CAP_USD = 10;
export const DEFAULT_MONTHLY_CAP_USD = 50;

export interface Caps {
  dailyCapMicro: number;
  monthlyCapMicro: number;
}

export function parseCapsFromEnv(env: NodeJS.ProcessEnv): Caps {
  const dailyRaw = env.SKYLOOM_DAILY_CAP_USD;
  const monthlyRaw = env.SKYLOOM_MONTHLY_CAP_USD;
  const dailyUsd =
    dailyRaw === undefined || dailyRaw === '' ? DEFAULT_DAILY_CAP_USD : Number(dailyRaw);
  const monthlyUsd =
    monthlyRaw === undefined || monthlyRaw === '' ? DEFAULT_MONTHLY_CAP_USD : Number(monthlyRaw);
  if (!Number.isFinite(dailyUsd) || dailyUsd <= 0) {
    throw new SkyloomBridgeError(
      'SKYLOOM_INVALID_CAP',
      'SKYLOOM_DAILY_CAP_USD must be a positive number of dollars.',
    );
  }
  if (!Number.isFinite(monthlyUsd) || monthlyUsd <= 0) {
    throw new SkyloomBridgeError(
      'SKYLOOM_INVALID_CAP',
      'SKYLOOM_MONTHLY_CAP_USD must be a positive number of dollars.',
    );
  }
  return {
    dailyCapMicro: Math.round(dailyUsd * MICRO_PER_USD),
    monthlyCapMicro: Math.round(monthlyUsd * MICRO_PER_USD),
  };
}

export function dayKey(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function monthKey(date: Date): string {
  return date.toISOString().slice(0, 7);
}

interface SpendBatchEntry {
  batchId: string;
  spentMicro: number;
  recordedAt: Date;
}

const spendSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
    day: { type: String, required: true },
    spentMicro: { type: Number, required: true, default: 0 },
    batches: {
      type: [
        {
          batchId: { type: String, required: true },
          spentMicro: { type: Number, required: true },
          recordedAt: { type: Date, required: true },
        },
      ],
      default: [],
    },
  },
  { timestamps: true, collection: 'skyloomSpend' },
);
spendSchema.index({ userId: 1, day: 1 }, { unique: true });

export function getSpendModel(): mongoose.Model<{
  userId: unknown;
  day: string;
  spentMicro: number;
  batches: SpendBatchEntry[];
}> {
  return (
    (mongoose.models.SkyloomSpend as
      | mongoose.Model<{
          userId: unknown;
          day: string;
          spentMicro: number;
          batches: SpendBatchEntry[];
        }>
      | undefined) ??
    mongoose.model<{
      userId: unknown;
      day: string;
      spentMicro: number;
      batches: SpendBatchEntry[];
    }>('SkyloomSpend', spendSchema)
  );
}

export type CapCheck =
  | {
      ok: true;
      spentTodayMicro: number;
      spentMonthMicro: number;
      remainingDailyMicro: number;
      remainingMonthlyMicro: number;
    }
  | { ok: false; error: { code: string; message: string } };

export class SpendLedger {
  private readonly caps: Caps;

  constructor(caps: Caps) {
    this.caps = caps;
  }

  getCaps(): Caps {
    return this.caps;
  }

  async spentOn(userId: unknown, day: string): Promise<number> {
    const doc = await getSpendModel().findOne({ userId, day }, { spentMicro: 1 }).lean();
    return doc ? doc.spentMicro : 0;
  }

  async spentInMonth(userId: unknown, month: string): Promise<number> {
    const docs = await getSpendModel()
      .find({ userId, day: { $gte: month + '-01', $lt: month + '-32' } }, { spentMicro: 1 })
      .lean();
    return docs.reduce((sum, doc) => sum + (doc.spentMicro || 0), 0);
  }

  async checkCaps(userId: unknown, estimateMicro: number, now = new Date()): Promise<CapCheck> {
    const spentToday = await this.spentOn(userId, dayKey(now));
    const spentMonth = await this.spentInMonth(userId, monthKey(now));
    if (estimateMicro + spentToday > this.caps.dailyCapMicro) {
      return errorResult(
        'SKYLOOM_CAP_EXCEEDED',
        `This batch would pass the daily cap of ${formatMicro(this.caps.dailyCapMicro)} ` +
          `(already spent ${formatMicro(spentToday)} today).`,
      );
    }
    if (estimateMicro + spentMonth > this.caps.monthlyCapMicro) {
      return errorResult(
        'SKYLOOM_CAP_EXCEEDED',
        `This batch would pass the monthly cap of ${formatMicro(this.caps.monthlyCapMicro)} ` +
          `(already spent ${formatMicro(spentMonth)} this month).`,
      );
    }
    return {
      ok: true,
      spentTodayMicro: spentToday,
      spentMonthMicro: spentMonth,
      remainingDailyMicro: this.caps.dailyCapMicro - spentToday,
      remainingMonthlyMicro: this.caps.monthlyCapMicro - spentMonth,
    };
  }

  /**
   * Record a finished batch's spend. Idempotent per batch id: a second call
   * with the same batch id counts nothing. Safe under concurrent calls for
   * the same day (unique user+day index + conditional update).
   */
  async recordSpend(
    userId: unknown,
    batchId: string,
    spentMicro: number,
    at = new Date(),
  ): Promise<void> {
    const model = getSpendModel();
    const day = dayKey(at);
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const updated = await model.updateOne(
        { userId, day, 'batches.batchId': { $ne: batchId } },
        {
          $inc: { spentMicro },
          $push: { batches: { batchId, spentMicro, recordedAt: at } },
        },
      );
      if (updated.modifiedCount === 1) {
        return;
      }
      const doc = await model.findOne({ userId, day }, { _id: 1 }).lean();
      if (doc) {
        // The day exists and the batch is already recorded (or was just
        // recorded by a concurrent call): counting it again would double it.
        return;
      }
      try {
        await model.updateOne(
          { userId, day },
          { $setOnInsert: { spentMicro: 0, batches: [] } },
          { upsert: true },
        );
      } catch (err) {
        // A concurrent call created the day first; retry the conditional
        // update instead of failing on the duplicate key.
        if ((err as { code?: number }).code !== 11000) {
          throw err;
        }
      }
    }
  }
}
