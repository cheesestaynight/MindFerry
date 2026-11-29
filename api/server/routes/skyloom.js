'use strict';
// MindFerry x Skyloom Library sync routes. Build only, 2026-11-28.
// POST /api/skyloom/connect verifies the Skyloom server URL + web credentials
// against the Skyloom server BEFORE saving them (a wrong password returns 401
// and nothing is stored). POST /api/skyloom/sync-now starts a
// background sync (202, poll GET /status). Sync runs in the background because
// a first sync downloads video files and can take minutes.
const express = require('express');
const mongoose = require('mongoose');
const logger = require('~/utils/logger');
const { getEntitlement } = require('@librechat/api');
const { requireJwtAuth } = require('~/server/middleware');
const {
  SkyloomConnection,
  verifySkyloomCredentials,
  checkSkyloomAuthCached,
  connectSkyloom,
  disconnectSkyloom,
  syncSkyloomForUser,
  isSyncRunning,
  countLibraryDocuments,
  FREE_CAP_MESSAGE,
} = require('~/server/services/skyloom');
const router = express.Router();
function userIdOf(req) {
  return String(req.user._id || req.user.id);
}
function objectIdOf(req) {
  return new mongoose.Types.ObjectId(userIdOf(req));
}
function notConnected(res) {
  return res.status(404).json({
    code: 'SKYLOOM_NOT_CONNECTED',
    message: 'Skyloom is not connected. Connect Skyloom in Settings first.',
  });
}
router.get('/status', requireJwtAuth, async (req, res) => {
  try {
    const userId = userIdOf(req);
    const connection = await SkyloomConnection.findOne({ userId: objectIdOf(req) }).lean();
    const entitlement = getEntitlement(req.user);
    const libraryCount = await countLibraryDocuments(userId);
    const libraryCap = entitlement.libraryCap === Infinity ? -1 : entitlement.libraryCap;
    if (!connection || !connection.passwordEnc) {
      return res.json({
        connected: false,
        configured: true,
        libraryCount,
        libraryCap,
        isPro: entitlement.isPro,
      });
    }
    // Verify the stored credentials against the Skyloom server: a changed
    // password must not keep reporting "Connected". Only a 401 counts as dead
    // auth; transient errors leave the previous state untouched. The check is
    // cached ~60s per user so an open Settings panel cannot burn the
    // server's login rate limit one poll at a time.
    let authInvalid = false;
    try {
      authInvalid = await checkSkyloomAuthCached(userId, connection);
    } catch (err) {
      logger.warn('[skyloom] status credential check failed', err);
    }
    if (authInvalid) {
      await SkyloomConnection.updateOne(
        { _id: connection._id },
        { $set: { lastSyncStatus: 'auth_failed' } },
      );
      return res.json({
        connected: false,
        authInvalid: true,
        configured: true,
        skyloomUrl: connection.skyloomUrl || '',
        skyloomUser: connection.skyloomUser || '',
        lastSyncAt: connection.lastSyncAt || null,
        lastSyncStatus: 'auth_failed',
        lastSyncCounts: connection.lastSyncCounts || {},
        libraryCount,
        libraryCap,
        isPro: entitlement.isPro,
        freeCapMessage: FREE_CAP_MESSAGE,
      });
    }
    return res.json({
      connected: true,
      configured: true,
      skyloomUrl: connection.skyloomUrl || '',
      skyloomUser: connection.skyloomUser || '',
      lastSyncAt: connection.lastSyncAt || null,
      lastSyncStatus: connection.lastSyncStatus || 'never',
      lastSyncCounts: connection.lastSyncCounts || {},
      libraryCount,
      libraryCap,
      isPro: entitlement.isPro,
      freeCapMessage: FREE_CAP_MESSAGE,
    });
  } catch (err) {
    return res.status(500).json({ code: 'SKYLOOM_STATUS_FAILED', message: err.message });
  }
});
router.post('/connect', requireJwtAuth, async (req, res) => {
  try {
    const { skyloomUrl, skyloomUser, password } = req.body || {};
    if (typeof skyloomUrl !== 'string' || !skyloomUrl.trim()) {
      return res
        .status(400)
        .json({ code: 'SKYLOOM_INVALID_URL', message: 'A Skyloom server URL is required.' });
    }
    if (typeof password !== 'string' || !password) {
      return res
        .status(400)
        .json({ code: 'SKYLOOM_INVALID_PASSWORD', message: 'A Skyloom password is required.' });
    }
    const connected = await connectSkyloom(userIdOf(req), { skyloomUrl, skyloomUser, password });
    return res.json(connected);
  } catch (err) {
    // connectSkyloom throws coded errors with a status for auth (401) and
    // rate-limit (429) failures; validation stays 400, anything else is 500.
    let status = 500;
    if (typeof err.status === 'number') {
      status = err.status;
    } else if (err.code === 'SKYLOOM_INVALID_URL' || err.code === 'SKYLOOM_INVALID_PASSWORD') {
      status = 400;
    }
    return res
      .status(status)
      .json({ code: err.code || 'SKYLOOM_CONNECT_FAILED', message: err.message });
  }
});
router.post('/sync-now', requireJwtAuth, async (req, res) => {
  try {
    const userId = userIdOf(req);
    const connection = await SkyloomConnection.findOne({ userId: objectIdOf(req) });
    if (!connection || !connection.passwordEnc) return notConnected(res);
    // Fail fast on dead auth: do not answer 202 / toast "sync started"
    // for a sync that can never succeed. A bad password is reported as
    // 401 so the UI shows an error instead of a success toast.
    let authOk = true;
    try {
      authOk = await verifySkyloomCredentials(connection);
    } catch (err) {
      logger.warn('[skyloom] sync-now credential check failed', err);
    }
    if (!authOk) {
      await SkyloomConnection.updateOne(
        { _id: connection._id },
        { $set: { lastSyncStatus: 'auth_failed' } },
      );
      return res.status(401).json({
        code: 'SKYLOOM_AUTH_FAILED',
        message: 'Skyloom credentials are no longer valid. Reconnect Skyloom and try again.',
      });
    }
    if (isSyncRunning(userId))
      return res.status(409).json({
        code: 'SKYLOOM_SYNC_RUNNING',
        message: 'A Skyloom sync is already running. Check the status for progress.',
      });
    const { firstSyncCap } = req.body || {};
    syncSkyloomForUser({ user: req.user, firstSyncCap, via: 'sync-now' }).catch(() => undefined);
    return res
      .status(202)
      .json({ status: 'started', message: 'Skyloom sync started. Check the status for progress.' });
  } catch (err) {
    return res.status(500).json({ code: 'SKYLOOM_SYNC_FAILED', message: err.message });
  }
});
router.post('/disconnect', requireJwtAuth, async (req, res) => {
  try {
    const deleted = await disconnectSkyloom(userIdOf(req));
    return res.json({ disconnected: true, deleted });
  } catch (err) {
    return res.status(500).json({ code: 'SKYLOOM_DISCONNECT_FAILED', message: err.message });
  }
});
module.exports = router;
