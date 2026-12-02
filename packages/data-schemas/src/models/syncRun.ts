import type { Model } from 'mongoose';
import type * as t from '~/types';
import syncRunSchema from '~/schema/syncRun';

/**
 * Sync runs are global admin records (one per source), so tenant isolation is
 * intentionally NOT applied here, unlike per-user models.
 */
export function createSyncRunModel(mongoose: typeof import('mongoose')): Model<t.ISyncRun> {
  return mongoose.models.SyncRun || mongoose.model<t.ISyncRun>('SyncRun', syncRunSchema);
}
