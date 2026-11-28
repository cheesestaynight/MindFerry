"use strict";
// MindFerry x Raindrop REST sync routes. Build only, 2026-11-18.
// GET /api/raindrop/connect starts the per-user OAuth2 flow (read-only sync app).
// GET /api/raindrop/oauth/callback is the redirect URI registered for that app.
// POST /api/raindrop/sync-now starts a background sync (202, poll GET /status).
// Sync runs in the background because a first sync can take minutes at 120 req/min.
const crypto = require("node:crypto");
const express = require("express");
const mongoose = require("mongoose");
const logger = require("~/utils/logger");
const { encryptV2, getEntitlement } = require("@librechat/api");
const { requireJwtAuth } = require("~/server/middleware");
const {
  RaindropConnection,
  writeAudit,
  isSyncConfigured,
  buildAuthorizeUrl,
  exchangeCodeForTokens,
  listCollections,
  verifyRaindropToken,
  disconnectRaindrop,
  syncRaindropsForUser,
  isSyncRunning,
  countLibraryDocuments,
  clientBaseUrl,
  FREE_CAP_MESSAGE,
} = require("~/server/services/raindrop");
const router = express.Router();
function userIdOf(req) {
  return String(req.user._id || req.user.id);
}
function objectIdOf(req) {
  return new mongoose.Types.ObjectId(userIdOf(req));
}
function notConfigured(res) {
  return res.status(503).json({ code: "RAINDROP_NOT_CONFIGURED", message: "Raindrop sync is not configured yet. The Raindrop app credentials have not been supplied." });
}
function notConnected(res) {
  return res.status(404).json({ code: "RAINDROP_NOT_CONNECTED", message: "Raindrop is not connected. Connect Raindrop in Settings first." });
}
router.get("/connect", requireJwtAuth, async (req, res) => {
  try {
    if (!isSyncConfigured()) return notConfigured(res);
    const state = crypto.randomBytes(24).toString("base64url");
    await RaindropConnection.findOneAndUpdate(
      { userId: objectIdOf(req) },
      { $set: { oauthState: state, oauthStateExpiresAt: new Date(Date.now() + 10 * 60 * 1000) }, $setOnInsert: { userId: objectIdOf(req) } },
      { upsert: true, new: true },
    );
    return res.json({ authorizeUrl: buildAuthorizeUrl(state) });
  } catch (err) {
    return res.status(500).json({ code: "RAINDROP_CONNECT_FAILED", message: err.message });
  }
});
router.get("/oauth/callback", async (req, res) => {
  const base = clientBaseUrl();
  try {
    const { code, state } = req.query;
    if (!code) return res.redirect(base + "/oauth/error?error=missing_code");
    if (!state) return res.redirect(base + "/oauth/error?error=missing_state");
    const connection = await RaindropConnection.findOne({ oauthState: String(state) });
    if (!connection || !connection.oauthStateExpiresAt || connection.oauthStateExpiresAt.getTime() < Date.now()) {
      logger.warn("[raindrop] OAuth callback with unknown or expired state");
      return res.redirect(base + "/oauth/error?error=invalid_state");
    }
    const tokens = await exchangeCodeForTokens(String(code));
    // encryptV2 is async (WebCrypto) in this @librechat/api version: without
    // await, a Promise was stored in a String field, save() threw a
    // CastError and every callback failed with ?raindrop=error.
    connection.accessTokenEnc = await encryptV2(tokens.access_token);
    if (tokens.refresh_token) connection.refreshTokenEnc = await encryptV2(tokens.refresh_token);
    connection.tokenExpiresAt = new Date(Date.now() + (tokens.expires_in || 1209600) * 1000);
    connection.scope = tokens.scope || "read";
    connection.oauthState = "";
    connection.oauthStateExpiresAt = null;
    connection.lastSyncStatus = "connected";
    await connection.save();
    await writeAudit(String(connection.userId), "oauth.connect", "raindropConnection", String(connection.userId), "oauth", {});
    return res.redirect(base + "/oauth/success?serverName=Raindrop");
  } catch (err) {
    logger.error("[raindrop] OAuth callback failed", err);
    return res.redirect(base + "/oauth/error?error=callback_failed");
  }
});
router.get("/status", requireJwtAuth, async (req, res) => {
  try {
    const userId = userIdOf(req);
    const connection = await RaindropConnection.findOne({ userId: objectIdOf(req) }).lean();
    const entitlement = getEntitlement(req.user);
    const libraryCount = await countLibraryDocuments(userId);
    const libraryCap = entitlement.libraryCap === Infinity ? -1 : entitlement.libraryCap;
    if (!connection || !connection.accessTokenEnc) {
      return res.json({ connected: false, configured: isSyncConfigured(), libraryCount, libraryCap, isPro: entitlement.isPro });
    }
    // Verify the stored token against the Raindrop API: a token revoked on
    // the Raindrop side must not keep reporting "Connected". Only a 401/403
    // (or a failed refresh) counts as a dead token; transient API errors
    // leave the previous state untouched.
    let tokenInvalid = false;
    try {
      tokenInvalid = !(await verifyRaindropToken(connection));
    } catch (err) {
      logger.warn("[raindrop] status token check failed", err);
    }
    if (tokenInvalid) {
      await RaindropConnection.updateOne(
        { _id: connection._id },
        { $set: { lastSyncStatus: "token_revoked" } },
      );
      return res.json({
        connected: false,
        tokenInvalid: true,
        configured: true,
        collectionIds: connection.collectionIds || [],
        lastSyncAt: connection.lastSyncAt || null,
        lastSyncStatus: "token_revoked",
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
      collectionIds: connection.collectionIds || [],
      lastSyncAt: connection.lastSyncAt || null,
      lastSyncStatus: connection.lastSyncStatus || "never",
      lastSyncCounts: connection.lastSyncCounts || {},
      libraryCount,
      libraryCap,
      isPro: entitlement.isPro,
      freeCapMessage: FREE_CAP_MESSAGE,
    });
  } catch (err) {
    return res.status(500).json({ code: "RAINDROP_STATUS_FAILED", message: err.message });
  }
});
router.get("/collections", requireJwtAuth, async (req, res) => {
  try {
    if (!isSyncConfigured()) return notConfigured(res);
    const connection = await RaindropConnection.findOne({ userId: objectIdOf(req) });
    if (!connection || !connection.accessTokenEnc) return notConnected(res);
    const items = await listCollections(connection);
    return res.json({ items });
  } catch (err) {
    const status = err.code === "RAINDROP_AUTH_EXPIRED" || err.status === 401 ? 401 : 500;
    return res.status(status).json({ code: err.code || "RAINDROP_COLLECTIONS_FAILED", message: err.message });
  }
});
router.post("/collections", requireJwtAuth, async (req, res) => {
  try {
    const { collectionIds } = req.body || {};
    if (!Array.isArray(collectionIds)) return res.status(400).json({ code: "RAINDROP_INVALID_COLLECTIONS", message: "collectionIds must be an array of Raindrop collection ids." });
    const ids = collectionIds.map((id) => Number(id)).filter((id) => Number.isFinite(id));
    const connection = await RaindropConnection.findOneAndUpdate({ userId: objectIdOf(req) }, { $set: { collectionIds: ids } }, { new: true });
    if (!connection) return notConnected(res);
    return res.json({ collectionIds: connection.collectionIds || [] });
  } catch (err) {
    return res.status(500).json({ code: "RAINDROP_COLLECTIONS_FAILED", message: err.message });
  }
});
router.post("/sync-now", requireJwtAuth, async (req, res) => {
  try {
    if (!isSyncConfigured()) return notConfigured(res);
    const userId = userIdOf(req);
    const connection = await RaindropConnection.findOne({ userId: objectIdOf(req) });
    if (!connection || !connection.accessTokenEnc) return notConnected(res);
    // Fail fast on a dead token: do not answer 202 / toast "sync started"
    // for a sync that can never succeed. A revoked token is reported as
    // 401 so the UI shows an error instead of a success toast.
    let tokenOk = true;
    try {
      tokenOk = await verifyRaindropToken(connection);
    } catch (err) {
      logger.warn("[raindrop] sync-now token check failed", err);
    }
    if (!tokenOk) {
      await RaindropConnection.updateOne(
        { _id: connection._id },
        { $set: { lastSyncStatus: "token_revoked" } },
      );
      return res.status(401).json({ code: "RAINDROP_TOKEN_REVOKED", message: "Raindrop token is no longer valid. Reconnect Raindrop and try again." });
    }
    if (isSyncRunning(userId)) return res.status(409).json({ code: "RAINDROP_SYNC_RUNNING", message: "A Raindrop sync is already running. Check the status for progress." });
    const { collectionIds, firstSyncCap } = req.body || {};
    syncRaindropsForUser({ user: req.user, collectionIds, firstSyncCap, via: "sync-now" }).catch(() => undefined);
    return res.status(202).json({ status: "started", message: "Raindrop sync started. Check the status for progress." });
  } catch (err) {
    return res.status(500).json({ code: "RAINDROP_SYNC_FAILED", message: err.message });
  }
});
router.post("/disconnect", requireJwtAuth, async (req, res) => {
  try {
    const deleted = await disconnectRaindrop(userIdOf(req));
    return res.json({ disconnected: true, deleted });
  } catch (err) {
    return res.status(500).json({ code: "RAINDROP_DISCONNECT_FAILED", message: err.message });
  }
});
module.exports = router;
