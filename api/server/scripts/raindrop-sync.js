'use strict';
// MindFerry x Raindrop daily incremental sync (host cron, Pro only).
// Runs inside the backend container:
//   docker exec mindferry-backend node /app/api/server/scripts/raindrop-sync.js
// Free users are manual-only: they use Sync now in the Library.
// --check connects, counts Raindrop connections and exits without syncing.
// Standalone cron use (docker exec): register the "~" alias like api/server/index.js does.
const path = require('path');
require('module-alias')({ base: path.resolve(__dirname, '../..') });
const mongoose = require('mongoose');
// No auto-indexing: this is a short-lived cron script, and the long-lived
// server already builds the indexes. Without this, Mongoose starts a
// background index build for every model on connect, and the forced exit
// below kills the connection mid-build, flooding the cron log with
// "Index build failed" errors.
mongoose.set('autoIndex', false);
const { getEntitlement } = require('@librechat/api');
const { createMethods, createModels } = require('@librechat/data-schemas');
const { RaindropConnection, syncRaindropsForUser } = require('~/server/services/raindrop');
const { finishCronSyncRun, tryClaimCronRun, writeSyncAuditBestEffort } = require('./sync-run');
async function main() {
  const checkOnly = process.argv.includes('--check');
  const uri = process.env.MONGO_URI;
  if (!uri) {
    console.error('[raindrop-sync] MONGO_URI is not set');
    process.exitCode = 2;
    return;
  }
  await mongoose.connect(uri);
  const { User } = createModels(mongoose);
  const connections = await RaindropConnection.find({ accessTokenEnc: { $ne: '' } }).lean();
  console.log(
    '[raindrop-sync] connections: ' + connections.length + (checkOnly ? ' (check only)' : ''),
  );
  if (checkOnly) return;
  // Mongo-atomic run lock (shared with the manual trigger): a stale `running`
  // run is expired by the claim, a live one makes this run skip cleanly.
  const methods = createMethods(mongoose);
  const run = await tryClaimCronRun(methods, 'raindrop', console);
  if (!run) return;
  await writeSyncAuditBestEffort(
    methods,
    'raindrop',
    'sync.started',
    'success',
    {
      source: 'raindrop',
      trigger: 'cron',
      runId: run.id,
    },
    console,
  );
  let synced = 0,
    skipped = 0,
    failed = 0,
    docsSynced = 0;
  for (const connection of connections) {
    const user = await User.findById(connection.userId).lean();
    if (!user) {
      console.log('[raindrop-sync] skip unknown user ' + connection.userId);
      skipped += 1;
      continue;
    }
    const entitlement = getEntitlement(user);
    if (!entitlement.isPro) {
      console.log('[raindrop-sync] skip non-Pro user ' + user._id);
      skipped += 1;
      continue;
    }
    try {
      const result = await syncRaindropsForUser({ user, via: 'cron' });
      console.log('[raindrop-sync] user ' + user._id + ': ' + JSON.stringify(result));
      docsSynced += (result.imported ?? 0) + (result.updated ?? 0);
      synced += 1;
    } catch (err) {
      console.error('[raindrop-sync] user ' + user._id + ' failed: ' + err.message);
      failed += 1;
    }
  }
  console.log(
    '[raindrop-sync] done synced=' + synced + ' skipped=' + skipped + ' failed=' + failed,
  );
  // Best-effort bookkeeping: never fails the sync itself.
  await finishCronSyncRun(methods, 'raindrop', run, { docsSynced, failedUsers: failed }, console);
}
main()
  .catch((err) => {
    console.error('[raindrop-sync] fatal: ' + (err && err.message));
    process.exitCode = 1;
  })
  .finally(() => {
    // Disconnect best-effort, then force exit: the service modules pulled in
    // above keep event-loop handles (timers/sockets) open after the work is
    // done, so without an explicit exit Node hangs here forever and the cron
    // flock stays held (seen 23/11 + 28/11). The short delay lets pending
    // stdout flush before exiting.
    mongoose.disconnect().catch(() => undefined);
    setTimeout(() => process.exit(process.exitCode || 0), 500);
  });
