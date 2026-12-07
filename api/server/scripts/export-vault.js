'use strict';
// MindFerry Library to Obsidian-style vault export (step 1 of the
// Obsidian-model plan, 2026-11-28).
//
// Reads Vincent's Library documents from MongoDB and writes one Markdown
// file per document into the kepano vault layout under the output dir:
//   Sources/Raindrop/<collection>/  Raindrop imports, collection preserved
//   Sources/Skyloom/<runId>/        Skyloom clips, one folder per run
//   Sources/Web/                    provider-less web saves (saveFromUrl)
//
// Owner filter: ONLY documents with userId ObjectId("6ab749ca509ec21a7a2594e9")
// (Vincent, the owner account) are exported. The 37 orphan documents that
// belong to test users are excluded by this filter and never land in the vault.
//
// Trust derivation: the Library schema has no trust field. Every Library
// document was imported from an outside source (Raindrop, Skyloom, or the
// web), so the export marks all of them `trust: external`, following the L3
// classification rule. A note only becomes `human_confirmed` when Vincent
// writes or confirms it himself, in the vault. See docs/vault/rules.md.
//
// Usage (inside the backend container):
//   docker exec mindferry-backend node /app/api/server/scripts/export-vault.js [--out <dir>]
//   docker exec mindferry-backend node /app/api/server/scripts/export-vault.js --check
//   docker exec mindferry-backend node /app/api/server/scripts/export-vault.js --dry-run [--out <dir>]
//
// --check connects, counts the owner's documents by provider and kind, and
// exits without writing anything. --dry-run connects, counts, and prints the
// file list that would be written (path + urlKey only, no document text),
// without writing anything. Default output dir is <repo>/uploads/vault-export
// (/app/uploads/vault-export inside the container).
//
// A real export claims and finishes a SyncRun (source 'vault') through
// api/server/scripts/sync-run.js, the same bookkeeping the raindrop and
// skyloom cron scripts use — that record is what the admin Health page
// (GET /api/admin/health) and Sync page read for vault-export's last run
// and status. --check and --dry-run never claim a run: they are read-only
// probes, not exports. When the export aborts after claiming, the run is
// completed as failed with the fixed code 'sync-failed' (never raw error
// text) so it never stays 'running' and the Health page reports 'error'.
//
// Exit codes: 2 when MONGO_URI is not set, 1 on a fatal error, 0 on success.
// Standalone cron use (docker exec): register the "~" alias like
// api/server/index.js does.
const path = require('path');
require('module-alias')({ base: path.resolve(__dirname, '../..') });
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
// Pure helper (no database, no Mongoose): safe to require at the top, so
// failExportRun below can use it. The Mongoose/data-schemas requires stay
// lazy inside main().
const { writeSyncAuditBestEffort } = require('./sync-run');

const OWNER_USER_ID = '6ab749ca509ec21a7a2594e9';
const DEFAULT_OUT_DIR = path.resolve(__dirname, '../../../uploads/vault-export');
const MAX_SLUG_LENGTH = 80;

// Fixed code recorded when a claimed export run aborts before finishing
// (database read failure, disk write failure, ...). Never raw error text:
// the code is what the Health page surfaces in its recent-errors list.
const SYNC_FAILED = 'sync-failed';

function sha256Hex(text) {
  return crypto.createHash('sha256').update(String(text)).digest('hex');
}

// Lowercase slug: non-alphanumeric runs become one "-", ends trimmed, capped
// at MAX_SLUG_LENGTH characters with any trailing "-" from the cut removed.
// Returns "" when nothing slug-worthy remains, so callers can fall back.
function slugify(text) {
  const slug = String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, MAX_SLUG_LENGTH)
    .replace(/-+$/, '');
  return slug;
}

// Filename slug from a document title. Falls back to the first 12 hex chars
// of sha256(urlKey) when the title is empty or has no slug-worthy characters,
// so an untitled document still gets a stable, unique-ish filename.
function slugifyTitle(title, urlKey) {
  return slugify(title) || sha256Hex(urlKey || '').slice(0, 12);
}

// Collection slug for folder names and collection/<slug> tags. Falls back
// to "unsorted" when the collection has no name.
function slugifyCollection(name) {
  return slugify(name) || 'unsorted';
}

// One path segment that cannot escape its parent: separators and odd
// characters become "-", so a run id or collection name can never inject
// a ".." or a nested path into the vault layout.
function safePathSegment(segment) {
  return String(segment || '')
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^\.+$/, '-');
}

// Vault directory (posix-style, relative to the vault root) for a document.
// Every Library document is a source, so every export lands under Sources/.
// Notes, Maps, Inbox, and Projects hold human- or agent-written notes, which
// the export never creates.
function layoutDirForDoc(doc) {
  const source = doc.source || {};
  if (source.provider === 'raindrop') {
    return ['Sources', 'Raindrop', slugifyCollection(source.collection)].join('/');
  }
  if (source.provider === 'skyloom') {
    const runId = source.collection ? safePathSegment(source.collection) : 'unknown-run';
    return ['Sources', 'Skyloom', runId].join('/');
  }
  return 'Sources/Web';
}

// Trust for an exported Library document. The Library schema has no trust
// field, and every Library document is imported from an outside source, so
// the answer is always "external" (L3 classification rule). Human-confirmed
// trust is only ever assigned in the vault itself, by Vincent.
function deriveTrust() {
  return 'external';
}

function formatDate(value) {
  if (!value) return '';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toISOString().slice(0, 10);
}

// A YAML plain scalar when the value is simple enough to read bare, otherwise
// a JSON double-quoted string (valid YAML). Numbers stay unquoted.
function yamlScalar(value) {
  if (typeof value === 'number') return String(value);
  const text = String(value);
  // A bare number-like, boolean-like, or null-like string would be read
  // back as that type, not as a string (an external id of "12345" must stay
  // a string), so those are quoted too.
  if (/^-?\d+(\.\d+)?$/.test(text) || /^(true|false|null|yes|no|on|off)$/i.test(text)) {
    return JSON.stringify(text);
  }
  if (/^[A-Za-z0-9][A-Za-z0-9 _\-./]*$/.test(text)) return text;
  return JSON.stringify(text);
}

function yamlStringArray(values) {
  if (!values || !values.length) return '[]';
  return '[' + values.map((value) => JSON.stringify(String(value))).join(', ') + ']';
}

// Frontmatter for one exported document. Fields, in order: title, kind,
// source_provider (omitted when the document has no provider, e.g. a
// provider-less web save), source_url, source_external_id, collection,
// collection_id, tags, trust, date, word_count, reading_minutes, plus
// media_path and media_url for video documents. Raindrop documents also get
// a "collection/<collection-slug>" tag so the collection survives as a tag
// even if the file moves out of its collection folder.
function buildFrontmatter(doc) {
  const source = doc.source || {};
  const provider = source.provider || '';
  const tags = Array.isArray(doc.tags) ? [...doc.tags] : [];
  if (provider === 'raindrop' && source.collection) {
    const collectionTag = 'collection/' + slugifyCollection(source.collection);
    if (!tags.includes(collectionTag)) tags.push(collectionTag);
  }
  const lines = ['---'];
  lines.push('title: ' + yamlScalar(doc.title || ''));
  lines.push('kind: ' + yamlScalar(doc.kind || 'article'));
  if (provider) lines.push('source_provider: ' + yamlScalar(provider));
  if (doc.normalizedUrl) lines.push('source_url: ' + yamlScalar(doc.normalizedUrl));
  if (source.externalId) lines.push('source_external_id: ' + yamlScalar(source.externalId));
  if (source.collection) lines.push('collection: ' + yamlScalar(source.collection));
  if (typeof source.collectionId === 'number')
    lines.push('collection_id: ' + String(source.collectionId));
  lines.push('tags: ' + yamlStringArray(tags));
  lines.push('trust: ' + deriveTrust(doc));
  const date = formatDate(doc.fetchedAt) || formatDate(doc.createdAt);
  if (date) lines.push('date: ' + date);
  lines.push('word_count: ' + String(doc.wordCount || 0));
  lines.push('reading_minutes: ' + String(doc.readingMinutes || 0));
  if (doc.kind === 'video') {
    // media_path comes from the stored document; when a video document has
    // none stored it is omitted rather than invented. media_url is always
    // derivable from the document id.
    if (source.mediaPath) lines.push('media_path: ' + yamlScalar(source.mediaPath));
    if (doc._id)
      lines.push(
        'media_url: ' + yamlScalar('/api/library/documents/' + String(doc._id) + '/media'),
      );
  }
  lines.push('---');
  return lines.join('\n') + '\n';
}

// Full Markdown file for one document: frontmatter, then the document text
// verbatim ([[links]] preserved exactly as written, never rewritten), then
// the personal note, summary, and highlights as sections, only when present.
function buildMarkdown(doc) {
  const parts = [];
  if (doc.text) parts.push(doc.text);
  if (doc.note) parts.push('## Note\n\n' + doc.note);
  if (doc.summary) parts.push('## Summary\n\n' + doc.summary);
  const highlights = ((doc.source || {}).highlights || []).filter((h) => h && h.text);
  if (highlights.length) {
    const rendered = highlights.map((h) => {
      const quote = '> ' + String(h.text).split('\n').join('\n> ');
      return h.note ? quote + '\n> Note: ' + h.note : quote;
    });
    parts.push('## Highlights\n\n' + rendered.join('\n\n'));
  }
  return buildFrontmatter(doc) + '\n' + (parts.length ? parts.join('\n\n') + '\n' : '');
}

// Counts for a set of documents. Provider-less documents count under "web",
// matching the Sources/Web/ folder they export into.
function countBy(docs) {
  const byProvider = {};
  const byKind = {};
  for (const doc of docs) {
    const provider = (doc.source && doc.source.provider) || 'web';
    const kind = doc.kind || 'article';
    byProvider[provider] = (byProvider[provider] || 0) + 1;
    byKind[kind] = (byKind[kind] || 0) + 1;
  }
  return { total: docs.length, byProvider, byKind };
}

// Assigns a vault-relative file path to each document. Documents are
// processed in urlKey order (stable across runs), and filename collisions
// inside one directory are disambiguated deterministically with -2, -3, ...
// in that order, so a re-export writes the same filenames.
function assignFilenames(docs) {
  const sorted = [...docs].sort((a, b) => {
    if (a.urlKey < b.urlKey) return -1;
    if (a.urlKey > b.urlKey) return 1;
    return 0;
  });
  const used = new Set();
  return sorted.map((doc) => {
    const dir = layoutDirForDoc(doc);
    const base = slugifyTitle(doc.title, doc.urlKey);
    let name = base + '.md';
    let n = 2;
    while (used.has(dir + '/' + name)) {
      name = base + '-' + n + '.md';
      n += 1;
    }
    used.add(dir + '/' + name);
    return { doc, relativePath: dir + '/' + name };
  });
}

function buildManifest({ exportedAt, userId, files, counts }) {
  return { exportedAt, userId, counts, files };
}

function parseArgs(argv) {
  const args = { out: null, dryRun: false, check: false };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--out' && argv[i + 1]) {
      args.out = argv[i + 1];
      i += 1;
    } else if (argv[i] === '--dry-run') {
      args.dryRun = true;
    } else if (argv[i] === '--check') {
      args.check = true;
    }
  }
  return args;
}

function summaryLine(counts, outDir) {
  return (
    '[export-vault] exported ' +
    counts.total +
    ' docs providers=' +
    JSON.stringify(counts.byProvider) +
    ' kinds=' +
    JSON.stringify(counts.byKind) +
    ' to ' +
    outDir
  );
}

/**
 * Completes a claimed vault export run as failed and writes its sync.failed
 * audit entry. Never throws: bookkeeping must not mask the export error
 * that is already propagating to the caller.
 */
async function failExportRun(methods, run, log) {
  try {
    await methods.completeSyncRun(run.id, {
      status: 'failed',
      docsSynced: 0,
      error: SYNC_FAILED,
    });
  } catch (err) {
    log.error(`[export-vault] SyncRun completion failed (run ${run.id}): ${err.message}`);
  }
  await writeSyncAuditBestEffort(
    methods,
    'vault',
    'sync.failed',
    'failure',
    { source: 'vault', trigger: 'cron', docsSynced: 0, runId: run.id },
    log,
  );
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const outDir = args.out || DEFAULT_OUT_DIR;
  const uri = process.env.MONGO_URI;
  if (!uri) {
    console.error('[export-vault] MONGO_URI is not set');
    process.exitCode = 2;
    return;
  }
  // Lazy requires: the pure helpers above stay requireable (and testable)
  // without a database connection or a loaded Mongoose.
  const mongoose = require('mongoose');
  const { createModels, createMethods } = require('@librechat/data-schemas');
  const { tryClaimCronRun, finishCronSyncRun } = require('./sync-run');
  await mongoose.connect(uri);
  // Set once a run is claimed, so the abort path below can complete it as
  // failed. --check and --dry-run return before claiming and leave both null.
  let methods = null;
  let run = null;
  try {
    const { LibraryDocument } = createModels(mongoose);
    const ownerId = new mongoose.Types.ObjectId(OWNER_USER_ID);
    const docs = await LibraryDocument.find({ userId: ownerId }).sort({ urlKey: 1 }).lean();
    const counts = countBy(docs);
    if (args.check) {
      console.log(
        '[export-vault] check: ' +
          counts.total +
          ' docs for user ' +
          OWNER_USER_ID +
          ' providers=' +
          JSON.stringify(counts.byProvider) +
          ' kinds=' +
          JSON.stringify(counts.byKind),
      );
      return;
    }
    const assigned = assignFilenames(docs);
    if (args.dryRun) {
      console.log(
        '[export-vault] dry-run: ' +
          counts.total +
          ' docs would be written to ' +
          outDir +
          ' providers=' +
          JSON.stringify(counts.byProvider) +
          ' kinds=' +
          JSON.stringify(counts.byKind),
      );
      for (const { relativePath, doc } of assigned) {
        console.log('  ' + relativePath + '  ' + doc.urlKey);
      }
      return;
    }
    // Real export only: claim the run BEFORE writing files, so a second
    // invocation skips cleanly instead of racing the same output dir.
    // A stale 'running' run is expired by the claim (see sync-run.js).
    methods = createMethods(mongoose);
    run = await tryClaimCronRun(methods, 'vault', console);
    if (!run) return;
    await writeSyncAuditBestEffort(
      methods,
      'vault',
      'sync.started',
      'success',
      { source: 'vault', trigger: 'cron', runId: run.id },
      console,
    );
    const files = [];
    for (const { doc, relativePath } of assigned) {
      const content = buildMarkdown(doc);
      const fullPath = path.join(outDir, ...relativePath.split('/'));
      await fs.mkdir(path.dirname(fullPath), { recursive: true });
      await fs.writeFile(fullPath, content, 'utf8');
      files.push({ path: relativePath, urlKey: doc.urlKey, sha256: sha256Hex(content) });
    }
    const manifest = buildManifest({
      exportedAt: new Date().toISOString(),
      userId: OWNER_USER_ID,
      files,
      counts,
    });
    await fs.mkdir(outDir, { recursive: true });
    await fs.writeFile(
      path.join(outDir, 'export-manifest.json'),
      JSON.stringify(manifest, null, 2) + '\n',
      'utf8',
    );
    console.log(summaryLine(counts, outDir));
    // Best-effort bookkeeping: never fails the export itself.
    await finishCronSyncRun(
      methods,
      'vault',
      run,
      { docsSynced: counts.total, failedUsers: 0 },
      console,
    );
  } catch (err) {
    // The export aborted after claiming: complete the run as failed so the
    // lock is released and the Health page reports 'error' instead of
    // leaving a stale 'running' run behind, then rethrow for exit code 1.
    if (run && methods) {
      await failExportRun(methods, run, console);
    }
    throw err;
  } finally {
    await mongoose.disconnect().catch(() => undefined);
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error('[export-vault] fatal: ' + (err && err.message));
    process.exitCode = 1;
  });
}

module.exports = {
  OWNER_USER_ID,
  DEFAULT_OUT_DIR,
  SYNC_FAILED,
  slugify,
  slugifyTitle,
  slugifyCollection,
  safePathSegment,
  layoutDirForDoc,
  deriveTrust,
  formatDate,
  yamlScalar,
  buildFrontmatter,
  buildMarkdown,
  countBy,
  assignFilenames,
  buildManifest,
  parseArgs,
  failExportRun,
};
