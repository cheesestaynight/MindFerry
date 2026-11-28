/**
 * Admin billing routes — manual subscription grant/revoke.
 *
 * POST /api/admin/users/:id/subscription sets a user's plan/status by hand
 * (no Stripe call; source 'manual'). The change is recorded as a structured
 * audit log line: AUDIT_ACTIONS has no subscription action yet, so the
 * AuditLog collection cannot represent it (adding one is a follow-up).
 */
const express = require('express');
const { SystemCapabilities } = require('@librechat/data-schemas');
const { requireCapability } = require('~/server/middleware/roles/capabilities');
const { requireJwtAuth } = require('~/server/middleware');
const { createModels } = require('@librechat/data-schemas');
const logger = require('~/utils/logger');
const mongoose = require('mongoose');
const { FOUNDING_LOCK_MONTHS } = require('@librechat/api');

const router = express.Router();
const requireAdminAccess = requireCapability(SystemCapabilities.ACCESS_ADMIN);
const requireManageUsers = requireCapability(SystemCapabilities.MANAGE_USERS);
const { User } = createModels(mongoose);

router.use(requireJwtAuth, requireAdminAccess);

const PLANS = ['free', 'pro', 'founding'];
const STATUSES = ['free', 'trialing', 'active', 'past_due', 'canceled', 'incomplete'];

/**
 * POST /:id/subscription — manually set a user's plan and status.
 * Body: { plan, status, currentPeriodEnd, reason }. No Stripe call is made;
 * the change is recorded with source 'manual' in the audit log line.
 */
router.post('/:id/subscription', requireManageUsers, async (req, res, next) => {
  try {
    const { plan, status, currentPeriodEnd, reason } = req.body || {};
    if (plan !== undefined && !PLANS.includes(plan)) {
      return res.status(400).json({ message: 'plan must be one of: free, pro, founding' });
    }
    if (status !== undefined && !STATUSES.includes(status)) {
      return res.status(400).json({ message: 'status must be a valid subscription status' });
    }
    const user = await User.findById(req.params.id);
    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }
    const before = { plan: user.subscriptionPlan, status: user.subscriptionStatus };
    if (plan !== undefined) {
      user.subscriptionPlan = plan;
    }
    if (status !== undefined) {
      user.subscriptionStatus = status;
    }
    if (currentPeriodEnd !== undefined) {
      user.currentPeriodEnd = currentPeriodEnd ? new Date(currentPeriodEnd) : undefined;
    }
    if (user.subscriptionPlan === 'founding' && !user.foundingLockedUntil) {
      const lockedUntil = new Date();
      lockedUntil.setMonth(lockedUntil.getMonth() + FOUNDING_LOCK_MONTHS);
      user.foundingLockedUntil = lockedUntil;
    }
    await user.save();
    logger.info('[billing:admin] Manual subscription change', {
      source: 'manual',
      actorId: String(req.user.id),
      targetUserId: String(user._id),
      before,
      after: { plan: user.subscriptionPlan, status: user.subscriptionStatus },
      reason: reason || null,
    });
    return res.status(200).json({
      id: String(user._id),
      plan: user.subscriptionPlan,
      status: user.subscriptionStatus,
      currentPeriodEnd: user.currentPeriodEnd || null,
      foundingLockedUntil: user.foundingLockedUntil || null,
    });
  } catch (error) {
    return next(error);
  }
});

module.exports = router;
