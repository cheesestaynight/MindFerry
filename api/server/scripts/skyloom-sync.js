'use strict';
// MindFerry x Skyloom daily incremental sync (host cron, Pro only).
// Runs inside the backend container:
//   docker exec mindferry-backend node /app/api/server/scripts/skyloom-sync.js
// Free users are manual-only: they use Sync now in the Library.
// --check connects, counts Skyloom connections and exits without syncing.
// Standalone cron use (docker exec): register the "~" alias like api/server/index.js does.
//
// Host crontab (add next to the raindrop-sync line, same schedule — the exact
// raindrop line could not be read from this machine at build time; confirm it
// on the VPS when enabling this cron):
//   0 3 * * * docker exec mindferry-backend node /app/api/server/scripts/skyloom-sync.js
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
const { createModels } = require('@librechat/data-schemas');
const { SkyloomConnection, syncSkyloomForUser } = require('~/server/services/skyloom');
async function main() {
  const checkOnly = process.argv.includes('--check');
  const uri = process.env.MONGO_URI;
  if (!uri) {
    console.error('[skyloom-sync] MONGO_URI is not set');
    process.exitCode = 2;
    return;
  }
  await mongoose.connect(uri);
  const { User } = createModels(mongoose);
  const connections = await SkyloomConnection.find({ passwordEnc: { $ne: '' } }).lean();
  console.log(
    '[skyloom-sync] connections: ' + connections.length + (checkOnly ? ' (check only)' : ''),
  );
  if (checkOnly) return;
  let synced = 0,
    skipped = 0,
    failed = 0;
  for (const connection of connections) {
    const user = await User.findById(connection.userId).lean();
    if (!user) {
      console.log('[skyloom-sync] skip unknown user ' + connection.userId);
      skipped += 1;
      continue;
    }
    const entitlement = getEntitlement(user);
    if (!entitlement.isPro) {
      console.log('[skyloom-sync] skip non-Pro user ' + user._id);
      skipped += 1;
      continue;
    }
    try {
      const result = await syncSkyloomForUser({ user, via: 'cron' });
      console.log('[skyloom-sync] user ' + user._id + ': ' + JSON.stringify(result));
      synced += 1;
    } catch (err) {
      console.error('[skyloom-sync] user ' + user._id + ' failed: ' + err.message);
      failed += 1;
    }
  }
  console.log('[skyloom-sync] done synced=' + synced + ' skipped=' + skipped + ' failed=' + failed);
}
main()
  .catch((err) => {
    console.error('[skyloom-sync] fatal: ' + (err && err.message));
    process.exitCode = 1;
  })
  .finally(() => {
    // Disconnect best-effort, then force exit: the service modules pulled in
    // above keep event-loop handles (timers/sockets) open after the work is
    // done, so without an explicit exit Node hangs here forever and the cron
    // flock stays held (seen 28/11: --check printed then hung 276s+).
    // The short delay lets pending stdout flush before exiting.
    mongoose.disconnect().catch(() => undefined);
    setTimeout(() => process.exit(process.exitCode || 0), 500);
  });
