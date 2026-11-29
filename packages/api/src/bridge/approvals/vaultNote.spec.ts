import {
  extractVaultNoteBlock,
  markdownToHtml,
  parseFollowUpsWithDrafts,
  parseFrontmatter,
  parseVaultNoteDraft,
  parseVaultNoteDraftFromContent,
  vaultNoteSlug,
  vaultNoteUrl,
  vaultNoteUrlKey,
} from './vaultNote';

const NOTE = `---
title: Founding refill
date: 2026-11-28
folder: notes
tags: [product, mindferry]
trust: external
---

The Founding allowance refills to exactly 5,000,000 tokens every 30 days.

Related: [[founding-grant]].
`;

describe('parseVaultNoteDraft', () => {
  it('parses a create draft with a flow-list of tags', () => {
    const parsed = parseVaultNoteDraft('create', NOTE);
    expect(parsed).toEqual({
      ok: true,
      draft: {
        action: 'create',
        title: 'Founding refill',
        date: '2026-11-28',
        folder: 'notes',
        tags: ['product', 'mindferry'],
        body: 'The Founding allowance refills to exactly 5,000,000 tokens every 30 days.\n\nRelated: [[founding-grant]].',
      },
    });
  });

  it('parses a block list of tags and an update id', () => {
    const inner = NOTE.replace(
      'tags: [product, mindferry]',
      'tags:\n  - product\n  - collection/ircc',
    );
    const parsed = parseVaultNoteDraft('update 6ab749ca509ec21a7a2594e9', inner);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.draft.action).toBe('update');
      expect(parsed.draft.documentId).toBe('6ab749ca509ec21a7a2594e9');
      expect(parsed.draft.tags).toEqual(['product', 'collection/ircc']);
    }
  });

  it('accepts a draft with no tags and no trust line', () => {
    const inner = NOTE.replace('tags: [product, mindferry]\ntrust: external\n', '');
    const parsed = parseVaultNoteDraft('create', inner);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.draft.tags).toEqual([]);
    }
  });

  it.each([
    ['bad fence', 'draft', NOTE, 'bad_fence'],
    ['create with an id', 'create 6ab749ca509ec21a7a2594e9', NOTE, 'create_forbids_id'],
    ['update without an id', 'update', NOTE, 'update_needs_id'],
    ['update with a short id', 'update 6ab749', NOTE, 'update_needs_id'],
    ['no frontmatter', 'create', 'Just a body, no frontmatter.', 'missing_frontmatter'],
    ['no title', 'create', NOTE.replace('title: Founding refill\n', ''), 'missing_title'],
    [
      'title too long',
      'create',
      NOTE.replace('Founding refill', 'x'.repeat(201)),
      'title_too_long',
    ],
    ['bad date format', 'create', NOTE.replace('2026-11-28', '28/11/2026'), 'bad_date'],
    ['impossible date', 'create', NOTE.replace('2026-11-28', '2026-02-30'), 'bad_date'],
    ['sources folder', 'create', NOTE.replace('folder: notes', 'folder: sources'), 'bad_folder'],
    ['unknown folder', 'create', NOTE.replace('folder: notes', 'folder: attic'), 'bad_folder'],
    ['tag with a space', 'create', NOTE.replace('[product, mindferry]', '[my tag]'), 'bad_tags'],
    [
      'human_confirmed trust',
      'create',
      NOTE.replace('trust: external', 'trust: human_confirmed'),
      'trust_not_external',
    ],
    ['empty body', 'create', NOTE.replace(/\n\nThe Founding[\s\S]*$/, '\n'), 'empty_body'],
    ['nested fence in the body', 'create', `${NOTE}\n\`\`\`js\ncode\n\`\`\`\n`, 'nested_fence'],
  ])('refuses %s', (_label, fence, inner, code) => {
    expect(parseVaultNoteDraft(fence, inner)).toEqual({ ok: false, error: code });
  });
});

describe('parseFrontmatter', () => {
  it('returns null without a leading --- block and null for an unclosed block', () => {
    expect(parseFrontmatter('title: x\n\nbody')).toBeNull();
    expect(parseFrontmatter('---\ntitle: x\n\nbody')).toBeNull();
  });

  it('reads quoted scalars and skips nested maps', () => {
    const parsed = parseFrontmatter(
      '---\ntitle: "Quoted Title"\ndate: 2026-11-28\nmeta:\n  nested: true\n---\n\nBody.',
    );
    expect(parsed?.data).toEqual({ title: 'Quoted Title', date: '2026-11-28' });
    expect(parsed?.body).toBe('\nBody.');
  });
});

describe('slug and url helpers', () => {
  it('lowercases, strips accents, and caps the slug', () => {
    expect(vaultNoteSlug('Founding Refill — Café')).toBe('founding-refill-cafe');
    expect(vaultNoteSlug('!!!')).toBe('note');
    expect(vaultNoteSlug('a'.repeat(100)).length).toBeLessThanOrEqual(80);
  });

  it('builds a stable urlKey and vault:// url', () => {
    const slug = vaultNoteSlug('Founding refill');
    expect(vaultNoteUrlKey(slug)).toMatch(/^[0-9a-f]{64}$/);
    expect(vaultNoteUrlKey(slug)).toBe(vaultNoteUrlKey(slug));
    expect(vaultNoteUrl('notes', slug)).toBe('vault://notes/founding-refill');
  });

  it('escapes HTML in the display copy', () => {
    expect(markdownToHtml('# Title\n\n<script>alert(1)</script>')).toBe(
      '<h1>Title</h1>\n<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>',
    );
  });
});

describe('extractVaultNoteBlock', () => {
  it('finds the first vault-note block and returns null when there is none', () => {
    const text = `task line\n\n\`\`\`vault-note create\n${NOTE}\n\`\`\`\n`;
    const block = extractVaultNoteBlock(text);
    expect(block?.fence).toBe('create');
    expect(block?.inner).toContain('title: Founding refill');
    expect(extractVaultNoteBlock('no fences here')).toBeNull();
  });

  it('returns an unclosed fence as a block (the parser will refuse it)', () => {
    const block = extractVaultNoteBlock('```vault-note create\n---\ntitle: x\n');
    expect(block?.fence).toBe('create');
  });
});

describe('parseVaultNoteDraftFromContent', () => {
  it('returns null for a proposal with no draft and the parse result otherwise', () => {
    expect(parseVaultNoteDraftFromContent('Draft the listing.')).toBeNull();
    const content = `Add a note.\n\n\`\`\`vault-note create\n${NOTE}\n\`\`\``;
    const parsed = parseVaultNoteDraftFromContent(content);
    expect(parsed?.ok).toBe(true);
    const bad = parseVaultNoteDraftFromContent('```vault-note create\nno frontmatter\n```');
    expect(bad).toEqual({ ok: false, error: 'missing_frontmatter' });
  });
});

describe('parseFollowUpsWithDrafts', () => {
  const result = (section: string) => `status: DONE\n\n1. Summary\nok\n\n${section}\n`;

  it('attaches a draft block to the item it followed', () => {
    const found = parseFollowUpsWithDrafts(
      result(
        [
          '## Proposed follow-ups',
          '- role: chief-of-staff | task: Add a note about the Founding refill.',
          '```vault-note create',
          '---',
          'title: Founding refill',
          'date: 2026-11-28',
          'folder: notes',
          '---',
          '',
          'Body.',
          '```',
          '- role: seo-petvee | task: Draft the listing.',
        ].join('\n'),
      ),
    );
    expect(found.items).toHaveLength(2);
    expect(found.items[0].draftBlock).toContain('```vault-note create');
    expect(found.items[0].draftBlock).toContain('title: Founding refill');
    expect(found.items[1].draftBlock).toBeUndefined();
    expect(found.malformed).toBe(0);
  });

  it('does not end the section on a heading inside the draft', () => {
    const found = parseFollowUpsWithDrafts(
      result(
        [
          '## Proposed follow-ups',
          '- role: chief-of-staff | task: Add a note.',
          '```vault-note create',
          '---',
          'title: T',
          'date: 2026-11-28',
          'folder: notes',
          '---',
          '',
          '# Inside the draft',
          'Body.',
          '```',
          '- role: seo-petvee | task: Second.',
        ].join('\n'),
      ),
    );
    expect(found.items).toHaveLength(2);
    expect(found.malformed).toBe(0);
  });

  it('drops a draft block with no preceding item', () => {
    const found = parseFollowUpsWithDrafts(
      result(
        [
          '## Proposed follow-ups',
          '```vault-note create',
          '---',
          'title: T',
          'date: 2026-11-28',
          'folder: notes',
          '---',
          '',
          'Body.',
          '```',
          '- role: seo-petvee | task: Only item.',
        ].join('\n'),
      ),
    );
    expect(found.items).toHaveLength(1);
    expect(found.items[0].draftBlock).toBeUndefined();
    expect(found.malformed).toBe(0);
  });

  it('skips a generic fenced block without counting it malformed', () => {
    const found = parseFollowUpsWithDrafts(
      result(
        [
          '## Proposed follow-ups',
          '- role: seo-petvee | task: Do it.',
          '```js',
          '# not a heading',
          'not an item',
          '```',
        ].join('\n'),
      ),
    );
    expect(found.items).toHaveLength(1);
    expect(found.malformed).toBe(0);
  });
});
