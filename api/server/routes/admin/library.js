/**
 * Admin library + billing-read routes (admin dashboard, Phase 2).
 *
 * GET /api/admin/library/documents — list, with owner/kind/source/orphan filters.
 * GET /api/admin/library/documents/:id — full record with contentHtml + text.
 * DELETE /api/admin/library/documents/:id — ACCESS_ADMIN + MANAGE_USERS; same
 *   cascade as the owner's delete, plus a fail-closed audit entry.
 * GET /api/admin/library/briefs — list, with owner/date filters.
 * GET /api/admin/library/briefs/:id — full brief including markdown + html.
 * GET /api/admin/public-links — list of LibraryShare rows.
 * POST /api/admin/public-links/:id/revoke — ACCESS_ADMIN + MANAGE_USERS;
 *   withdraws the link by deleting its row (the product's own mechanism),
 *   plus a fail-closed audit entry.
 * GET /api/admin/stripe-events — read-only list of processed webhook events.
 *
 * All behavior lives in `packages/api/src/admin/library.ts`; this file is
 * wiring only (requires + route registration + the call into the TS module).
 */
const express = require('express');
const { createAdminLibraryHandlers } = require('@librechat/api');
const { SystemCapabilities } = require('@librechat/data-schemas');
const { requireCapability } = require('~/server/middleware/roles/capabilities');
const { requireJwtAuth } = require('~/server/middleware');
const db = require('~/models');

const router = express.Router();

const requireAdminAccess = requireCapability(SystemCapabilities.ACCESS_ADMIN);
const requireManageUsers = requireCapability(SystemCapabilities.MANAGE_USERS);

const handlers = createAdminLibraryHandlers({
  listAdminLibraryDocuments: db.listAdminLibraryDocuments,
  getAdminLibraryDocument: db.getAdminLibraryDocument,
  deleteAdminLibraryDocument: db.deleteAdminLibraryDocument,
  listAdminLibraryBriefs: db.listAdminLibraryBriefs,
  getAdminLibraryBrief: db.getAdminLibraryBrief,
  listAdminLibraryShares: db.listAdminLibraryShares,
  deleteAdminLibraryShare: db.deleteAdminLibraryShare,
  listStripeEvents: db.listStripeEvents,
  recordAuditEntry: db.recordAuditEntry,
});

router.use(requireJwtAuth, requireAdminAccess);

router.get('/library/documents', handlers.listDocuments);
router.get('/library/documents/:id', handlers.getDocument);
router.delete('/library/documents/:id', requireManageUsers, handlers.deleteDocument);
router.get('/library/briefs', handlers.listBriefs);
router.get('/library/briefs/:id', handlers.getBrief);
router.get('/public-links', handlers.listPublicLinks);
router.post('/public-links/:id/revoke', requireManageUsers, handlers.revokePublicLink);
router.get('/stripe-events', handlers.listStripeEvents);

module.exports = router;
