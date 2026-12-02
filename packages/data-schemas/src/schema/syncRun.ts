import { Schema } from 'mongoose';
import type * as t from '~/types';

/**
 * One sync run (manual or cron) per source — the single source of truth for
 * "last run" in the admin sync/health surface, written by both the cron
 * scripts and the manual trigger.
 *
 * The run lock is the partial unique index below: at most one `running` run
 * per source can exist. `claimSyncRun` inserts under it, so two concurrent
 * claims cannot both win even before any index-build window matters (the
 * long-lived server builds indexes at startup; the claim also calls
 * `createIndexes()` first — see `methods/syncRun.ts`).
 *
 * No `toJSON` transform: methods map rows to plain `SyncRunRecord` objects,
 * so Mongoose internals never leak (and the `delete ret.__v` shape trips
 * TS2790 — see `schema/stripeEvent.ts`).
 */
const syncRunSchema: Schema<t.ISyncRun> = new Schema<t.ISyncRun>(
  {
    source: {
      type: String,
      enum: ['raindrop', 'skyloom', 'vault'],
      required: true,
    },
    status: {
      type: String,
      enum: ['running', 'success', 'failed'],
      required: true,
      index: true,
    },
    startedAt: {
      type: Date,
      required: true,
      default: Date.now,
    },
    finishedAt: {
      type: Date,
      default: null,
    },
    docsSynced: {
      type: Number,
      default: null,
    },
    /** Fixed safe code only (e.g. `sync-partial-failure`), never raw text. */
    error: {
      type: String,
      default: null,
    },
    trigger: {
      type: String,
      enum: ['cron', 'manual'],
      required: true,
    },
    /** Admin user id for manual runs; null for cron runs. */
    startedBy: {
      type: String,
      default: null,
    },
  },
  { timestamps: true },
);

/** The run lock: at most one `running` run per source. */
syncRunSchema.index(
  { source: 1 },
  { unique: true, partialFilterExpression: { status: 'running' } },
);
/** Latest-run lookups per source. */
syncRunSchema.index({ source: 1, startedAt: -1 });

export default syncRunSchema;
