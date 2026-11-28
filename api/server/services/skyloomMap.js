'use strict';
// MindFerry x Skyloom Library sync: pure mapping from a Skyloom history entry
// to a Library document input. No I/O, no database, no credentials — so this
// module is testable without the app installed.
//
// What the Skyloom web API actually exposes (verified against
// skyloom-app/electron/history.ts and src/shared/api.ts):
//   GET /api/history -> [{ id, createdAt, count, okCount, spentMicro,
//     cancelled, items: [{ idea, ok, provider?, costMicro?, file?, error? }] }]
// There is NO prompt, durationSec, aspect, resolution, budgetUsd or strategy
// in that response — batch.json holds them, but the web server has no endpoint
// that returns batch.json. The document text below is therefore the idea plus
// metadata lines only, and readingMinutes is 1 (no clip duration is exposed).
// A future Skyloom endpoint that returns the request would enrich this text.
const crypto = require('node:crypto');

/** Run ids are ISO timestamps with ':' and '.' replaced by '-', e.g. 2026-10-17T06-28-31-123Z. Same pattern as Skyloom's RUN_ID. */
const SKYLOOM_RUN_ID = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z$/;
/** Only finished video clips sync: image-mode batches write images/NNN.jpg, which are out of scope for v1. */
const SYNCABLE_VIDEO_FILE = /^videos\/\d{3}\.(mp4|webm|mov)$/i;

function isSkyloomRunId(value) {
  return typeof value === 'string' && SKYLOOM_RUN_ID.test(value);
}

/** A clip syncs only when its render succeeded and its file is a video under videos/. */
function isSyncableVideoItem(item) {
  return (
    !!item &&
    item.ok === true &&
    typeof item.file === 'string' &&
    SYNCABLE_VIDEO_FILE.test(item.file)
  );
}

/** Stable pseudo-URL that identifies one clip: the dedupe identity and the normalizedUrl. */
function skyloomPseudoUrl(runId, file) {
  return 'skyloom://' + runId + '/' + file;
}

/** Relative path of the clip under the video directory, scoped to the owner. */
function videoMediaPath(userId, runId, file) {
  return String(userId) + '/' + runId + '/' + file;
}

function escapeHtml(text) {
  return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function countWords(text) {
  return String(text || '')
    .split(/\s+/)
    .filter(Boolean).length;
}

function formatCostMicro(costMicro) {
  if (typeof costMicro !== 'number' || !Number.isFinite(costMicro)) {
    return undefined;
  }
  const dollars = costMicro / 1_000_000;
  return '$' + dollars.toFixed(dollars >= 0.01 ? 2 : 4);
}

function formatUsd(micro) {
  const text = formatCostMicro(micro);
  return text === undefined ? undefined : text;
}

/**
 * The indexed text of a clip document: the idea first (what Ask matches on),
 * then one metadata line per known fact. A typical idea plus these lines clears
 * the 20-word Ask minimum; a one-word idea on its own may not, and that is
 * honest — Ask should not cite a clip it knows nothing about.
 */
function buildSkyloomText(run, item) {
  const lines = [];
  const idea = typeof item.idea === 'string' ? item.idea.trim() : '';
  if (idea) {
    lines.push('Idea: ' + idea);
  }
  if (item.provider) {
    lines.push('Provider: ' + item.provider);
  }
  const cost = formatCostMicro(item.costMicro);
  if (cost) {
    lines.push('Cost: ' + cost);
  }
  lines.push('Skyloom run: ' + run.id);
  if (run.createdAt) {
    lines.push('Created: ' + run.createdAt);
  }
  if (typeof run.count === 'number') {
    const spent = formatUsd(run.spentMicro);
    lines.push(
      'Batch: ' +
        run.count +
        ' clip' +
        (run.count === 1 ? '' : 's') +
        (typeof run.okCount === 'number' ? ', ' + run.okCount + ' ok' : '') +
        (spent ? ', spent ' + spent : ''),
    );
  }
  if (item.file) {
    lines.push('Clip: ' + item.file);
  }
  return lines.join('\n');
}

/**
 * One Skyloom history item -> one LibraryDocumentInput, mirroring
 * mapRaindropToDocument. `userId` scopes the on-disk path; the document itself
 * is upserted by urlKey (the pseudo-URL), exactly like Raindrop upserts by its
 * normalized URL — the schema comment that urlKey is a sha256 is stale, the
 * code passes the normalized URL itself.
 */
function mapRunItemToDocument(run, item, userId) {
  const file = item.file;
  const pseudoUrl = skyloomPseudoUrl(run.id, file);
  const text = buildSkyloomText(run, item);
  const words = countWords(text);
  const idea = typeof item.idea === 'string' ? item.idea.trim() : '';
  const title = idea || 'Skyloom clip ' + run.id + ' ' + file;
  return {
    urlKey: pseudoUrl,
    normalizedUrl: pseudoUrl,
    kind: 'video',
    title,
    siteName: 'Skyloom',
    contentHtml: text
      .split('\n')
      .map((line) => '<p>' + escapeHtml(line) + '</p>')
      .join(''),
    text,
    contentHash: crypto
      .createHash('sha256')
      .update(pseudoUrl + '|' + idea + '|' + (item.provider || '') + '|' + (item.costMicro ?? ''))
      .digest('hex'),
    wordCount: words,
    // No clip duration is exposed by /api/history, so every clip reads as a minute.
    readingMinutes: 1,
    fetchedAt: run.createdAt ? new Date(run.createdAt) : new Date(),
    tags: ['skyloom'],
    source: {
      provider: 'skyloom',
      externalId: run.id + '/' + file,
      collection: run.id,
      lastUpdate: run.createdAt ? new Date(run.createdAt) : new Date(),
      mediaPath: videoMediaPath(userId, run.id, file),
    },
  };
}

/**
 * Defensive parse of a GET /api/history response: Skyloom already validates
 * batch.json, but a hand-edited manifest must not crash the sync. Keeps only
 * runs with a valid run id and an items array, newest first as returned.
 */
function parseSkyloomHistory(data) {
  if (!Array.isArray(data)) {
    return [];
  }
  const runs = [];
  for (const entry of data) {
    if (!entry || !isSkyloomRunId(entry.id) || !Array.isArray(entry.items)) {
      continue;
    }
    runs.push({
      id: entry.id,
      createdAt: typeof entry.createdAt === 'string' ? entry.createdAt : '',
      count: typeof entry.count === 'number' ? entry.count : entry.items.length,
      okCount: typeof entry.okCount === 'number' ? entry.okCount : undefined,
      spentMicro: typeof entry.spentMicro === 'number' ? entry.spentMicro : undefined,
      cancelled: entry.cancelled === true,
      items: entry.items.filter((item) => item && typeof item === 'object'),
    });
  }
  return runs;
}

module.exports = {
  SKYLOOM_RUN_ID,
  isSkyloomRunId,
  isSyncableVideoItem,
  skyloomPseudoUrl,
  videoMediaPath,
  buildSkyloomText,
  mapRunItemToDocument,
  parseSkyloomHistory,
  formatCostMicro,
  countWords,
};
