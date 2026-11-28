'use strict';
// Import-notion tests (Obsidian-model step 2, 2026-11-28).
// Pure helpers only: no database, no network. The fixture directory
// (./fixtures/notion-import) is a hand-made miniature Notion-export-style
// Markdown set in the shape obsidian-importer produces, used to test
// discovery + mapping end to end.
const fs = require('node:fs');
const path = require('node:path');

const {
  parseFrontmatter,
  markdownToHtml,
  stableIdForFile,
  notionUrlKey,
  mapFileToDocument,
  listMarkdownFiles,
  parseArgs,
} = require('../import-notion');

const FIXTURES = path.join(__dirname, 'fixtures', 'notion-import');

describe('parseFrontmatter', () => {
  it('parses scalars, flow lists and block lists', () => {
    const { data, body } = parseFrontmatter(
      '---\ntitle: Weekly review\ncreated: 2026-11-01T09:00:00Z\ntags: [product, launch]\nflags:\n  - research\n  - weekly\n---\n\n# Body\n',
    );
    expect(data.title).toBe('Weekly review');
    expect(data.created).toBe('2026-11-01T09:00:00Z');
    expect(data.tags).toEqual(['product', 'launch']);
    expect(data.flags).toEqual(['research', 'weekly']);
    expect(body.trim()).toBe('# Body');
  });

  it('unquotes double- and single-quoted scalars', () => {
    const { data } = parseFrontmatter("---\ntitle: \"A: B\"\nnote: 'it''s'\n---\ntext\n");
    expect(data.title).toBe('A: B');
    expect(data.note).toBe("it's");
  });

  it('skips nested maps instead of crashing', () => {
    const { data, body } = parseFrontmatter('---\ntitle: T\nprops:\n  a: 1\n  b: 2\n---\ntext\n');
    expect(data.title).toBe('T');
    expect(data.props).toBeUndefined();
    expect(body.trim()).toBe('text');
  });

  it('returns the whole text when there is no frontmatter', () => {
    const { data, body } = parseFrontmatter('# Plain\n\ntext\n');
    expect(data).toEqual({});
    expect(body).toBe('# Plain\n\ntext\n');
  });

  it('treats unterminated frontmatter as no frontmatter', () => {
    const { data, body } = parseFrontmatter('---\ntitle: T\ntext\n');
    expect(data).toEqual({});
    expect(body).toContain('title: T');
  });
});

describe('markdownToHtml', () => {
  it('renders headings and paragraphs, escaping HTML', () => {
    const html = markdownToHtml('# Title\n\nA <b>bold</b> line\nsecond line\n\n## Sub\n\nend');
    expect(html).toContain('<h1>Title</h1>');
    expect(html).toContain('<h2>Sub</h2>');
    expect(html).toContain('<p>A &lt;b&gt;bold&lt;/b&gt; line<br>second line</p>');
  });
});

describe('stableIdForFile / notionUrlKey', () => {
  it('prefers the Notion URL, then the page id, then the path', () => {
    expect(
      stableIdForFile({
        relativePath: 'a/b.md',
        frontmatter: { source_url: 'https://www.notion.so/X-1/' },
      }),
    ).toBe('https://www.notion.so/X-1');
    expect(stableIdForFile({ relativePath: 'a/b.md', frontmatter: { notion_id: 'abc' } })).toBe(
      'abc',
    );
    expect(stableIdForFile({ relativePath: 'a/b.md', frontmatter: {} })).toBe('a/b.md');
  });

  it('urlKeys are stable and distinct per identity', () => {
    const a = notionUrlKey('https://www.notion.so/X-1');
    const b = notionUrlKey('https://www.notion.so/X-1');
    const c = notionUrlKey('projects/launch-plan.md');
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('mapFileToDocument', () => {
  it('maps a frontmatter file to a Library input under vault conventions', () => {
    const content = fs.readFileSync(path.join(FIXTURES, 'weekly-review.md'), 'utf8');
    const { input, skipped } = mapFileToDocument({
      relativePath: 'weekly-review.md',
      content,
      mtimeMs: new Date('2026-11-03T00:00:00Z').getTime(),
    });
    expect(skipped).toBeUndefined();
    expect(input.kind).toBe('article');
    expect(input.location).toBe('inbox');
    expect(input.title).toBe('Weekly review');
    expect(input.source.provider).toBe('notion');
    expect(input.tags).toContain('notion');
    expect(input.tags).toContain('research');
    expect(input.tags).toContain('weekly');
    expect(input.urlKey).toMatch(/^[0-9a-f]{64}$/);
    expect(input.contentHash).toMatch(/^[0-9a-f]{64}$/);
    expect(input.wordCount).toBeGreaterThan(0);
    expect(input.readingMinutes).toBeGreaterThanOrEqual(1);
    expect(input.fetchedAt).toEqual(new Date('2026-11-01T09:00:00Z'));
    // [[links]] are preserved verbatim in the stored text.
    expect(input.text).toContain('[[launch plan]]');
    expect(input.contentHtml).toContain('<h1>Weekly review</h1>');
  });

  it('uses the Notion URL as the identity and the folder as the collection', () => {
    const content = fs.readFileSync(path.join(FIXTURES, 'projects', 'launch-plan.md'), 'utf8');
    const { input } = mapFileToDocument({
      relativePath: 'projects/launch-plan.md',
      content,
      mtimeMs: 0,
    });
    expect(input.normalizedUrl).toBe('https://www.notion.so/Launch-plan-abc123');
    expect(input.source.collection).toBe('projects');
    expect(input.tags).toContain('collection/projects');
    expect(input.urlKey).toBe(notionUrlKey('https://www.notion.so/Launch-plan-abc123'));
  });

  it('falls back to the first heading and the file name when there is no frontmatter', () => {
    const content = fs.readFileSync(path.join(FIXTURES, 'plain-note.md'), 'utf8');
    const { input } = mapFileToDocument({ relativePath: 'plain-note.md', content, mtimeMs: 0 });
    expect(input.title).toBe('A plain note');
    expect(input.source.externalId).toBe('plain-note.md');
    expect(input.source.collection).toBeUndefined();
    expect(input.tags).toEqual(['notion']);
  });

  it('skips a file with frontmatter but no body text', () => {
    const content = fs.readFileSync(path.join(FIXTURES, 'empty.md'), 'utf8');
    const { skipped, reason } = mapFileToDocument({
      relativePath: 'empty.md',
      content,
      mtimeMs: 0,
    });
    expect(skipped).toBe(true);
    expect(reason).toBe('empty');
  });

  it('an explicit --collection overrides the folder', () => {
    const content = fs.readFileSync(path.join(FIXTURES, 'projects', 'launch-plan.md'), 'utf8');
    const { input } = mapFileToDocument({
      relativePath: 'projects/launch-plan.md',
      content,
      mtimeMs: 0,
      collection: 'Product',
    });
    expect(input.source.collection).toBe('Product');
    expect(input.tags).toContain('collection/product');
  });
});

describe('listMarkdownFiles', () => {
  it('discovers Markdown recursively in sorted order and counts attachments', async () => {
    const { files, skippedOther } = await listMarkdownFiles(FIXTURES);
    expect(files.map((f) => f.relativePath)).toEqual([
      'empty.md',
      'plain-note.md',
      'projects/launch-plan.md',
      'weekly-review.md',
    ]);
    expect(skippedOther).toBe(1); // image.png
  });
});

describe('parseArgs', () => {
  it('parses flags', () => {
    expect(
      parseArgs(['--in', 'dir', '--user', 'abc', '--collection', 'Notes', '--dry-run']),
    ).toEqual({
      in: 'dir',
      user: 'abc',
      collection: 'Notes',
      dryRun: true,
      check: false,
    });
    expect(parseArgs(['--check'])).toMatchObject({ check: true, in: null });
  });
});
