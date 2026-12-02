/**
 * Admin sync routes (admin dashboard, Phase 3).
 *
 * GET /api/admin/sync/status — per-source schedule, last run and Library
 *   totals. Read-only.
 * POST /api/admin/sync/:source/run — ACCESS_ADMIN + MANAGE_USERS; starts one
 *   manual sync asynchronously (202 at once) under the same Mongo-atomic
 *   claim the cron scripts use. Vault is not runnable from here (400
 *   `sync-external`).
 *
 * All behavior lives in `packages/api/src/admin/sync.ts`; this file is
 * wiring only (requires + route registration + the call into the TS module).
 * The per-user sync functions are the existing legacy services, scoped
 * exactly like the cron scripts: Pro users with a connection, `via: 'manual'`.
 */
const express = require('express');
const mongoose = require('mongoose');
const { createAdminSyncHandlers, getEntitlement } = require('@librechat/api');
const { createModels, SystemCapabilities } = require('@librechat/data-schemas');
const { requireCapability } = require('~/server/middleware/roles/capabilities');
const { requireJwtAuth } = require('~/server/middleware');
const db = require('~/models');
const { RaindropConnection, syncRaindropsForUser } = require('~/server/services/raindrop');
const { SkyloomConnection, syncSkyloomForUser } = require('~/server/services/skyloom');

const router = express.Router();

const requireAdminAccess = requireCapability(SystemCapabilities.ACCESS_ADMIN);
const requireManageUsers = requireCapability(SystemCapabilities.MANAGE_USERS);

/**
 * Pro users with a connection for `source`, in connection order — the same
 * scope the cron scripts sync. Users without a connection, unknown users and
 * non-Pro users are skipped silently, as the scripts do.
 */
async function listSyncUsers(source) {
  const { User } = createModels(mongoose);
  const isRaindrop = source === 'raindrop';
  const Connection = isRaindrop ? RaindropConnection : SkyloomConnection;
  const tokenField = isRaindrop ? 'accessTokenEnc' : 'passwordEnc';
  const connections = await Connection.find({ [tokenField]: { $ne: '' } }).lean();
  const users = [];
  for (const connection of connections) {
    const user = await User.findById(connection.userId).lean();
    if (!user || !getEntitlement(user).isPro) {
      continue;
    }
    users.push({ id: String(user._id), name: user.name, email: user.email });
  }
  return users;
}

/** Syncs one user via the existing service; throws on a per-user failure. */
async function syncUser(source, user) {
  const { User } = createModels(mongoose);
  const fullUser = await User.findById(user.id).lean();
  if (!fullUser) {
    const err = new Error('User not found for sync');
    err.code = 'SYNC_USER_NOT_FOUND';
    throw err;
  }
  const result =
    source === 'raindrop'
      ? await syncRaindropsForUser({ user: fullUser, via: 'manual' })
      : await syncSkyloomForUser({ user: fullUser, via: 'manual' });
  return { imported: result.imported ?? 0, updated: result.updated ?? 0 };
}

const handlers = createAdminSyncHandlers({
  claimSyncRun: db.claimSyncRun,
  completeSyncRun: db.completeSyncRun,
  listLatestSyncRuns: db.listLatestSyncRuns,
  countLibraryDocumentsByProvider: db.countLibraryDocumentsByProvider,
  listSyncUsers,
  syncUser,
  recordAuditEntry: db.recordAuditEntry,
});

router.use(requireJwtAuth, requireAdminAccess);

router.get('/sync/status', handlers.getSyncStatus);
router.post('/sync/:source/run', requireManageUsers, handlers.runSync);

module.exports = router;
