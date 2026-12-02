import type { Model } from 'mongoose';
import type { ISyncRun, SyncRunClaim, SyncRunRecord, SyncSource, SyncTrigger } from '~/types';
import { isValidObjectIdString } from '~/utils/objectId';
import { createIndexesWithRetry } from '~/utils/retry';
import { SYNC_SOURCES } from '~/types';

/**
 * A `running` run older than this is treated as stale: the process that owned
 * it is gone (a cron run is force-exited by its script; a manual run dies
 * with the backend), so the next claim marks it `failed` with the fixed code
 * `sync-stale-expired` and a new run may start. Six hours is generous on
 * purpose — a full Skyloom run downloads videos and can legitimately take
 * well over an hour — while still bounding how long a dead run can block its
 * source (the daily crons run once a day).
 */
export const STALE_RUN_TIMEOUT_MS: number = 6 * 60 * 60 * 1000;

/** Fixed code recorded when a stale `running` run is expired by a new claim. */
export const STALE_RUN_ERROR: string = 'sync-stale-expired';

/** Cap for the recent-failed-runs list. */
const MAX_RECENT_FAILED_RUNS = 10;

function isDuplicateKeyError(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: number }).code === 11000;
}

function toRecord(doc: ISyncRun): SyncRunRecord {
  return {
    id: String(doc._id),
    source: doc.source,
    status: doc.status,
    startedAt: doc.startedAt,
    finishedAt: doc.finishedAt ?? null,
    docsSynced: doc.docsSynced ?? null,
    error: doc.error ?? null,
    trigger: doc.trigger,
    startedBy: doc.startedBy ?? null,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

export interface SyncRunMethods {
  /**
   * Atomically claims a run for `source`: exactly one caller wins. Returns
   * `{ claimed: true }` with the new `running` run, or `{ claimed: false }`
   * with the run that is already in progress. A stale `running` run (older
   * than `STALE_RUN_TIMEOUT_MS`) is expired first so it can never block its
   * source forever.
   */
  claimSyncRun: (
    source: SyncSource,
    trigger: SyncTrigger,
    startedBy?: string,
  ) => Promise<SyncRunClaim>;
  /**
   * Finishes a `running` run. Only a `running` run transitions; returns
   * `null` when the run does not exist or is no longer running. `error` is a
   * fixed safe code, never raw error text. A finished run always carries a
   * `docsSynced` number (0 when nothing synced): the dashboard poll treats
   * a completed run with `docsSynced` null and no error as still running.
   */
  completeSyncRun: (
    runId: string,
    patch: { status: 'success' | 'failed'; docsSynced?: number; error?: string | null },
  ) => Promise<SyncRunRecord | null>;
  /** Latest run for one source, or `null` when it never ran. */
  getLatestSyncRun: (source: SyncSource) => Promise<SyncRunRecord | null>;
  /** Latest run per source (only sources that have run). */
  listLatestSyncRuns: () => Promise<SyncRunRecord[]>;
  /** Failed runs, newest first, at most `limit` rows (default 10, capped). */
  listRecentFailedSyncRuns: (limit?: number) => Promise<SyncRunRecord[]>;
  /**
   * Library documents with `source.provider === provider`; with no provider,
   * all Library documents. Backs the sync-status `totalDocs` and the health
   * `totals.documents`.
   */
  countLibraryDocumentsByProvider: (provider?: SyncSource) => Promise<number>;
}

export function createSyncRunMethods(mongoose: typeof import('mongoose')): SyncRunMethods {
  function model(): Model<ISyncRun> {
    return mongoose.models.SyncRun as Model<ISyncRun>;
  }

  /**
   * The claim is atomic only under the partial unique index
   * (`{ source: 1 }` where `status: 'running'`). The long-lived server builds
   * indexes at startup, but the cron scripts run with `autoIndex: false`, so
   * the claim builds the index itself the first time — memoized, reset on
   * failure so a later claim retries (same shape as the audit log's
   * `ensureIndexes`). The build goes through `createIndexesWithRetry`: the
   * engine admits one build per collection at a time, so a raw build issued
   * while a peer's build runs fails instead of waiting.
   */
  let indexPromise: Promise<unknown> | null = null;
  function ensureIndexes(): Promise<unknown> {
    if (!indexPromise) {
      indexPromise = createIndexesWithRetry(model()).catch((err: unknown) => {
        indexPromise = null;
        throw err;
      });
    }
    return indexPromise;
  }

  async function claimSyncRun(
    source: SyncSource,
    trigger: SyncTrigger,
    startedBy?: string,
  ): Promise<SyncRunClaim> {
    await ensureIndexes();
    const SyncRun = model();
    const now = new Date();
    /** Expire stale `running` runs for this source before claiming. */
    await SyncRun.updateMany(
      {
        source,
        status: 'running',
        startedAt: { $lt: new Date(now.getTime() - STALE_RUN_TIMEOUT_MS) },
      },
      { $set: { status: 'failed', finishedAt: now, error: STALE_RUN_ERROR } },
    );
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const doc = await SyncRun.create({
          source,
          status: 'running',
          startedAt: now,
          finishedAt: null,
          docsSynced: null,
          error: null,
          trigger,
          startedBy: startedBy ?? null,
        });
        return { claimed: true, run: toRecord(doc) };
      } catch (err) {
        if (!isDuplicateKeyError(err)) {
          throw err;
        }
        const existing = (await SyncRun.findOne({ source, status: 'running' })
          .sort({ startedAt: -1 })
          .lean()) as unknown as ISyncRun | null;
        if (existing) {
          return { claimed: false, run: toRecord(existing) };
        }
        /**
         * Lost a race with a run that finished between the failed insert and
         * the lookup: retry the insert once rather than reporting a phantom
         * conflict.
         */
      }
    }
    const existing = (await SyncRun.findOne({ source, status: 'running' })
      .sort({ startedAt: -1 })
      .lean()) as unknown as ISyncRun | null;
    if (!existing) {
      throw new Error('Failed to claim sync run for ' + source);
    }
    return { claimed: false, run: toRecord(existing) };
  }

  async function completeSyncRun(
    runId: string,
    patch: { status: 'success' | 'failed'; docsSynced?: number; error?: string | null },
  ): Promise<SyncRunRecord | null> {
    if (!isValidObjectIdString(runId)) {
      return null;
    }
    const doc = (await model()
      .findOneAndUpdate(
        { _id: runId, status: 'running' },
        {
          $set: {
            status: patch.status,
            finishedAt: new Date(),
            docsSynced: patch.docsSynced ?? 0,
            error: patch.error ?? null,
          },
        },
        { new: true },
      )
      .lean()) as unknown as ISyncRun | null;
    return doc ? toRecord(doc) : null;
  }

  async function getLatestSyncRun(source: SyncSource): Promise<SyncRunRecord | null> {
    const doc = (await model()
      .findOne({ source })
      .sort({ startedAt: -1, _id: -1 })
      .lean()) as unknown as ISyncRun | null;
    return doc ? toRecord(doc) : null;
  }

  async function listLatestSyncRuns(): Promise<SyncRunRecord[]> {
    const runs = await Promise.all(SYNC_SOURCES.map((source) => getLatestSyncRun(source)));
    return runs.filter((run): run is SyncRunRecord => run !== null);
  }

  async function listRecentFailedSyncRuns(
    limit = MAX_RECENT_FAILED_RUNS,
  ): Promise<SyncRunRecord[]> {
    const capped = Math.min(Math.max(Math.floor(limit) || MAX_RECENT_FAILED_RUNS, 1), 100);
    const docs = (await model()
      .find({ status: 'failed' })
      .sort({ finishedAt: -1, startedAt: -1, _id: -1 })
      .limit(capped)
      .lean()) as unknown as ISyncRun[];
    return docs.map(toRecord);
  }

  async function countLibraryDocumentsByProvider(provider?: SyncSource): Promise<number> {
    const filter = provider ? { 'source.provider': provider } : {};
    return mongoose.models.LibraryDocument.countDocuments(filter);
  }

  return {
    claimSyncRun,
    completeSyncRun,
    getLatestSyncRun,
    listLatestSyncRuns,
    listRecentFailedSyncRuns,
    countLibraryDocumentsByProvider,
  };
}
