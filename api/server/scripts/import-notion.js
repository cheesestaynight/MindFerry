'use strict';
// MindFerry Notion import (Obsidian-model step 2, 2026-11-28).
//
// Reads Markdown files produced by obsidian-importer from a Notion export
// and creates one Library document per file, under the step-1 vault
// conventions: kind article, location inbox, source provider "notion",
// tags ["notion", ...], [[links]] preserved verbatim in the text.
//
// Input: a directory of Markdown files — the output of the obsidian-importer
// Notion conversion. See docs/vault/notion-import.md for the two ways to
// produce it: a Notion HTML export .zip (no token needed), or the Notion API
// importer (needs an integration token, preserves databases as Bases).
//
// Identity: a document is keyed by urlKey = sha256("notion:" + stableId),
// where the stable id is the Notion URL from frontmatter when present, the
// Notion page id next, and the file's relative path otherwise. Re-running
// the import is safe: the same file upserts the same document, and a title
// or author Vincent changed is kept (the same rule as saveLibraryDocument).
//
// Attachments (images, files) copied by the converter are counted and
// skipped in v1: Library documents hold text in v1, and wiring resources
// is a follow-up. Unmapped Notion properties in frontmatter are ignored:
// the Markdown files themselves stay the archive, so nothing is lost.
//
// Usage (inside the backend container):
//   docker exec mindferry-backend node /app/api/server/scripts/import-notion.js --in <dir> [--user <id>] [--collection <name>]
//   docker exec mindferry-backend node /app/api/server/scripts/import-notion.js --in <dir> --dry-run
//   docker exec mindferry-backend node /app/api/server/scripts/import-notion.js --in <dir> --check
//
// --check connects, parses the files, and reports how many would be created
// vs updated (and the library-cap headroom) without writing anything.
// --dry-run parses and prints the mapping (path -> urlKey, title, tags)
// without writing anything. A real run writes an import-manifest.json into
// the input directory (what was created, updated, skipped, or failed).
//
// Exit codes: 2 on a usage error (no --in, or MONGO_URI not set), 1 on a
// fatal error, 0 on success. The library cap is checked before importing:
// when the library is full the script refuses to start, and when the cap
// is reached mid-import it stops and reports how many files were left.
// Standalone cron use (docker exec): register the "~" alias like
// api/server/index.js does.
const path = require('path');
const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');

const OWNER_USER_ID = '6ab749ca509ec21a7a2594e9';

function sha256Hex(text) {
  return crypto.createHash('sha256').update(String(text)).digest('hex');
}

// Lowercase slug: non-alphanumeric runs become one "-", ends trimmed.
// Same shape as the export script's slugify, so collection tags match.
function slugify(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 80)
    .replace(/-+$/, '');
}

function countWords(text) {
  return String(text || '')
    .split(/\s+/)
    .filter(Boolean).length;
}

function readingMinutes(words) {
  return Math.max(1, Math.round(words / 200));
}

function escapeHtml(text) {
  return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// Minimal, safe Markdown-to-HTML for the stored display copy: headings
// become h-tags, blank-line-separated blocks become paragraphs. The `text`
// field keeps the full Markdown verbatim (that is what Ask and search use);
// this HTML is only the display form, in the same spirit as the escaped
// excerpts Raindrop imports store.
function markdownToHtml(text) {
  const blocks = String(text || '')
    .split(/\n\s*\n/)
    .map((block) => block.trim())
    .filter(Boolean);
  const rendered = blocks.map((block) => {
    const heading = /^(#{1,6})\s+(.+)$/.exec(block);
    if (heading) {
      return (
        '<h' +
        heading[1].length +
        '>' +
        escapeHtml(heading[2].trim()) +
        '</h' +
        heading[1].length +
        '>'
      );
    }
    return '<p>' + escapeHtml(block).replace(/\n/g, '<br>') + '</p>';
  });
  return rendered.join('\n');
}

// Parse YAML frontmatter (the subset obsidian-importer writes): a leading
// `---` block of top-level `key: value` lines, plain/quoted scalars, flow
// lists `[a, b]`, and block lists (`- a` under an empty value). Nested maps
// are skipped, not crashed on: their key is left out of the result.
// Returns { data, body }; files without frontmatter get data {} and the
// whole text as the body.
function parseFrontmatter(text) {
  const raw = String(text || '');
  if (!raw.startsWith('---\n') && !raw.startsWith('---\r\n')) {
    return { data: {}, body: raw };
  }
  const lines = raw.split('\n');
  let end = -1;
  for (let i = 1; i < lines.length; i += 1) {
    if (lines[i].trim() === '---' || lines[i].trim() === '...') {
      end = i;
      break;
    }
  }
  if (end === -1) {
    return { data: {}, body: raw };
  }
  const data = {};
  const fm = lines.slice(1, end);
  for (let i = 0; i < fm.length; i += 1) {
    const line = fm[i];
    if (!line.trim() || /^\s/.test(line)) continue;
    const match = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    if (!match) continue;
    const key = match[1];
    let value = match[2].trim();
    if (value === '') {
      // A block list (`- a` lines) or a nested map: take the list, skip the map.
      const items = [];
      let j = i + 1;
      let isList = false;
      while (j < fm.length) {
        const item = /^\s*-\s+(.*)$/.exec(fm[j]);
        if (!item) break;
        isList = true;
        items.push(unquote(item[1].trim()));
        j += 1;
      }
      if (isList) {
        data[key] = items;
        i = j - 1;
      }
      continue;
    }
    if (value.startsWith('[') && value.endsWith(']')) {
      const inner = value.slice(1, -1).trim();
      data[key] = inner ? inner.split(',').map((part) => unquote(part.trim())) : [];
      continue;
    }
    data[key] = unquote(value);
  }
  return { data, body: lines.slice(end + 1).join('\n') };
}

function unquote(value) {
  const text = String(value);
  if (text.length >= 2 && text.startsWith('"') && text.endsWith('"')) {
    try {
      return JSON.parse(text);
    } catch {
      return text.slice(1, -1);
    }
  }
  if (text.length >= 2 && text.startsWith("'") && text.endsWith("'")) {
    return text.slice(1, -1).replace(/''/g, "'");
  }
  return text;
}

function asNonEmptyString(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function asStringList(value) {
  if (Array.isArray(value)) {
    return value
      .filter((item) => typeof item === 'string' && item.trim())
      .map((item) => item.trim());
  }
  if (typeof value === 'string' && value.trim()) {
    return value
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean);
  }
  return [];
}

function asDate(value, fallbackMs) {
  if (value) {
    const date = value instanceof Date ? value : new Date(String(value));
    if (!Number.isNaN(date.getTime())) return date;
  }
  if (fallbackMs) {
    const fallback = new Date(fallbackMs);
    if (!Number.isNaN(fallback.getTime())) return fallback;
  }
  return new Date();
}

// Stable identity for one file: the Notion URL from frontmatter when the
// converter wrote one, the Notion page id next, the file's relative path
// otherwise. The urlKey is the sha256 of "notion:" + that id, in the same
// `scheme:identifier` shape book uploads use (`upload:<hash>`).
function stableIdForFile({ relativePath, frontmatter }) {
  const url =
    asNonEmptyString(frontmatter.notion_url) ||
    asNonEmptyString(frontmatter.source_url) ||
    asNonEmptyString(frontmatter.url);
  if (url) return url.replace(/\/+$/, '');
  const id = asNonEmptyString(frontmatter.notion_id) || asNonEmptyString(frontmatter.id);
  if (id) return id;
  return relativePath;
}

function notionUrlKey(stableId) {
  return sha256Hex('notion:' + stableId);
}

// Map one Markdown file to a Library document input. Returns { input } on
// success or { skipped, reason } when the file holds no text to import.
function mapFileToDocument({ relativePath, content, mtimeMs, collection }) {
  const { data, body } = parseFrontmatter(content);
  const text = body.trim();
  if (!text) {
    return { skipped: true, reason: 'empty' };
  }
  const stableId = stableIdForFile({ relativePath, frontmatter: data });
  const words = countWords(text);
  const title =
    asNonEmptyString(data.title) ||
    (/^#\s+(.+)$/m.exec(text) || [])[1]?.trim() ||
    path.posix.basename(relativePath, '.md');
  const date = asDate(
    data.created ||
      data.date_created ||
      data.ctime ||
      data.date ||
      data.updated ||
      data.date_modified ||
      data.mtime,
    mtimeMs,
  );
  const fileCollection =
    collection || (relativePath.includes('/') ? relativePath.split('/')[0] : undefined);
  const tags = [
    ...new Set([
      'notion',
      ...asStringList(data.tags),
      ...(fileCollection ? ['collection/' + slugify(fileCollection)] : []),
    ]),
  ];
  const notionUrl =
    asNonEmptyString(data.notion_url) ||
    asNonEmptyString(data.source_url) ||
    asNonEmptyString(data.url);
  return {
    input: {
      urlKey: notionUrlKey(stableId),
      normalizedUrl: notionUrl || 'notion://' + relativePath,
      kind: 'article',
      title,
      contentHtml: markdownToHtml(text),
      text,
      contentHash: sha256Hex(text),
      wordCount: words,
      readingMinutes: readingMinutes(words),
      fetchedAt: date,
      location: 'inbox',
      source: {
        provider: 'notion',
        externalId: asNonEmptyString(data.notion_id) || asNonEmptyString(data.id) || stableId,
        collection: fileCollection,
        lastUpdate: date,
      },
      tags,
    },
  };
}

// All Markdown files under a directory, recursively, in stable sorted
// order; other files (attachments the converter copied) are counted and
// skipped, never read.
async function listMarkdownFiles(dir) {
  const files = [];
  let skippedOther = 0;
  async function walk(current, relative) {
    const entries = await fsp.readdir(current, { withFileTypes: true });
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      const fullPath = path.join(current, entry.name);
      const rel = relative ? relative + '/' + entry.name : entry.name;
      if (entry.isDirectory()) {
        await walk(fullPath, rel);
      } else if (/\.md$/i.test(entry.name)) {
        const stat = await fsp.stat(fullPath);
        files.push({ relativePath: rel, fullPath, mtimeMs: stat.mtimeMs });
      } else {
        skippedOther += 1;
      }
    }
  }
  await walk(dir, '');
  return { files, skippedOther };
}

function parseArgs(argv) {
  const args = { in: null, user: null, collection: null, dryRun: false, check: false };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--in' && argv[i + 1]) {
      args.in = argv[i + 1];
      i += 1;
    } else if (argv[i] === '--user' && argv[i + 1]) {
      args.user = argv[i + 1];
      i += 1;
    } else if (argv[i] === '--collection' && argv[i + 1]) {
      args.collection = argv[i + 1];
      i += 1;
    } else if (argv[i] === '--dry-run') {
      args.dryRun = true;
    } else if (argv[i] === '--check') {
      args.check = true;
    }
  }
  return args;
}

function buildManifest({ importedAt, userId, counts, files }) {
  return { importedAt, userId, counts, files };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.in) {
    console.error(
      '[import-notion] --in <dir> is required (a directory of Markdown from obsidian-importer)',
    );
    process.exitCode = 2;
    return;
  }
  const uri = process.env.MONGO_URI;
  if (!uri) {
    console.error('[import-notion] MONGO_URI is not set');
    process.exitCode = 2;
    return;
  }
  const inDir = path.resolve(args.in);
  let listing;
  try {
    listing = await listMarkdownFiles(inDir);
  } catch (err) {
    console.error('[import-notion] cannot read input dir ' + inDir + ': ' + (err && err.message));
    process.exitCode = 1;
    return;
  }
  // Lazy requires: the pure helpers above stay requireable (and testable)
  // without a database connection or a loaded Mongoose.
  const mongoose = require('mongoose');
  mongoose.set('autoIndex', false);
  const { createMethods, createModels } = require('@librechat/data-schemas');
  const { getEntitlement } = require('@librechat/api');
  const userId = args.user || OWNER_USER_ID;
  await mongoose.connect(uri);
  try {
    const methods = createMethods(mongoose);
    const { User, LibraryDocument } = createModels(mongoose);
    const ownerId = new mongoose.Types.ObjectId(userId);
    const user = await User.findById(ownerId).lean();
    if (!user) {
      console.error('[import-notion] no user with id ' + userId);
      process.exitCode = 1;
      return;
    }
    const cap = getEntitlement(user).libraryCap;
    const currentCount = await LibraryDocument.countDocuments({ userId: ownerId });
    const headroom = Math.max(0, cap - currentCount);
    if (headroom === 0) {
      console.error(
        '[import-notion] library is full (' + currentCount + '/' + cap + ' docs); nothing imported',
      );
      process.exitCode = 1;
      return;
    }
    const mapped = [];
    for (const file of listing.files) {
      const content = await fs.readFileSync(file.fullPath, 'utf8');
      const result = mapFileToDocument({
        relativePath: file.relativePath,
        content,
        mtimeMs: file.mtimeMs,
        collection: args.collection,
      });
      mapped.push({ file, ...result });
    }
    const existingKeys = new Set(
      (
        await LibraryDocument.find(
          {
            userId: ownerId,
            urlKey: { $in: mapped.filter((m) => m.input).map((m) => m.input.urlKey) },
          },
          { urlKey: 1 },
        ).lean()
      ).map((doc) => doc.urlKey),
    );
    const counts = {
      files: listing.files.length,
      created: 0,
      updated: 0,
      skipped: 0,
      errors: 0,
      capReached: false,
    };
    if (args.check) {
      const wouldCreate = mapped.filter((m) => m.input && !existingKeys.has(m.input.urlKey)).length;
      const wouldUpdate = mapped.filter((m) => m.input && existingKeys.has(m.input.urlKey)).length;
      const empty = mapped.filter((m) => m.skipped).length;
      console.log(
        '[import-notion] check: ' +
          listing.files.length +
          ' files (would create ' +
          wouldCreate +
          ', would update ' +
          wouldUpdate +
          ', empty ' +
          empty +
          ', attachments skipped ' +
          listing.skippedOther +
          ') for user ' +
          userId +
          ' headroom ' +
          headroom +
          '/' +
          cap,
      );
      return;
    }
    if (args.dryRun) {
      console.log(
        '[import-notion] dry-run: ' +
          listing.files.length +
          ' files, headroom ' +
          headroom +
          '/' +
          cap +
          ', no writes',
      );
      for (const m of mapped) {
        if (m.input) {
          console.log(
            '  ' +
              m.file.relativePath +
              '  ' +
              (existingKeys.has(m.input.urlKey) ? 'update' : 'create') +
              '  ' +
              m.input.title +
              '  tags=' +
              JSON.stringify(m.input.tags),
          );
        } else {
          console.log('  ' + m.file.relativePath + '  skip (' + m.reason + ')');
        }
      }
      return;
    }
    const manifestFiles = [];
    let remaining = headroom;
    for (const m of mapped) {
      if (!m.input) {
        counts.skipped += 1;
        manifestFiles.push({ path: m.file.relativePath, status: 'skipped', reason: m.reason });
        continue;
      }
      if (remaining <= 0) {
        counts.capReached = true;
        counts.skipped += 1;
        manifestFiles.push({ path: m.file.relativePath, status: 'skipped', reason: 'cap' });
        continue;
      }
      try {
        const saved = await methods.saveLibraryDocument(userId, m.input);
        remaining -= saved.created ? 1 : 0;
        if (saved.created) counts.created += 1;
        else counts.updated += 1;
        manifestFiles.push({
          path: m.file.relativePath,
          urlKey: m.input.urlKey,
          status: saved.created ? 'created' : 'updated',
          documentId: saved.document.id,
          sha256: m.input.contentHash,
        });
      } catch (err) {
        counts.errors += 1;
        console.error(
          '[import-notion] ' + m.file.relativePath + ' failed: ' + (err && err.message),
        );
        manifestFiles.push({
          path: m.file.relativePath,
          urlKey: m.input.urlKey,
          status: 'error',
          reason: String((err && err.message) || err),
        });
      }
    }
    const manifest = buildManifest({
      importedAt: new Date().toISOString(),
      userId,
      counts,
      files: manifestFiles,
    });
    await fsp.writeFile(
      path.join(inDir, 'import-manifest.json'),
      JSON.stringify(manifest, null, 2) + '\n',
      'utf8',
    );
    console.log(
      '[import-notion] imported ' +
        counts.created +
        ' created, ' +
        counts.updated +
        ' updated, ' +
        counts.skipped +
        ' skipped, ' +
        counts.errors +
        ' errors (attachments skipped ' +
        listing.skippedOther +
        ')' +
        (counts.capReached ? ' — library cap reached, some files left unimported' : ''),
    );
  } finally {
    await mongoose.disconnect().catch(() => undefined);
  }
}

if (require.main === module) {
  main()
    .catch((err) => {
      console.error('[import-notion] fatal: ' + (err && err.message));
      process.exitCode = 1;
    })
    .finally(() => {
      // Force exit: like the sync scripts, the required modules can keep
      // event-loop handles open after the work is done, so without an
      // explicit exit the process would hang and a cron would never finish.
      // The short delay lets pending stdout flush before exiting.
      setTimeout(() => process.exit(process.exitCode || 0), 500);
    });
}

module.exports = {
  OWNER_USER_ID,
  sha256Hex,
  slugify,
  countWords,
  readingMinutes,
  escapeHtml,
  markdownToHtml,
  parseFrontmatter,
  unquote,
  asNonEmptyString,
  asStringList,
  asDate,
  stableIdForFile,
  notionUrlKey,
  mapFileToDocument,
  listMarkdownFiles,
  parseArgs,
  buildManifest,
};
