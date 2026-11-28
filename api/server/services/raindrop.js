"use strict";
// MindFerry x Raindrop REST sync service. Build only, 2026-11-18.
// Raindrop REST API: api.raindrop.io/rest/v1. OAuth2 uses the v2 endpoints
// from Raindrop live metadata (api.raindrop.io/.well-known/oauth-authorization-server).
// Tokens expire after 2 weeks and are refreshed with the refresh_token grant.
// Rate limit is 120 requests per minute: one request per 550 ms minimum, backoff on 429.
// Library cap: Free stops at 25 docs, Pro is uncapped.
const crypto = require("node:crypto");
const mongoose = require("mongoose");
const { encryptV2, decryptV2, getEntitlement } = require("@librechat/api");
const { createModels } = require("@librechat/data-schemas");
const db = require("~/models");
let logger = console;
try {
  const config = require("~/config");
  if (config && config.logger) logger = config.logger;
} catch (err) {
  logger = console;
}
const RAINDROP_API = "https://api.raindrop.io/rest/v1";
const OAUTH_AUTHORIZE_URL = "https://api.raindrop.io/v2/oauth/authorize";
const OAUTH_TOKEN_URL = "https://api.raindrop.io/v2/oauth/access_token";
const FIRST_SYNC_CAP = 200;
const PAGE_SIZE = 50;
const MIN_REQUEST_INTERVAL_MS = 550;
const MAX_RETRIES = 3;
const FREE_LIBRARY_DOC_CAP = 25;
const FREE_CAP_MESSAGE = "Free plan allows 25 library documents. Upgrade to Pro to sync more.";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const connectionSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, required: true, unique: true, index: true },
    accessTokenEnc: { type: String, default: "" },
    refreshTokenEnc: { type: String, default: "" },
    tokenExpiresAt: { type: Date },
    scope: { type: String, default: "" },
    collectionIds: { type: [Number], default: [] },
    lastSyncAt: { type: Date },
    lastSyncStatus: { type: String, default: "never" },
    lastSyncCounts: { type: mongoose.Schema.Types.Mixed, default: {} },
    oauthState: { type: String, default: "" },
    oauthStateExpiresAt: { type: Date },
    raindropUserId: { type: Number },
  },
  { timestamps: true, collection: "raindropConnections" },
);
const RaindropConnection = mongoose.models.RaindropConnection || mongoose.model("RaindropConnection", connectionSchema);
const auditSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
    action: { type: String, required: true, index: true },
    targetType: { type: String, default: "" },
    targetId: { type: String, default: "" },
    via: { type: String, default: "" },
    detail: { type: mongoose.Schema.Types.Mixed, default: {} },
  },
  { timestamps: true, collection: "raindropAudit" },
);
const RaindropAudit = mongoose.models.RaindropAudit || mongoose.model("RaindropAudit", auditSchema);
async function writeAudit(userId, action, targetType, targetId, via, detail) {
  try {
    await RaindropAudit.create({ userId, action, targetType, targetId, via, detail: detail || {} });
  } catch (err) {
    logger.warn("[raindrop] audit write failed: " + err.message);
  }
}
function syncClientConfig() {
  return {
    clientId: process.env.RAINDROP_SYNC_CLIENT_ID || "",
    clientSecret: process.env.RAINDROP_SYNC_CLIENT_SECRET || "",
  };
}
function isSyncConfigured() {
  const { clientId, clientSecret } = syncClientConfig();
  return Boolean(clientId && clientSecret);
}
function redirectUri() {
  const host = (process.env.DOMAIN_SERVER || "mindferry.boetha.com").replace(/^https?:\/\//, "").replace(/\/$/, "");
  return "https://" + host + "/api/raindrop/oauth/callback";
}
function clientBaseUrl() {
  const host = (process.env.DOMAIN_CLIENT || process.env.DOMAIN_SERVER || "mindferry.boetha.com").replace(/^https?:\/\//, "").replace(/\/$/, "");
  return "https://" + host;
}
function buildAuthorizeUrl(state) {
  const { clientId } = syncClientConfig();
  const params = new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri(), response_type: "code", scope: "read", state });
  return OAUTH_AUTHORIZE_URL + "?" + params.toString();
}
async function exchangeCodeForTokens(code) {
  const { clientId, clientSecret } = syncClientConfig();
  const body = new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: redirectUri(), client_id: clientId, client_secret: clientSecret });
  const res = await fetch(OAUTH_TOKEN_URL, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) {
    const err = new Error("Raindrop token exchange failed: " + (data.error || res.status));
    err.code = "RAINDROP_TOKEN_EXCHANGE_FAILED";
    err.status = res.status;
    throw err;
  }
  return data;
}
async function refreshAccessToken(connection) {
  const { clientId, clientSecret } = syncClientConfig();
  const refreshToken = await decryptV2(connection.refreshTokenEnc);
  const body = new URLSearchParams({ grant_type: "refresh_token", refresh_token: refreshToken, client_id: clientId, client_secret: clientSecret });
  const res = await fetch(OAUTH_TOKEN_URL, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) {
    const err = new Error("Raindrop token refresh failed: " + (data.error || res.status));
    err.code = "RAINDROP_AUTH_EXPIRED";
    err.status = res.status;
    throw err;
  }
  connection.accessTokenEnc = await encryptV2(data.access_token);
  if (data.refresh_token) connection.refreshTokenEnc = await encryptV2(data.refresh_token);
  connection.tokenExpiresAt = new Date(Date.now() + (data.expires_in || 1209600) * 1000);
  await connection.save();
  return data.access_token;
}
async function getAccessToken(connection) {
  const expiresAt = connection.tokenExpiresAt ? new Date(connection.tokenExpiresAt).getTime() : 0;
  if (connection.accessTokenEnc && expiresAt > Date.now() + 60000) {
    return await decryptV2(connection.accessTokenEnc);
  }
  if (!connection.refreshTokenEnc) {
    const err = new Error("Raindrop connection has no refresh token");
    err.code = "RAINDROP_AUTH_EXPIRED";
    throw err;
  }
  return refreshAccessToken(connection);
}
let lastRequestAt = 0;
async function throttle() {
  const wait = MIN_REQUEST_INTERVAL_MS - (Date.now() - lastRequestAt);
  if (wait > 0) await sleep(wait);
  lastRequestAt = Date.now();
}
async function raindropFetch(connection, path, options) {
  const token = await getAccessToken(connection);
  let attempt = 0;
  for (;;) {
    await throttle();
    const res = await fetch(RAINDROP_API + path, {
      ...(options || {}),
      headers: { Authorization: "Bearer " + token, Accept: "application/json", ...((options && options.headers) || {}) },
    });
    if (res.status === 429 && attempt < MAX_RETRIES) {
      const retryAfter = Number(res.headers.get("Retry-After") || "60");
      logger.warn("[raindrop] 429, backing off " + retryAfter + "s for " + path);
      await sleep(Math.max(1, retryAfter) * 1000);
      attempt += 1;
      continue;
    }
    if (res.status >= 500 && attempt < MAX_RETRIES) {
      await sleep(2000 * (attempt + 1));
      attempt += 1;
      continue;
    }
    if (!res.ok) {
      const err = new Error("Raindrop API " + res.status + " for " + path);
      err.code = "RAINDROP_API_ERROR";
      err.status = res.status;
      throw err;
    }
    return res.json();
  }
}
// Raindrop splits collections across two endpoints (official docs,
// developer.raindrop.io/v1/collections/methods):
//   GET /collections           -> root collections only (no parent)
//   GET /collections/childrens -> nested collections (parent.$id set)
// The old code called only /collections, so nested collections (e.g. a
// collection under a parent collection) never appeared and could not be
// selected. Fetch both, merge by id, and keep the parent link.
function normalizeCollection(c) {
  let parentId = null;
  if (c.parent && typeof c.parent.$id === "number") {
    parentId = c.parent.$id;
  } else if (typeof c.parent === "number") {
    parentId = c.parent;
  }
  return { id: c._id, title: c.title, count: c.count || 0, parentId };
}

async function listCollections(connection) {
  const [roots, children] = await Promise.all([
    raindropFetch(connection, "/collections"),
    raindropFetch(connection, "/collections/childrens").catch((err) => {
      logger.warn("[raindrop] list child collections failed, using roots only", err);
      return { items: [] };
    }),
  ]);
  const byId = new Map();
  for (const c of [...(roots.items || []), ...(children.items || [])]) {
    if (c && typeof c._id === "number" && !byId.has(c._id)) {
      byId.set(c._id, normalizeCollection(c));
    }
  }
  return [...byId.values()];
}

// Cheap liveness check for the stored OAuth token. Returns true when the
// Raindrop API accepts the token, false when it answers 401/403 (token
// revoked on the Raindrop side) or the refresh fails. Other API errors
// (5xx / rate limits) are rethrown so callers do not mistake an outage
// for a dead token.
async function verifyRaindropToken(connection) {
  try {
    await raindropFetch(connection, "/user");
    return true;
  } catch (err) {
    if (
      err &&
      (err.code === "RAINDROP_AUTH_EXPIRED" || err.status === 401 || err.status === 403)
    ) {
      return false;
    }
    throw err;
  }
}

// Delete the stored REST connection for a user (tokens + selected
// collections). Library documents already imported are left untouched.
async function disconnectRaindrop(userId) {
  const deleted = await RaindropConnection.findOneAndDelete({
    userId: new mongoose.Types.ObjectId(String(userId)),
  });
  if (deleted) {
    await writeAudit(userId, "oauth.disconnect", "raindropConnection", userId, "rest", {});
  }
  return Boolean(deleted);
}
async function listRaindrops(connection, collectionId, page) {
  const params = new URLSearchParams({ sort: "-lastUpdate", perpage: String(PAGE_SIZE), page: String(page) });
  const data = await raindropFetch(connection, "/raindrops/" + collectionId + "?" + params.toString());
  return { items: data.items || [], count: data.count || 0 };
}
async function getHighlights(connection, raindropId) {
  const data = await raindropFetch(connection, "/raindrop/" + raindropId + "/highlights");
  return (data.items || [])
    .map((h) => ({ text: h.text || "", note: h.note || "", color: h.color || "", createdAt: h.created ? new Date(h.created) : undefined }))
    .filter((h) => h.text);
}
const TRACKING_PARAMS = new Set(["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "utm_id", "gclid", "gbraid", "wbraid", "fbclid", "msclkid", "mc_cid", "mc_eid", "igshid", "_ga", "yclid", "vero_id", "vero_conv"]);
function normalizeUrlForDedupe(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    parsed.hash = "";
    parsed.hostname = parsed.hostname.toLowerCase();
    const params = new URLSearchParams(parsed.search);
    for (const key of [...params.keys()]) {
      if (TRACKING_PARAMS.has(key.toLowerCase()) || key.toLowerCase().startsWith("utm_")) params.delete(key);
    }
    const sorted = [...params.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    parsed.search = sorted.length ? "?" + new URLSearchParams(sorted).toString() : "";
    let out = parsed.toString();
    if (out.endsWith("/") && parsed.pathname !== "/") out = out.slice(0, -1);
    return out;
  } catch {
    return rawUrl;
  }
}
function escapeHtml(text) {
  return String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
function countWords(text) {
  return String(text || "").split(/\s+/).filter(Boolean).length;
}
function mapRaindropToDocument(item, collection) {
  const link = item.link || "";
  const excerpt = item.excerpt || "";
  const text = excerpt || item.title || link;
  const words = countWords(text);
  return {
    urlKey: normalizeUrlForDedupe(link),
    normalizedUrl: link,
    kind: "article",
    title: item.title || link,
    siteName: item.domain || undefined,
    contentHtml: excerpt ? "<p>" + escapeHtml(excerpt) + "</p>" : "",
    text,
    contentHash: crypto.createHash("sha256").update(normalizeUrlForDedupe(link) + "|" + excerpt).digest("hex"),
    wordCount: words,
    readingMinutes: Math.max(1, Math.round(words / 200)),
    fetchedAt: item.lastUpdate ? new Date(item.lastUpdate) : new Date(),
    tags: Array.isArray(item.tags) ? item.tags.filter((t) => typeof t === "string") : [],
    source: {
      provider: "raindrop",
      externalId: String(item._id),
      collectionId: collection.id,
      collection: collection.title,
      lastUpdate: item.lastUpdate ? new Date(item.lastUpdate) : new Date(),
      highlights: [],
    },
  };
}
const runningSyncs = new Set();
function isSyncRunning(userId) {
  return runningSyncs.has(String(userId));
}
async function countLibraryDocuments(userId) {
  const { LibraryDocument } = createModels(mongoose);
  return LibraryDocument.countDocuments({ userId: new mongoose.Types.ObjectId(userId) });
}
async function syncRaindropsForUser({ user, collectionIds, firstSyncCap, via }) {
  const userId = String(user._id || user.id);
  if (runningSyncs.has(userId)) {
    const err = new Error("A Raindrop sync is already running for this user");
    err.code = "RAINDROP_SYNC_RUNNING";
    throw err;
  }
  runningSyncs.add(userId);
  const counts = { imported: 0, updated: 0, skipped: 0, errors: 0, capReached: false };
  const startedAt = new Date();
  let connection = await RaindropConnection.findOne({ userId: new mongoose.Types.ObjectId(userId) });
  let firstSyncCapReached = false;
  try {
    if (!connection || !connection.accessTokenEnc) {
      const err = new Error("Raindrop is not connected for this user");
      err.code = "RAINDROP_NOT_CONNECTED";
      throw err;
    }
    const entitlement = getEntitlement(user);
    const cap = entitlement.libraryCap;
    let libraryCount = await countLibraryDocuments(userId);
    const { LibraryDocument } = createModels(mongoose);
    const selectedIds = Array.isArray(collectionIds) && collectionIds.length ? collectionIds : connection.collectionIds;
    let collections = await listCollections(connection);
    if (selectedIds && selectedIds.length) {
      const wanted = new Set(selectedIds.map((id) => Number(id)));
      collections = collections.filter((c) => wanted.has(Number(c.id)));
    } else {
      collections = collections.filter((c) => Number(c.id) !== -2);
    }
    const capLimit = firstSyncCap && Number(firstSyncCap) > 0 ? Number(firstSyncCap) : FIRST_SYNC_CAP;
    const lastSyncAt = connection.lastSyncAt ? new Date(connection.lastSyncAt) : null;
    let highlightsSupported = true;
    let newestSeen = lastSyncAt;
    await writeAudit(userId, "sync.start", "raindropConnection", userId, via, { collections: collections.map((c) => c.id), cap: Number.isFinite(cap) ? cap : -1 });
    for (const collection of collections) {
      if (counts.capReached || firstSyncCapReached) break;
      let page = 0;
      for (;;) {
        const { items } = await listRaindrops(connection, collection.id, page);
        if (!items.length) break;
        let stopCollection = false;
        for (const item of items) {
          if (counts.capReached || firstSyncCapReached) break;
          const updatedAt = item.lastUpdate ? new Date(item.lastUpdate) : null;
          if (updatedAt && (!newestSeen || updatedAt > newestSeen)) newestSeen = updatedAt;
          if (lastSyncAt && updatedAt && updatedAt.getTime() <= lastSyncAt.getTime()) {
            stopCollection = true;
            break;
          }
          if (!item.link || !/^https?:\/\//i.test(item.link)) { counts.skipped += 1; continue; }
          if (!lastSyncAt && counts.imported >= capLimit) { firstSyncCapReached = true; break; }
          try {
            const input = mapRaindropToDocument(item, collection);
            const existing = await LibraryDocument.findOne({ userId: new mongoose.Types.ObjectId(userId), urlKey: input.urlKey }).select("_id").lean();
            if (!existing && libraryCount >= cap) {
              counts.capReached = true;
              await writeAudit(userId, "sync.cap_reached", "libraryDocument", input.urlKey, via, { count: libraryCount, cap });
              break;
            }
            if (highlightsSupported) {
              try {
                input.source.highlights = await getHighlights(connection, item._id);
              } catch (err) {
                if (err.status === 404) { highlightsSupported = false; }
                else { logger.warn("[raindrop] highlights failed for " + item._id + ": " + err.message); }
              }
            }
            const result = await db.saveLibraryDocument(userId, input);
            if (result.created) { counts.imported += 1; libraryCount += 1; }
            else { counts.updated += 1; }
            await writeAudit(userId, result.created ? "sync.import" : "sync.update", "libraryDocument", result.document && result.document.id ? String(result.document.id) : input.urlKey, via, { raindropId: String(item._id), urlKey: input.urlKey });
          } catch (err) {
            counts.errors += 1;
            logger.warn("[raindrop] import failed for " + item.link + ": " + err.message);
            await writeAudit(userId, "sync.error", "raindrop", String(item._id), via, { message: err.message, link: item.link });
          }
        }
        if (stopCollection || counts.capReached || firstSyncCapReached || items.length < PAGE_SIZE) break;
        page += 1;
      }
    }
  // FIX (raindrop-20261119c): lastSyncAt is the time this sync RAN, not the newest
  // Raindrop item's lastUpdate. newestSeen is an item's lastUpdate, which can be
  // weeks old (e.g. 2026-10-27) even when the sync ran today, and a later no-op
  // run could move it backwards. Use the sync start time, or newestSeen only if
  // it is later than that (an item updated while the sync was running).
  const syncedAt =
    newestSeen && newestSeen.getTime() > startedAt.getTime() ? newestSeen : startedAt;
  connection.lastSyncAt = syncedAt;
  connection.lastSyncStatus = counts.capReached ? "cap_reached" : "ok";
  // FIX: a no-op run (nothing imported/updated, cap not reached) must not clobber
  // the counts from the last run that actually changed the library. The Settings
  // panel shows lastSyncCounts, so an all-zero run made "Imported: 0" after a
  // real 22-document import. Keep the previous counts when this run was a no-op.
  const hadActivity = counts.imported > 0 || counts.updated > 0 || counts.capReached;
  if (hadActivity) {
    connection.lastSyncCounts = counts;
  }
    await connection.save();
    await writeAudit(userId, "sync.finish", "raindropConnection", userId, via, { ...counts, firstSyncCapReached });
    return { ...counts, firstSyncCapReached, lastSyncAt: connection.lastSyncAt, capReachedMessage: counts.capReached ? FREE_CAP_MESSAGE : undefined };
  } catch (err) {
    if (connection) {
      connection.lastSyncStatus = err.code === "RAINDROP_AUTH_EXPIRED" ? "auth_failed" : "error";
    // Do not let a failed / no-op run clobber the last successful run counts.
    if (counts.imported > 0 || counts.updated > 0 || counts.capReached) {
      connection.lastSyncCounts = counts;
    }
      await connection.save().catch(() => undefined);
    }
    await writeAudit(userId, "sync.error", "raindropConnection", userId, via, { message: err.message, code: err.code || "" });
    throw err;
  } finally {
    runningSyncs.delete(userId);
  }
}
module.exports = {
  RaindropConnection,
  RaindropAudit,
  writeAudit,
  isSyncConfigured,
  syncClientConfig,
  redirectUri,
  clientBaseUrl,
  buildAuthorizeUrl,
  exchangeCodeForTokens,
  getAccessToken,
  listCollections,
  verifyRaindropToken,
  disconnectRaindrop,
  listRaindrops,
  syncRaindropsForUser,
  isSyncRunning,
  countLibraryDocuments,
  normalizeUrlForDedupe,
  FIRST_SYNC_CAP,
  PAGE_SIZE,
  FREE_CAP_MESSAGE,
  FREE_LIBRARY_DOC_CAP,
};
