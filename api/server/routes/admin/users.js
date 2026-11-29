const express = require('express');
const mongoose = require('mongoose');
const { createAdminUsersHandlers, revokeUserCodeEnvironmentWorkers } = require('@librechat/api');
const { SystemCapabilities, createModels } = require('@librechat/data-schemas');
const { requireCapability } = require('~/server/middleware/roles/capabilities');
const { requireJwtAuth } = require('~/server/middleware');
const {
  drainAgentTriggerDeliveriesForUser,
  prepareAgentTriggerUserPurge,
  cancelAgentTriggerUserPurge,
  purgeAgentTriggerDeliveriesForUser,
} = require('~/server/services/Agents/triggers');
const db = require('~/models');
const { getAppConfig, invalidateCodeEnvironmentConfigCache } = require('~/server/services/Config');

const router = express.Router();

const requireAdminAccess = requireCapability(SystemCapabilities.ACCESS_ADMIN);
const requireReadUsers = requireCapability(SystemCapabilities.READ_USERS);
// const requireManageUsers = requireCapability(SystemCapabilities.MANAGE_USERS);

const { Balance, User } = createModels(mongoose);

const handlers = createAdminUsersHandlers({
  findUsers: db.findUsers,
  countUsers: db.countUsers,
  /**
   * Token balances for the listed users, as plain summaries. Two thin lean
   * reads; the handler joins and maps. Balances live on their own collection,
   * so the list cannot project them from the User doc.
   */
  findBalancesByUserIds: async (userIds) => {
    if (userIds.length === 0) {
      return [];
    }
    const docs = await Balance.find(
      { user: { $in: userIds } },
      'user tokenCredits lastRefill',
    ).lean();
    return docs.map((d) => ({
      userId: String(d.user),
      tokenCredits: d.tokenCredits ?? 0,
      lastRefill: d.lastRefill,
    }));
  },
  /**
   * Balance docs whose user no longer exists. Full reads of both collections,
   * bounded by this deployment's size; the page lists them for cleanup review
   * and nothing here deletes them.
   */
  findOrphanBalances: async () => {
    const [users, balances] = await Promise.all([
      User.find({}, '_id').lean(),
      Balance.find({}, 'user tokenCredits lastRefill').lean(),
    ]);
    const known = new Set(users.map((u) => String(u._id)));
    return balances
      .filter((b) => !known.has(String(b.user)))
      .map((b) => ({
        userId: String(b.user),
        tokenCredits: b.tokenCredits ?? 0,
        lastRefill: b.lastRefill,
      }));
  },
  beginAgentTriggerUserDeletion: db.beginAgentTriggerUserDeletion,
  cancelAgentTriggerUserDeletion: db.cancelAgentTriggerUserDeletion,
  drainAgentTriggerDeliveriesForUser,
  prepareAgentTriggerUserPurge,
  cancelAgentTriggerUserPurge,
  purgeAgentTriggerDeliveriesForUser,
  revokeUserCodeEnvironmentWorkers: async (userId) =>
    revokeUserCodeEnvironmentWorkers({
      mongoose,
      userId,
      appConfig: await getAppConfig({ baseOnly: true }),
    }),
  deleteUserById: db.deleteUserById,
  deleteUserCodeEnvironments: db.deleteUserCodeEnvironments,
  invalidateCodeEnvironmentConfigCache,
  deleteConfig: db.deleteConfig,
  deleteAclEntries: db.deleteAclEntries,
  deletePasskeysByUser: db.deletePasskeysByUser,
});

router.use(requireJwtAuth, requireAdminAccess);

router.get('/', requireReadUsers, handlers.listUsers);
router.get('/search', requireReadUsers, handlers.searchUsers);
// router.delete('/:id', requireManageUsers, handlers.deleteUser);

module.exports = router;
