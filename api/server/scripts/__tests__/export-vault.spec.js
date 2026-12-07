'use strict';

/**
 * Focused tests for api/server/scripts/export-vault.js (Obsidian-model
 * step 1: sample vault export).
 *
 * The script's pure helpers (slugify, frontmatter builder, layout path,
 * collision disambiguation, trust derivation, Markdown assembly) are
 * exported and tested here with plain objects. No live MongoDB is needed:
 * the database connection only happens inside main(), which runs solely
 * when the script is executed directly. failExportRun is tested with fake
 * methods, the same pattern as sync-run.spec.js.
 */

const {
  OWNER_USER_ID,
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
} = require('../export-vault');

const OWNER_ID = '6ab749ca509ec21a7a2594e9';

function makeDoc(overrides = {}) {
  return {
    _id: '691234567890abcdef123456',
    urlKey: 'https://example.com/page',
    normalizedUrl: 'https://example.com/page',
    kind: 'article',
    title: 'Example Page',
    text: 'Some body text with a [[linked note]].',
    wordCount: 7,
    readingMinutes: 1,
    fetchedAt: new Date('2026-11-20T10:00:00.000Z'),
    createdAt: new Date('2026-11-20T10:00:00.000Z'),
    tags: ['research'],
    source: undefined,
    note: undefined,
    summary: undefined,
    ...overrides,
  };
}

function makeRaindropDoc(overrides = {}) {
  return makeDoc({
    urlKey: 'https://canada.ca/study-permit',
    normalizedUrl: 'https://canada.ca/study-permit',
    title: 'Study permit: How to apply',
    tags: ['immigration'],
    source: {
      provider: 'raindrop',
      externalId: '12345',
      collectionId: 7,
      collection: 'Immigration',
      lastUpdate: new Date('2026-11-19T08:00:00.000Z'),
      highlights: [],
    },
    ...overrides,
  });
}

function makeSkyloomDoc(overrides = {}) {
  return makeDoc({
    _id: '691234567890abcdef123457',
    urlKey: 'skyloom://run-abc/videos/001.mp4',
    normalizedUrl: 'skyloom://run-abc/videos/001.mp4',
    kind: 'video',
    title: 'Cat learns to stamp passports',
    text: 'Idea: Cat learns to stamp passports\nProvider: kling\nCost: 12 credits',
    wordCount: 9,
    readingMinutes: 1,
    fetchedAt: new Date('2026-11-27T12:00:00.000Z'),
    tags: ['skyloom'],
    source: {
      provider: 'skyloom',
      externalId: 'run-abc/videos/001.mp4',
      collection: 'run-abc',
      lastUpdate: new Date('2026-11-27T12:00:00.000Z'),
      mediaPath: 'user-1/run-abc/videos/001.mp4',
    },
    ...overrides,
  });
}

describe('owner filter constant', () => {
  test('exports only the owner user id', () => {
    expect(OWNER_USER_ID).toBe(OWNER_ID);
  });
});

describe('slugify', () => {
  test('lowercases, joins words with -, and trims ends', () => {
    expect(slugify('Study permit: How to apply!')).toBe('study-permit-how-to-apply');
    expect(slugify('  --Hello   World-- ')).toBe('hello-world');
  });

  test('collapses non-alphanumeric runs and caps length at 80', () => {
    expect(slugify('a'.repeat(100))).toBe('a'.repeat(80));
    expect(slugify('word '.repeat(30)).length).toBeLessThanOrEqual(80);
    expect(slugify('word '.repeat(30))).not.toMatch(/-$/);
  });

  test('returns empty for a title with no slug-worthy characters', () => {
    expect(slugify('!!!')).toBe('');
    expect(slugify('')).toBe('');
  });
});

describe('slugifyTitle', () => {
  test('slugs the title when it has words', () => {
    expect(slugifyTitle('Study permit: How to apply', 'https://x')).toBe(
      'study-permit-how-to-apply',
    );
  });

  test('falls back to the urlKey hash prefix when the title is empty', () => {
    const crypto = require('node:crypto');
    const expected = crypto
      .createHash('sha256')
      .update('https://example.com/untitled')
      .digest('hex')
      .slice(0, 12);
    expect(slugifyTitle('', 'https://example.com/untitled')).toBe(expected);
    expect(slugifyTitle('!!!', 'https://example.com/untitled')).toBe(expected);
  });

  test('the hash fallback is stable for the same urlKey', () => {
    expect(slugifyTitle('', 'https://a')).toBe(slugifyTitle('', 'https://a'));
    expect(slugifyTitle('', 'https://a')).not.toBe(slugifyTitle('', 'https://b'));
  });
});

describe('slugifyCollection and safePathSegment', () => {
  test('collection slug falls back to unsorted', () => {
    expect(slugifyCollection('Immigration')).toBe('immigration');
    expect(slugifyCollection('')).toBe('unsorted');
    expect(slugifyCollection('My Collection!')).toBe('my-collection');
  });

  test('path segments cannot escape their parent', () => {
    expect(safePathSegment('../../etc')).toBe('..-..-etc');
    expect(safePathSegment('run-abc')).toBe('run-abc');
    expect(safePathSegment('')).toBe('');
  });
});

describe('layoutDirForDoc', () => {
  test('Raindrop docs land under Sources/Raindrop/<collection>/', () => {
    expect(layoutDirForDoc(makeRaindropDoc())).toBe('Sources/Raindrop/immigration');
  });

  test('a Raindrop doc without a collection lands in unsorted', () => {
    const doc = makeRaindropDoc();
    delete doc.source.collection;
    expect(layoutDirForDoc(doc)).toBe('Sources/Raindrop/unsorted');
  });

  test('Skyloom docs land under Sources/Skyloom/<runId>/', () => {
    expect(layoutDirForDoc(makeSkyloomDoc())).toBe('Sources/Skyloom/run-abc');
  });

  test('provider-less web saves land under Sources/Web/', () => {
    expect(layoutDirForDoc(makeDoc())).toBe('Sources/Web');
    const noSource = makeDoc();
    noSource.source = { collection: 'Something' };
    expect(layoutDirForDoc(noSource)).toBe('Sources/Web');
  });
});

describe('deriveTrust', () => {
  test('every Library document derives to external', () => {
    expect(deriveTrust(makeDoc())).toBe('external');
    expect(deriveTrust(makeRaindropDoc())).toBe('external');
    expect(deriveTrust(makeSkyloomDoc())).toBe('external');
    expect(deriveTrust({})).toBe('external');
  });
});

describe('formatDate and yamlScalar', () => {
  test('formatDate renders YYYY-MM-DD and tolerates bad input', () => {
    expect(formatDate(new Date('2026-11-20T10:00:00.000Z'))).toBe('2026-11-20');
    expect(formatDate('2026-11-20T10:00:00.000Z')).toBe('2026-11-20');
    expect(formatDate(undefined)).toBe('');
    expect(formatDate('not-a-date')).toBe('');
  });

  test('yamlScalar leaves simple values bare and quotes the rest', () => {
    expect(yamlScalar('hello world')).toBe('hello world');
    expect(yamlScalar('2026-11-20')).toBe('2026-11-20');
    expect(yamlScalar(42)).toBe('42');
    expect(yamlScalar('skyloom://run-abc/videos/001.mp4')).toBe(
      '"skyloom://run-abc/videos/001.mp4"',
    );
    expect(yamlScalar('Title: with colon')).toBe('"Title: with colon"');
  });
});

describe('buildFrontmatter', () => {
  test('provider-less web save omits source fields and keeps trust external', () => {
    const frontmatter = buildFrontmatter(makeDoc());
    expect(frontmatter).toContain('title: Example Page\n');
    expect(frontmatter).toContain('kind: article\n');
    expect(frontmatter).not.toContain('source_provider');
    expect(frontmatter).not.toContain('source_external_id');
    expect(frontmatter).not.toContain('collection:');
    expect(frontmatter).toContain('source_url: "https://example.com/page"\n');
    expect(frontmatter).toContain('tags: ["research"]\n');
    expect(frontmatter).toContain('trust: external\n');
    expect(frontmatter).toContain('date: 2026-11-20\n');
    expect(frontmatter).toContain('word_count: 7\n');
    expect(frontmatter).toContain('reading_minutes: 1\n');
    expect(frontmatter).not.toContain('media_path');
    expect(frontmatter).not.toContain('media_url');
  });

  test('Raindrop doc keeps provider, external id, collection, and adds the collection tag', () => {
    const frontmatter = buildFrontmatter(makeRaindropDoc());
    expect(frontmatter).toContain('source_provider: raindrop\n');
    expect(frontmatter).toContain('source_external_id: "12345"\n');
    expect(frontmatter).toContain('collection: Immigration\n');
    expect(frontmatter).toContain('collection_id: 7\n');
    expect(frontmatter).toContain('tags: ["immigration", "collection/immigration"]\n');
  });

  test('the collection tag is not duplicated when already present', () => {
    const doc = makeRaindropDoc({ tags: ['immigration', 'collection/immigration'] });
    expect(buildFrontmatter(doc)).toContain('tags: ["immigration", "collection/immigration"]\n');
  });

  test('video doc carries media_path and media_url', () => {
    const frontmatter = buildFrontmatter(makeSkyloomDoc());
    expect(frontmatter).toContain('kind: video\n');
    expect(frontmatter).toContain('source_provider: skyloom\n');
    expect(frontmatter).toContain('source_external_id: run-abc/videos/001.mp4\n');
    expect(frontmatter).toContain('collection: run-abc\n');
    expect(frontmatter).not.toContain('collection_id');
    expect(frontmatter).toContain('media_path: user-1/run-abc/videos/001.mp4\n');
    expect(frontmatter).toContain(
      'media_url: "/api/library/documents/691234567890abcdef123457/media"\n',
    );
    expect(frontmatter).toContain('tags: ["skyloom"]\n');
  });

  test('video doc without a stored mediaPath omits media_path but keeps media_url', () => {
    const doc = makeSkyloomDoc();
    delete doc.source.mediaPath;
    const frontmatter = buildFrontmatter(doc);
    expect(frontmatter).not.toContain('media_path');
    expect(frontmatter).toContain(
      'media_url: "/api/library/documents/691234567890abcdef123457/media"\n',
    );
  });

  test('date falls back to createdAt when fetchedAt is missing', () => {
    const doc = makeDoc({ fetchedAt: undefined, createdAt: new Date('2026-11-18T09:00:00.000Z') });
    expect(buildFrontmatter(doc)).toContain('date: 2026-11-18\n');
  });
});

describe('buildMarkdown', () => {
  test('body is the text verbatim, with [[links]] preserved', () => {
    const markdown = buildMarkdown(makeDoc());
    expect(markdown).toContain('Some body text with a [[linked note]].');
    expect(markdown.startsWith('---\n')).toBe(true);
  });

  test('note, summary, and highlights sections appear only when present', () => {
    const bare = buildMarkdown(makeDoc());
    expect(bare).not.toContain('## Note');
    expect(bare).not.toContain('## Summary');
    expect(bare).not.toContain('## Highlights');

    const full = buildMarkdown(
      makeRaindropDoc({
        note: 'My own note.',
        summary: 'Short summary.',
        source: {
          provider: 'raindrop',
          externalId: '12345',
          collectionId: 7,
          collection: 'Immigration',
          highlights: [
            { text: 'First quoted line.', note: 'Why it matters.' },
            { text: 'Second quoted line.' },
          ],
        },
      }),
    );
    expect(full).toContain('## Note\n\nMy own note.');
    expect(full).toContain('## Summary\n\nShort summary.');
    expect(full).toContain(
      '## Highlights\n\n> First quoted line.\n> Note: Why it matters.\n\n> Second quoted line.',
    );
  });

  test('a document with no text still renders frontmatter and sections', () => {
    const markdown = buildMarkdown(makeDoc({ text: '', note: 'Only a note.' }));
    expect(markdown).toContain('## Note\n\nOnly a note.');
    expect(markdown).not.toContain('Some body text');
  });
});

describe('countBy', () => {
  test('counts total, by provider, and by kind; provider-less counts as web', () => {
    const counts = countBy([makeDoc(), makeRaindropDoc(), makeSkyloomDoc(), makeSkyloomDoc()]);
    expect(counts.total).toBe(4);
    expect(counts.byProvider).toEqual({ web: 1, raindrop: 1, skyloom: 2 });
    expect(counts.byKind).toEqual({ article: 2, video: 2 });
  });
});

describe('assignFilenames', () => {
  test('slugs titles into the layout dir and disambiguates collisions deterministically', () => {
    const docs = [
      makeRaindropDoc({ urlKey: 'https://b.example.com', title: 'Same Title' }),
      makeRaindropDoc({ urlKey: 'https://a.example.com', title: 'Same Title' }),
      makeRaindropDoc({ urlKey: 'https://c.example.com', title: 'Same Title' }),
      makeDoc({ urlKey: 'https://a.example.com', title: 'Same Title' }),
    ];
    const assigned = assignFilenames(docs);
    // Sorted by urlKey (stable sort keeps input order on ties), so the
    // earliest urlKey keeps the plain name and later collisions get -2, -3.
    expect(assigned[0].relativePath).toBe('Sources/Raindrop/immigration/same-title.md');
    expect(assigned[1].relativePath).toBe('Sources/Web/same-title.md');
    expect(assigned[2].relativePath).toBe('Sources/Raindrop/immigration/same-title-2.md');
    expect(assigned[3].relativePath).toBe('Sources/Raindrop/immigration/same-title-3.md');
  });

  test('the same input always assigns the same paths', () => {
    const docs = [
      makeDoc({ title: 'Dup' }),
      makeDoc({ title: 'Dup', urlKey: 'https://z.example.com' }),
    ];
    expect(assignFilenames(docs)).toEqual(assignFilenames(docs));
  });

  test('an untitled doc gets a hash filename under its layout dir', () => {
    const assigned = assignFilenames([makeDoc({ title: '' })]);
    expect(assigned[0].relativePath).toMatch(/^Sources\/Web\/[0-9a-f]{12}\.md$/);
  });
});

describe('buildManifest', () => {
  test('carries the export metadata, counts, and file list', () => {
    const counts = { total: 1, byProvider: { web: 1 }, byKind: { article: 1 } };
    const manifest = buildManifest({
      exportedAt: '2026-11-28T00:00:00.000Z',
      userId: OWNER_ID,
      counts,
      files: [
        { path: 'Sources/Web/example-page.md', urlKey: 'https://example.com/page', sha256: 'abc' },
      ],
    });
    expect(manifest.exportedAt).toBe('2026-11-28T00:00:00.000Z');
    expect(manifest.userId).toBe(OWNER_ID);
    expect(manifest.counts).toEqual(counts);
    expect(manifest.files).toHaveLength(1);
    expect(manifest.files[0].path).toBe('Sources/Web/example-page.md');
  });
});

describe('parseArgs', () => {
  test('reads --out, --dry-run, and --check', () => {
    expect(parseArgs(['--out', '/tmp/vault'])).toEqual({
      out: '/tmp/vault',
      dryRun: false,
      check: false,
    });
    expect(parseArgs(['--dry-run'])).toEqual({ out: null, dryRun: true, check: false });
    expect(parseArgs(['--check', '--out', '/tmp/v'])).toEqual({
      out: '/tmp/v',
      dryRun: false,
      check: true,
    });
    expect(parseArgs([])).toEqual({ out: null, dryRun: false, check: false });
  });
});

describe('failExportRun', () => {
  function createMethods(overrides = {}) {
    return {
      completeSyncRun: jest.fn().mockResolvedValue({ id: 'run-1', status: 'failed' }),
      recordAuditEntry: jest.fn().mockResolvedValue({ _id: 'audit-1' }),
      ...overrides,
    };
  }

  function createLog() {
    return {
      lines: [],
      errors: [],
      log(line) {
        this.lines.push(line);
      },
      error(line) {
        this.errors.push(line);
      },
    };
  }

  const run = { id: 'run-1', startedAt: new Date('2026-12-07T02:30:00Z') };

  test('completes the claimed run as failed with the fixed code and writes sync.failed', async () => {
    const methods = createMethods();
    const log = createLog();

    await failExportRun(methods, run, log);

    expect(SYNC_FAILED).toBe('sync-failed');
    expect(methods.completeSyncRun).toHaveBeenCalledWith('run-1', {
      status: 'failed',
      docsSynced: 0,
      error: 'sync-failed',
    });
    expect(methods.recordAuditEntry).toHaveBeenCalledWith({
      action: 'sync.failed',
      outcome: 'failure',
      actor: { type: 'schedule', name: 'vault-sync cron' },
      target: { type: 'sync_source', id: 'vault', name: 'vault' },
      metadata: { source: 'vault', trigger: 'cron', docsSynced: 0, runId: 'run-1' },
    });
    expect(log.errors).toEqual([]);
  });

  test('logs and continues when the completion write fails, audit still written', async () => {
    const methods = createMethods({
      completeSyncRun: jest.fn().mockRejectedValue(new Error('db down')),
    });
    const log = createLog();

    await expect(failExportRun(methods, run, log)).resolves.toBeUndefined();

    expect(log.errors).toEqual(['[export-vault] SyncRun completion failed (run run-1): db down']);
    expect(methods.recordAuditEntry).toHaveBeenCalledTimes(1);
  });

  test('logs and continues when the audit write fails', async () => {
    const methods = createMethods({
      recordAuditEntry: jest.fn().mockRejectedValue(new Error('audit down')),
    });
    const log = createLog();

    await expect(failExportRun(methods, run, log)).resolves.toBeUndefined();

    expect(methods.completeSyncRun).toHaveBeenCalledTimes(1);
    expect(log.errors).toEqual(['[vault-sync] audit sync.failed failed (run run-1): audit down']);
  });
});
