/**
 * Admin health route (admin dashboard, Phase 3).
 *
 * GET /api/admin/health — backend uptime, Mongo ping + latency, FreeLLMAPI
 *   reachability, disk usage, Library/user/balance totals, cron statuses and
 *   recent errors. Read-only.
 *
 * All behavior lives in `packages/api/src/admin/health.ts`; this file is
 * wiring only (requires + route registration + the call into the TS module).
 *
 * FreeLLMAPI is reached the way the backend is configured to reach it: the
 * `FREELLMAPI_BASE_URL` env var (`http://freellmapi:3001/v1` in the Docker
 * overlay — see `docs/freellmapi.md`). The check is a GET on `<baseURL>/models`
 * (the endpoint `models.fetch: true` queries on startup), 5 s timeout, with
 * the unified `FREELLMAPI_KEY` as a Bearer token when configured — `/models`
 * requires auth, so without the key freellmapi answers 401 even when healthy
 * (a bare 401 with no key configured reports 'ok' as reachable, never an
 * outage). With no base URL configured the check reports 'unknown' — never a
 * fabricated result. Disk is `fs.statfs` on the backend working directory.
 */
const express = require('express');
const fs = require('fs');
const { createAdminHealthHandlers } = require('@librechat/api');
const { SystemCapabilities } = require('@librechat/data-schemas');
const { requireCapability } = require('~/server/middleware/roles/capabilities');
const { requireJwtAuth } = require('~/server/middleware');
const db = require('~/models');

const router = express.Router();

const requireAdminAccess = requireCapability(SystemCapabilities.ACCESS_ADMIN);

const FREELLMAPI_TIMEOUT_MS = 5000;

async function checkFreellmapi() {
  const baseURL = process.env.FREELLMAPI_BASE_URL;
  if (!baseURL) {
    return { status: 'unknown', detail: 'no freellmapi endpoint configured/found' };
  }
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), FREELLMAPI_TIMEOUT_MS);
    try {
      // `/models` requires the unified key (the same key the app's LLM calls
      // use). Without it freellmapi answers 401 even when healthy, so a bare
      // 401 must not read as an outage.
      const apiKey = process.env.FREELLMAPI_KEY;
      const res = await fetch(`${baseURL.replace(/\/$/, '')}/models`, {
        signal: controller.signal,
        ...(apiKey ? { headers: { Authorization: `Bearer ${apiKey}` } } : {}),
      });
      if (res.status === 401 && !apiKey) {
        return { status: 'ok', detail: 'freellmapi reachable (auth required)' };
      }
      if (!res.ok) {
        return { status: 'error', detail: `freellmapi responded ${res.status}` };
      }
      return { status: 'ok' };
    } finally {
      clearTimeout(timeout);
    }
  } catch {
    return { status: 'error', detail: 'freellmapi unreachable' };
  }
}

async function getDiskUsage() {
  const path = process.cwd();
  const stats = await fs.promises.statfs(path);
  const totalBytes = Number(stats.blocks) * Number(stats.bsize);
  const freeBytes = Number(stats.bavail) * Number(stats.bsize);
  const usedPercent =
    totalBytes > 0 ? Math.round(((totalBytes - freeBytes) / totalBytes) * 1000) / 10 : 0;
  return { path, totalBytes, freeBytes, usedPercent };
}

async function getTotals() {
  const [documents, users, balances] = await Promise.all([
    db.countLibraryDocumentsByProvider(),
    db.countUsers(),
    db.sumAllTokenCredits(),
  ]);
  return { documents, users, balances };
}

async function listFailedAuditEntries(limit) {
  const page = await db.listAuditLogPage(undefined, { outcome: ['failure'], limit });
  return page.entries;
}

const handlers = createAdminHealthHandlers({
  pingMongo: async () => {
    const started = Date.now();
    await db.countUsers();
    return Date.now() - started;
  },
  checkFreellmapi,
  getDiskUsage,
  getTotals,
  listLatestSyncRuns: db.listLatestSyncRuns,
  listRecentFailedSyncRuns: db.listRecentFailedSyncRuns,
  listFailedAuditEntries,
});

router.use(requireJwtAuth, requireAdminAccess);

router.get('/health', handlers.getHealth);

module.exports = router;
