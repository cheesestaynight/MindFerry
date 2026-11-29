'use strict';
// MindFerry x Skyloom Library sync service. Build only, 2026-11-28.
// Mirrors api/server/services/raindrop.js: one Library document per finished
// Skyloom clip, video bytes streamed to disk (never MongoDB), incremental
// cursor on the run id, Free cap enforced, audit trail in skyloomAudit.
//
// Skyloom has no service token: the sync logs in per run with the Skyloom web
// password (POST /api/login, session cookie, 7-day TTL), stored encrypted with
// encryptV2 in SkyloomConnection. The login also needs the Skyloom username
// (SKYLOOM_USER on the Skyloom server, default 'admin' — main.ts); it is stored
// beside the password because the design doc's connection model omitted it and
// a login without it cannot succeed.
// Video directory: SKYLOOM_VIDEO_DIR, or <repo>/uploads/skyloom — in the
// container that is /app/uploads/skyloom, which the deploy compose bind-mounts
// from ./uploads, so clips survive a rebuild. The deploy step must confirm the
// live container mounts that path persistently (or set SKYLOOM_VIDEO_DIR to a
// path it does); the sync never assumes a volume exists.
const fs = require('node:fs');
const path = require('node:path');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const mongoose = require('mongoose');
const { encryptV2, decryptV2, getEntitlement } = require('@librechat/api');
const { createModels } = require('@librechat/data-schemas');
const db = require('~/models');
const { FREE_CAP_MESSAGE, countLibraryDocuments } = require('./raindrop');
const { isSyncableVideoItem, mapRunItemToDocument, parseSkyloomHistory } = require('./skyloomMap');
let logger = console;
try {
  const config = require('~/config');
  if (config && config.logger) logger = config.logger;
} catch (_err) {
  logger = console;
}

const FIRST_SYNC_CAP = 200;
const MAX_VIDEO_BYTES = 1024 * 1024 * 1024; // 1 GiB per file, mirroring Skyloom's own cap
const MAX_RETRIES = 3;
const REQUEST_DELAY_MS = 200; // serial downloads, small delay between files
const HISTORY_LIMIT = 100; // Skyloom's /api/history cap
const SKYLOOM_DEFAULT_USER = 'admin'; // Skyloom server default (SKYLOOM_USER ?? 'admin')
// Fix 3: GET /status used to verify the stored credentials against the Skyloom
// server on every poll, so one wrong password burned a login (and, 8 times in
// 15 minutes, the server's rate limit) per Settings open. A verify result is
// cached per user for ~60s; sync-now still verifies fresh, so a real sync
// never trusts a cached result. A module constant, not a configSchema lever:
// the brief pins the value at ~60s and this file already tunes the sync the
// same way (FIRST_SYNC_CAP, MAX_RETRIES, REQUEST_DELAY_MS).
const STATUS_VERIFY_TTL_MS = 60 * 1000;
const statusVerifyCache = new Map();

/**
 * Cached credential check for GET /status. Returns true when the stored
 * credentials are known to be invalid. A cached result (valid or invalid) is
 * reused while fresh; a failed check is never cached, so a transient outage
 * does not pin the status wrong.
 */
async function checkSkyloomAuthCached(userId, connection) {
  const key = String(userId);
  const cached = statusVerifyCache.get(key);
  if (cached && Date.now() - cached.verifiedAt < STATUS_VERIFY_TTL_MS) {
    return cached.authInvalid;
  }
  const authInvalid = !(await verifySkyloomCredentials(connection));
  statusVerifyCache.set(key, { verifiedAt: Date.now(), authInvalid });
  return authInvalid;
}

/** Record a fresh verify outcome (used after a successful connect). */
function setStatusVerifyCache(userId, authInvalid) {
  statusVerifyCache.set(String(userId), {
    verifiedAt: Date.now(),
    authInvalid: Boolean(authInvalid),
  });
}

/** Drop the cached verify outcome for a user (used on disconnect). */
function clearStatusVerifyCache(userId) {
  statusVerifyCache.delete(String(userId));
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function getSkyloomVideoDir() {
  if (process.env.SKYLOOM_VIDEO_DIR) {
    return process.env.SKYLOOM_VIDEO_DIR;
  }
  // api/server/services -> repo root, then uploads/skyloom. In the container
  // the app root is /app, so this is /app/uploads/skyloom.
  return path.resolve(__dirname, '..', '..', '..', 'uploads', 'skyloom');
}

/**
 * Absolute path of a stored clip, or null when the stored path does not belong
 * to this user or escapes the video directory. The stored mediaPath is
 * `<userId>/<runId>/videos/NNN.mp4`; the first segment must be the caller.
 */
function resolveSkyloomMediaPath(userId, mediaPath) {
  if (typeof mediaPath !== 'string' || !mediaPath) {
    return null;
  }
  const base = getSkyloomVideoDir();
  const resolved = path.resolve(base, mediaPath);
  if (!resolved.startsWith(base + path.sep)) {
    return null;
  }
  const first = mediaPath.split('/')[0];
  if (first !== String(userId)) {
    return null;
  }
  return resolved;
}

/** Playback URL of a clip document; the media route streams the file from disk. */
function mediaUrlFor(documentId) {
  return '/api/library/documents/' + String(documentId) + '/media';
}

const connectionSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, required: true, unique: true, index: true },
    skyloomUrl: { type: String, required: true },
    skyloomUser: { type: String, default: SKYLOOM_DEFAULT_USER },
    passwordEnc: { type: String, default: '' },
    lastSyncAt: { type: Date },
    lastSyncStatus: { type: String, default: 'never' },
    lastSyncCounts: { type: mongoose.Schema.Types.Mixed, default: {} },
    lastSyncRunId: { type: String, default: '' },
  },
  { timestamps: true, collection: 'skyloomConnections' },
);
const SkyloomConnection =
  mongoose.models.SkyloomConnection || mongoose.model('SkyloomConnection', connectionSchema);
const auditSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
    action: { type: String, required: true, index: true },
    targetType: { type: String, default: '' },
    targetId: { type: String, default: '' },
    via: { type: String, default: '' },
    detail: { type: mongoose.Schema.Types.Mixed, default: {} },
  },
  { timestamps: true, collection: 'skyloomAudit' },
);
const SkyloomAudit = mongoose.models.SkyloomAudit || mongoose.model('SkyloomAudit', auditSchema);
async function writeAudit(userId, action, targetType, targetId, via, detail) {
  try {
    await SkyloomAudit.create({ userId, action, targetType, targetId, via, detail: detail || {} });
  } catch (err) {
    logger.warn('[skyloom] audit write failed: ' + err.message);
  }
}

/**
 * Normalize a Skyloom server URL. Plain http is allowed only for localhost:
 * the password must never cross the network in the clear to a remote host.
 */
function normalizeSkyloomUrl(raw) {
  if (typeof raw !== 'string' || !raw.trim()) {
    const err = new Error('A Skyloom server URL is required');
    err.code = 'SKYLOOM_INVALID_URL';
    throw err;
  }
  let parsed;
  try {
    parsed = new URL(raw.trim());
  } catch {
    const err = new Error('Skyloom server URL is not a valid URL');
    err.code = 'SKYLOOM_INVALID_URL';
    throw err;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    const err = new Error('Skyloom server URL must be http(s)');
    err.code = 'SKYLOOM_INVALID_URL';
    throw err;
  }
  if (
    parsed.protocol === 'http:' &&
    parsed.hostname !== 'localhost' &&
    parsed.hostname !== '127.0.0.1' &&
    parsed.hostname !== '[::1]'
  ) {
    const err = new Error('Skyloom server URL must be https unless it is localhost');
    err.code = 'SKYLOOM_INVALID_URL';
    throw err;
  }
  parsed.hash = '';
  parsed.search = '';
  let out = parsed.toString();
  if (out.endsWith('/')) out = out.slice(0, -1);
  return out;
}

function skyloomError(message, code, status) {
  const err = new Error(message);
  err.code = code;
  if (status) err.status = status;
  return err;
}

async function fetchWithRetries(url, options, what) {
  let attempt = 0;
  for (;;) {
    const res = await fetch(url, options);
    if (res.status === 429 && attempt < MAX_RETRIES) {
      const retryAfter = Math.min(Number(res.headers.get('Retry-After') || '60'), 60);
      logger.warn('[skyloom] 429, backing off ' + retryAfter + 's for ' + what);
      await sleep(Math.max(1, retryAfter) * 1000);
      attempt += 1;
      continue;
    }
    if (res.status >= 500 && attempt < MAX_RETRIES) {
      await sleep(2000 * (attempt + 1));
      attempt += 1;
      continue;
    }
    return res;
  }
}

/** Log in to the Skyloom web server; returns the session cookie value. */
async function loginSkyloom(connection) {
  const skyloomUrl = normalizeSkyloomUrl(connection.skyloomUrl);
  const password = await decryptV2(connection.passwordEnc);
  const user = connection.skyloomUser || SKYLOOM_DEFAULT_USER;
  let res;
  try {
    res = await fetchWithRetries(
      skyloomUrl + '/api/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-requested-with': 'skyloom' },
        body: JSON.stringify({ user, password }),
      },
      'login',
    );
  } catch (err) {
    throw skyloomError('Could not reach the Skyloom server: ' + err.message, 'SKYLOOM_UNREACHABLE');
  }
  if (res.status === 401) {
    throw skyloomError('Skyloom login failed', 'SKYLOOM_AUTH_FAILED', 401);
  }
  if (res.status === 429) {
    // Skyloom refuses further logins for 15 minutes after 8 failures; waiting it out here would stall the sync.
    throw skyloomError(
      'Skyloom login is rate-limited, try again later',
      'SKYLOOM_RATE_LIMITED',
      429,
    );
  }
  if (!res.ok) {
    throw skyloomError('Skyloom login failed: ' + res.status, 'SKYLOOM_API_ERROR', res.status);
  }
  const setCookies =
    typeof res.headers.getSetCookie === 'function'
      ? res.headers.getSetCookie()
      : [res.headers.get('set-cookie')].filter(Boolean);
  const session = (setCookies || []).find((c) => String(c).startsWith('sky_session='));
  if (!session) {
    throw skyloomError('Skyloom login returned no session', 'SKYLOOM_API_ERROR', res.status);
  }
  return String(session).split(';')[0].split('=')[1];
}

function skyloomHeaders(cookie) {
  return { Cookie: 'sky_session=' + cookie, 'x-requested-with': 'skyloom' };
}

async function listSkyloomRuns(connection, cookie) {
  const skyloomUrl = normalizeSkyloomUrl(connection.skyloomUrl);
  let res;
  try {
    res = await fetchWithRetries(
      skyloomUrl + '/api/history',
      { headers: skyloomHeaders(cookie) },
      'history',
    );
  } catch (err) {
    throw skyloomError('Could not reach the Skyloom server: ' + err.message, 'SKYLOOM_UNREACHABLE');
  }
  if (res.status === 401) {
    throw skyloomError('Skyloom session expired', 'SKYLOOM_AUTH_FAILED', 401);
  }
  if (!res.ok) {
    throw skyloomError('Skyloom history failed: ' + res.status, 'SKYLOOM_API_ERROR', res.status);
  }
  const data = await res.json().catch(() => null);
  return parseSkyloomHistory(data);
}

/**
 * Stream one clip from Skyloom /media/ to its final path on disk. Never buffers
 * the file in memory; aborts and removes the partial file past the 1 GiB cap.
 * Returns the bytes written.
 */
async function downloadSkyloomVideo({ skyloomUrl, cookie, runId, file, destPath }) {
  const url = normalizeSkyloomUrl(skyloomUrl) + '/media/' + runId + '/' + file;
  let res;
  try {
    res = await fetchWithRetries(url, { headers: skyloomHeaders(cookie) }, 'media ' + file);
  } catch (err) {
    throw skyloomError('Could not reach the Skyloom server: ' + err.message, 'SKYLOOM_UNREACHABLE');
  }
  if (res.status === 401) {
    throw skyloomError('Skyloom session expired', 'SKYLOOM_AUTH_FAILED', 401);
  }
  if (res.status === 404) {
    const err = skyloomError('Skyloom clip not found: ' + file, 'SKYLOOM_MEDIA_MISSING', 404);
    err.downloadError = 'clip not found on the Skyloom server';
    throw err;
  }
  if (!res.ok) {
    throw skyloomError('Skyloom media failed: ' + res.status, 'SKYLOOM_API_ERROR', res.status);
  }
  const contentType = String(res.headers.get('content-type') || '');
  if (!contentType.startsWith('video/')) {
    throw skyloomError(
      'Skyloom returned a non-video response for ' + file,
      'SKYLOOM_API_ERROR',
      res.status,
    );
  }
  const contentLength = Number(res.headers.get('content-length') || '0');
  if (contentLength > MAX_VIDEO_BYTES) {
    throw skyloomError('Skyloom clip exceeds the 1 GiB cap: ' + file, 'SKYLOOM_MEDIA_TOO_LARGE');
  }
  await fs.promises.mkdir(path.dirname(destPath), { recursive: true });
  let bytes = 0;
  const counter = new Transform({
    transform(chunk, _encoding, callback) {
      bytes += chunk.length;
      if (bytes > MAX_VIDEO_BYTES) {
        callback(new Error('Skyloom clip exceeds the 1 GiB cap: ' + file));
      } else {
        callback(null, chunk);
      }
    },
  });
  try {
    await pipeline(Readable.fromWeb(res.body), counter, fs.createWriteStream(destPath));
  } catch (err) {
    await fs.promises.unlink(destPath).catch(() => undefined);
    if (err.message && err.message.includes('1 GiB cap')) {
      throw skyloomError(err.message, 'SKYLOOM_MEDIA_TOO_LARGE');
    }
    throw err;
  }
  return bytes;
}

// Cheap liveness check for the stored credentials: a bad password must not keep
// reporting "Connected". Only a 401 counts as dead auth; transient errors are
// rethrown so callers do not mistake an outage for dead credentials.
async function verifySkyloomCredentials(connection) {
  try {
    const cookie = await loginSkyloom(connection);
    await listSkyloomRuns(connection, cookie);
    return true;
  } catch (err) {
    if (err && err.code === 'SKYLOOM_AUTH_FAILED') {
      return false;
    }
    throw err;
  }
}

async function connectSkyloom(userId, { skyloomUrl, skyloomUser, password }) {
  const url = normalizeSkyloomUrl(skyloomUrl);
  if (typeof password !== 'string' || !password) {
    const err = new Error('A Skyloom password is required');
    err.code = 'SKYLOOM_INVALID_PASSWORD';
    throw err;
  }
  const user =
    typeof skyloomUser === 'string' && skyloomUser.trim()
      ? skyloomUser.trim()
      : SKYLOOM_DEFAULT_USER;
  const owner = new mongoose.Types.ObjectId(String(userId));
  const previous = await SkyloomConnection.findOne({ userId: owner }).lean();
  const passwordEnc = await encryptV2(password);
  // Fix 1 (verify-before-save): the old code saved the connection and returned
  // "Connected" before ever logging in, so a wrong password looked connected
  // until the next /status poll. Log in with the submitted credentials first;
  // a 401 returns SKYLOOM_AUTH_FAILED and nothing is written. A transient
  // failure (unreachable / rate-limited / API error) also throws, so no
  // connection is stored on an unverified claim either.
  const authOk = await verifySkyloomCredentials({
    skyloomUrl: url,
    skyloomUser: user,
    passwordEnc,
  });
  if (!authOk) {
    throw skyloomError('Skyloom credentials are not valid', 'SKYLOOM_AUTH_FAILED', 401);
  }
  // A new server URL means a different history: reset the cursor so its runs sync fresh.
  const urlChanged = !previous || previous.skyloomUrl !== url;
  const connection = await SkyloomConnection.findOneAndUpdate(
    { userId: owner },
    {
      $set: {
        skyloomUrl: url,
        skyloomUser: user,
        passwordEnc,
        lastSyncStatus: 'connected',
        ...(urlChanged ? { lastSyncAt: null, lastSyncRunId: '' } : {}),
      },
      $setOnInsert: { userId: owner },
    },
    { upsert: true, new: true },
  );
  await writeAudit(String(userId), 'connect', 'skyloomConnection', String(userId), 'settings', {
    skyloomUrl: url,
  });
  // The credentials were just verified live: the next /status poll can trust
  // that result until the cache expires instead of logging in again.
  setStatusVerifyCache(String(userId), false);
  return {
    connected: true,
    skyloomUrl: connection.skyloomUrl,
    skyloomUser: connection.skyloomUser,
  };
}

// Delete the stored Skyloom connection (URL + credentials). Library documents
// already imported are left untouched.
async function disconnectSkyloom(userId) {
  const deleted = await SkyloomConnection.findOneAndDelete({
    userId: new mongoose.Types.ObjectId(String(userId)),
  });
  // The stored credentials are gone: a cached "valid" verdict must not survive.
  clearStatusVerifyCache(userId);
  if (deleted) {
    await writeAudit(userId, 'disconnect', 'skyloomConnection', userId, 'settings', {});
  }
  return Boolean(deleted);
}

const runningSyncs = new Set();
function isSyncRunning(userId) {
  return runningSyncs.has(String(userId));
}

async function syncSkyloomForUser({ user, firstSyncCap, via }) {
  const userId = String(user._id || user.id);
  if (runningSyncs.has(userId)) {
    const err = new Error('A Skyloom sync is already running for this user');
    err.code = 'SKYLOOM_SYNC_RUNNING';
    throw err;
  }
  runningSyncs.add(userId);
  const counts = { imported: 0, updated: 0, skipped: 0, errors: 0, capReached: false };
  const startedAt = new Date();
  let connection = await SkyloomConnection.findOne({ userId: new mongoose.Types.ObjectId(userId) });
  let firstSyncCapReached = false;
  try {
    if (!connection || !connection.passwordEnc) {
      const err = new Error('Skyloom is not connected for this user');
      err.code = 'SKYLOOM_NOT_CONNECTED';
      throw err;
    }
    const entitlement = getEntitlement(user);
    const cap = entitlement.libraryCap;
    let libraryCount = await countLibraryDocuments(userId);
    const { LibraryDocument } = createModels(mongoose);
    const capLimit =
      firstSyncCap && Number(firstSyncCap) > 0 ? Number(firstSyncCap) : FIRST_SYNC_CAP;
    const lastSyncAt = connection.lastSyncAt ? new Date(connection.lastSyncAt) : null;
    const lastSyncRunId = connection.lastSyncRunId || '';
    await writeAudit(userId, 'sync.start', 'skyloomConnection', userId, via, {
      cap: Number.isFinite(cap) ? cap : -1,
    });
    const cookie = await loginSkyloom(connection);
    const runs = await listSkyloomRuns(connection, cookie);
    if (runs.length >= HISTORY_LIMIT && lastSyncRunId) {
      const oldest = runs[runs.length - 1];
      if (oldest && oldest.id > lastSyncRunId) {
        // The history window holds 100 runs; more than that landed since the last sync.
        logger.warn(
          '[skyloom] history window exhausted: oldest returned run ' +
            oldest.id +
            ' is newer than the cursor ' +
            lastSyncRunId +
            '; some runs may be missed',
        );
      }
    }
    // Newest first from the server; process oldest first so the cursor advances contiguously.
    const pending = runs
      .filter((run) => !lastSyncRunId || run.id > lastSyncRunId)
      .sort((a, b) => {
        if (a.id < b.id) {
          return -1;
        }
        if (a.id > b.id) {
          return 1;
        }
        return 0;
      });
    let newestCreatedAt = null;
    let advancedRunId = lastSyncRunId;
    let cursorBlocked = false;
    for (const run of pending) {
      if (counts.capReached || firstSyncCapReached) break;
      const runCreatedAt = run.createdAt ? new Date(run.createdAt) : null;
      if (runCreatedAt && (!newestCreatedAt || runCreatedAt > newestCreatedAt)) {
        newestCreatedAt = runCreatedAt;
      }
      let runComplete = true;
      for (const item of run.items) {
        if (counts.capReached || firstSyncCapReached) {
          runComplete = false;
          break;
        }
        if (!isSyncableVideoItem(item)) {
          counts.skipped += 1;
          continue;
        }
        if (!lastSyncAt && counts.imported >= capLimit) {
          firstSyncCapReached = true;
          runComplete = false;
          break;
        }
        try {
          const input = mapRunItemToDocument(run, item, userId);
          const existing = await LibraryDocument.findOne({
            userId: new mongoose.Types.ObjectId(userId),
            urlKey: input.urlKey,
          })
            .select('_id')
            .lean();
          if (!existing && libraryCount >= cap) {
            counts.capReached = true;
            await writeAudit(userId, 'sync.cap_reached', 'libraryDocument', input.urlKey, via, {
              count: libraryCount,
              cap,
            });
            runComplete = false;
            break;
          }
          const destPath = resolveSkyloomMediaPath(userId, input.source.mediaPath);
          if (!destPath) {
            throw new Error('Could not resolve a storage path for ' + input.source.mediaPath);
          }
          try {
            await downloadSkyloomVideo({
              skyloomUrl: connection.skyloomUrl,
              cookie,
              runId: run.id,
              file: item.file,
              destPath,
            });
          } catch (err) {
            // A clip whose video cannot be fetched is not a document pointing at a missing file.
            runComplete = false;
            throw err;
          }
          const result = await db.saveLibraryDocument(userId, input);
          if (result.created) {
            counts.imported += 1;
            libraryCount += 1;
          } else {
            counts.updated += 1;
          }
          await writeAudit(
            userId,
            result.created ? 'sync.import' : 'sync.update',
            'libraryDocument',
            result.document && result.document.id ? String(result.document.id) : input.urlKey,
            via,
            { skyloomRun: run.id, urlKey: input.urlKey },
          );
          if (REQUEST_DELAY_MS > 0) await sleep(REQUEST_DELAY_MS);
        } catch (err) {
          counts.errors += 1;
          runComplete = false;
          logger.warn(
            '[skyloom] import failed for ' + run.id + '/' + (item.file || '?') + ': ' + err.message,
          );
          await writeAudit(userId, 'sync.error', 'skyloom', run.id + '/' + (item.file || ''), via, {
            message: err.message,
            downloadError: err.downloadError || undefined,
          });
        }
      }
      // Advance the cursor only past runs whose every ok item imported or was
      // explicitly skipped; a run with a failed download stays behind the
      // cursor so the next run retries it.
      if (runComplete && !cursorBlocked) {
        advancedRunId = run.id;
      } else if (!runComplete) {
        cursorBlocked = true;
      }
    }
    // lastSyncAt is the time this sync RAN, not the newest run's createdAt
    // (same fix as Raindrop 2026-11-19: an item timestamp can move backwards).
    const syncedAt =
      newestCreatedAt && newestCreatedAt.getTime() > startedAt.getTime()
        ? newestCreatedAt
        : startedAt;
    connection.lastSyncAt = syncedAt;
    if (advancedRunId && (!lastSyncRunId || advancedRunId > lastSyncRunId)) {
      connection.lastSyncRunId = advancedRunId;
    }
    connection.lastSyncStatus = counts.capReached ? 'cap_reached' : 'ok';
    // A no-op run must not clobber the counts from the last run that changed the library.
    const hadActivity = counts.imported > 0 || counts.updated > 0 || counts.capReached;
    if (hadActivity) {
      connection.lastSyncCounts = counts;
    }
    await connection.save();
    await writeAudit(userId, 'sync.finish', 'skyloomConnection', userId, via, {
      ...counts,
      firstSyncCapReached,
    });
    return {
      ...counts,
      firstSyncCapReached,
      lastSyncAt: connection.lastSyncAt,
      capReachedMessage: counts.capReached ? FREE_CAP_MESSAGE : undefined,
    };
  } catch (err) {
    if (connection) {
      connection.lastSyncStatus = err.code === 'SKYLOOM_AUTH_FAILED' ? 'auth_failed' : 'error';
      if (counts.imported > 0 || counts.updated > 0 || counts.capReached) {
        connection.lastSyncCounts = counts;
      }
      await connection.save().catch(() => undefined);
    }
    await writeAudit(userId, 'sync.error', 'skyloomConnection', userId, via, {
      message: err.message,
      code: err.code || '',
    });
    throw err;
  } finally {
    runningSyncs.delete(userId);
  }
}

module.exports = {
  SkyloomConnection,
  SkyloomAudit,
  writeAudit,
  getSkyloomVideoDir,
  resolveSkyloomMediaPath,
  mediaUrlFor,
  normalizeSkyloomUrl,
  loginSkyloom,
  listSkyloomRuns,
  downloadSkyloomVideo,
  verifySkyloomCredentials,
  checkSkyloomAuthCached,
  setStatusVerifyCache,
  clearStatusVerifyCache,
  connectSkyloom,
  disconnectSkyloom,
  syncSkyloomForUser,
  isSyncRunning,
  countLibraryDocuments,
  FIRST_SYNC_CAP,
  MAX_VIDEO_BYTES,
  STATUS_VERIFY_TTL_MS,
  FREE_CAP_MESSAGE,
  SKYLOOM_DEFAULT_USER,
};
