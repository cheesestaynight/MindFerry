/**
 * Vault notes (Obsidian model, step 3): the draft an agent proposes for the Library, carried
 * inside a bridge proposal, and applied by the server only after Vincent approves it.
 *
 * Carriage: the agent's task result carries a `## Proposed follow-ups` item whose task is one
 * line, followed directly by a fenced block:
 *
 *   - role: vault-notes | task: Add a note about the Founding refill.
 *   ```vault-note create
 *   ---
 *   title: Founding refill
 *   date: 2026-11-28
 *   folder: notes
 *   tags: [product, mindferry]
 *   trust: external
 *   ---
 *   The Founding allowance refills to exactly 5,000,000 tokens every 30 days.
 *   ```
 *
 * The fence info is `vault-note create` or `vault-note update <24-hex document id>`. The proposal
 * content stored is the one-line task, a blank line, and the fenced block verbatim, so the
 * /bridge UI shows exactly what approval would apply and the proposal hash binds it.
 *
 * Nothing here writes the Library. The applier (`apply.ts`) is the only writer, and it parses the
 * draft from the STORED proposal content only, never from free-form agent input at apply time.
 * The Library MCP tools stay read-only; there is no agent-callable write tool.
 */
import { createHash } from 'node:crypto';
import type { FollowUpItem, FollowUps } from './followups';
import { scanFollowUps } from './followups';

/** The folders a proposed note may land in. `sources` is never a target: sources are read-only. */
export const VAULT_NOTE_FOLDERS = ['inbox', 'notes', 'maps', 'projects'] as const;
export type VaultNoteFolder = (typeof VAULT_NOTE_FOLDERS)[number];

export const VAULT_NOTE_MAX_TITLE_CHARS = 200;
export const VAULT_NOTE_MAX_TAGS = 20;
export const VAULT_NOTE_MAX_SLUG_CHARS = 80;

/** Why a draft block fails validation. The import skip reason is the single `invalid_draft`; the
 *  code is what the applier returns as its cause and what tests assert on. */
export type VaultNoteDraftErrorCode =
  | 'missing_fence'
  | 'bad_fence'
  | 'create_forbids_id'
  | 'update_needs_id'
  | 'missing_frontmatter'
  | 'missing_title'
  | 'title_too_long'
  | 'bad_date'
  | 'bad_folder'
  | 'bad_tags'
  | 'trust_not_external'
  | 'empty_body'
  | 'nested_fence';

export interface VaultNoteDraft {
  action: 'create' | 'update';
  /** Present only for an update: the Library document the draft edits. */
  documentId?: string;
  title: string;
  /** The note's own date, YYYY-MM-DD. */
  date: string;
  folder: VaultNoteFolder;
  tags: string[];
  /** The note body as Markdown, frontmatter stripped, `[[links]]` intact. */
  body: string;
}

export type VaultNoteDraftResult =
  | { ok: true; draft: VaultNoteDraft }
  | { ok: false; error: VaultNoteDraftErrorCode };

export interface FollowUpDraftItem extends FollowUpItem {
  /** The raw fenced vault-note block that followed this item, if any. */
  draftBlock?: string;
}

export interface FollowUpsWithDrafts extends FollowUps {
  items: FollowUpDraftItem[];
}

/** A fenced block found in text: the fence line and the lines between the fences. */
export interface VaultNoteBlock {
  /** The opening fence line, e.g. `vault-note create` (without the backticks). */
  fence: string;
  /** The lines between the opening and closing fences. */
  inner: string;
}

const FENCE_OPEN = /^```vault-note(?:\s+(.*))?$/;
const FENCE_CLOSE = /^```\s*$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TAG_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const COLLECTION_TAG_RE = /^collection\/[a-z0-9]+(-[a-z0-9]+)*$/;
const DOC_ID_RE = /^[0-9a-f]{24}$/;

export function sha256Hex(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

/**
 * Lowercase slug: non-alphanumeric runs become one "-", ends trimmed, capped. Mirrors the
 * export script's slugify, so a note's URL and its export filename agree.
 */
export function vaultNoteSlug(title: string): string {
  const slug = String(title || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, VAULT_NOTE_MAX_SLUG_CHARS)
    .replace(/-+$/, '');
  return slug.length > 0 ? slug : 'note';
}

/** The dedupe key for a note created from this title. */
export function vaultNoteUrlKey(slug: string): string {
  return sha256Hex(`vault-note:${slug}`);
}

/** The stored URL for a note: a `vault://` pseudo-URL, like the Notion import's `notion://`. */
export function vaultNoteUrl(folder: VaultNoteFolder, slug: string): string {
  return `vault://${folder}/${slug}`;
}

/** Word count. Same formula as the brief's countWords (kept local so this module stays light). */
export function countWords(text: string): number {
  return String(text || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean).length;
}

/** Reading minutes, same as the Notion import: 200 words a minute, at least one. */
export function readingMinutes(words: number): number {
  return Math.max(1, Math.round(words / 200));
}

function escapeHtml(text: string): string {
  return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * Minimal, safe Markdown-to-HTML for the stored display copy: headings become h-tags,
 * blank-line-separated blocks become paragraphs. Mirrors the Notion import's version. The `text`
 * field keeps the full Markdown verbatim (that is what Ask and search use).
 */
export function markdownToHtml(text: string): string {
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

/**
 * Finds the first ```vault-note block in text. Returns null when there is none, so callers can
 * tell "not a vault proposal" from "a vault proposal with a bad draft".
 */
export function extractVaultNoteBlock(text: string): VaultNoteBlock | null {
  const lines = String(text || '').split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const open = FENCE_OPEN.exec(lines[i].trim());
    if (!open) {
      continue;
    }
    const inner: string[] = [];
    for (let j = i + 1; j < lines.length; j += 1) {
      if (FENCE_CLOSE.test(lines[j].trim())) {
        return { fence: (open[1] ?? '').trim(), inner: inner.join('\n') };
      }
      inner.push(lines[j]);
    }
    // The fence never closed: the block is unusable, and there is nothing after it to scan.
    return { fence: (open[1] ?? '').trim(), inner: inner.join('\n') };
  }
  return null;
}

/** A valid calendar date in YYYY-MM-DD form (rejects 2026-02-30, which Date would roll over). */
function isValidDate(value: string): boolean {
  if (!DATE_RE.test(value)) {
    return false;
  }
  const [year, month, day] = value.split('-').map(Number);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return (
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === day
  );
}

/**
 * The tolerant frontmatter parser, in the subset the Notion import writes: a leading `---`
 * block of top-level `key: value` lines, plain/quoted scalars, flow lists `[a, b]`, and block
 * lists (`- a` under an empty value). Nested maps are skipped. Returns null when the text has no
 * frontmatter block at all; otherwise the data and the body after the block.
 */
export function parseFrontmatter(
  text: string,
): { data: Record<string, unknown>; body: string } | null {
  const raw = String(text || '');
  if (!raw.startsWith('---\n') && !raw.startsWith('---\r\n')) {
    return null;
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
    return null;
  }
  const data: Record<string, unknown> = {};
  const fm = lines.slice(1, end);
  for (let i = 0; i < fm.length; i += 1) {
    const line = fm[i];
    if (/^\s/.test(line) || line.trim() === '') {
      continue;
    }
    const match = /^([^:\s][^:]*):\s*(.*)$/.exec(line);
    if (!match) {
      continue;
    }
    const key = match[1].trim();
    const value = match[2].trim();
    if (value === '') {
      // A block list: `- a` lines until the next top-level key.
      const items: string[] = [];
      let j = i + 1;
      while (j < fm.length) {
        const item = /^-\s+(.+)$/.exec(fm[j].trim());
        if (!item) {
          break;
        }
        items.push(unquote(item[1].trim()));
        j += 1;
      }
      if (items.length > 0) {
        data[key] = items;
        i = j - 1;
      }
      continue;
    }
    if (value.startsWith('[') && value.endsWith(']')) {
      data[key] = value
        .slice(1, -1)
        .split(',')
        .map((item) => unquote(item.trim()))
        .filter((item) => item.length > 0);
      continue;
    }
    data[key] = unquote(value);
  }
  return { data, body: lines.slice(end + 1).join('\n') };
}

function unquote(value: string): string {
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    return value.slice(1, -1);
  }
  return value;
}

function asString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function asStringList(value: unknown): string[] | null {
  if (Array.isArray(value) && value.every((item) => typeof item === 'string')) {
    return value as string[];
  }
  if (typeof value === 'string') {
    return value
      .split(',')
      .map((item) => item.trim())
      .filter((item) => item.length > 0);
  }
  return null;
}

/**
 * Parses and validates one fenced draft. `fence` is the opening fence's info string
 * (`create` or `update <id>`); `inner` is the note Markdown between the fences.
 */
export function parseVaultNoteDraft(fence: string, inner: string): VaultNoteDraftResult {
  const fenceMatch = /^(create|update)(?:\s+(\S+))?\s*$/.exec(String(fence || '').trim());
  if (!fenceMatch) {
    return { ok: false, error: 'bad_fence' };
  }
  const action = fenceMatch[1] as 'create' | 'update';
  const documentId = fenceMatch[2];
  if (action === 'create' && documentId) {
    return { ok: false, error: 'create_forbids_id' };
  }
  if (action === 'update' && !documentId) {
    return { ok: false, error: 'update_needs_id' };
  }
  if (action === 'update' && !DOC_ID_RE.test(documentId ?? '')) {
    return { ok: false, error: 'update_needs_id' };
  }

  const parsed = parseFrontmatter(inner);
  if (!parsed) {
    return { ok: false, error: 'missing_frontmatter' };
  }
  const { data } = parsed;
  const body = parsed.body.trim();

  const title = asString(data.title)?.trim() ?? '';
  if (title.length === 0) {
    return { ok: false, error: 'missing_title' };
  }
  if (title.length > VAULT_NOTE_MAX_TITLE_CHARS) {
    return { ok: false, error: 'title_too_long' };
  }

  const date = asString(data.date)?.trim() ?? '';
  if (!isValidDate(date)) {
    return { ok: false, error: 'bad_date' };
  }

  const folder = asString(data.folder)?.trim() ?? '';
  if (!(VAULT_NOTE_FOLDERS as readonly string[]).includes(folder)) {
    return { ok: false, error: 'bad_folder' };
  }

  const rawTags = asStringList(data.tags) ?? [];
  const tags = [...new Set(rawTags.map((tag) => tag.trim().toLowerCase()))];
  if (
    tags.length > VAULT_NOTE_MAX_TAGS ||
    tags.some((tag) => !TAG_RE.test(tag) && !COLLECTION_TAG_RE.test(tag))
  ) {
    return { ok: false, error: 'bad_tags' };
  }

  const trust = asString(data.trust)?.trim();
  if (trust !== undefined && trust !== 'external') {
    // Only Vincent ever marks a note human_confirmed, in the vault itself. An agent draft that
    // claims it is refused rather than silently downgraded.
    return { ok: false, error: 'trust_not_external' };
  }

  if (body.length === 0) {
    return { ok: false, error: 'empty_body' };
  }
  if (body.includes('```')) {
    return { ok: false, error: 'nested_fence' };
  }

  return {
    ok: true,
    draft: {
      action,
      ...(documentId ? { documentId } : {}),
      title,
      date,
      folder: folder as VaultNoteFolder,
      tags,
      body,
    },
  };
}

/**
 * Parses the vault-note draft carried in a stored proposal's content, if any. Returns null when
 * the content carries no vault-note block at all; otherwise the parse result, valid or not.
 */
export function parseVaultNoteDraftFromContent(content: string): VaultNoteDraftResult | null {
  const block = extractVaultNoteBlock(content);
  if (!block) {
    return null;
  }
  return parseVaultNoteDraft(block.fence, block.inner);
}

/**
 * The follow-ups section with any fenced vault-note block attached to the item it followed.
 * The scanner is fence-aware: `# ` lines and item-like lines inside a draft never end the
 * section or count as malformed, and a draft block attaches to the most recent preceding item.
 * A block with no preceding item is dropped (it names no role to carry it).
 */
export function parseFollowUpsWithDrafts(text: string): FollowUpsWithDrafts {
  const scanned = scanFollowUps(text);
  const items: FollowUpDraftItem[] = scanned.items.map((item) => ({ ...item }));
  for (const [itemIndex, block] of scanned.drafts) {
    const item = items[itemIndex];
    if (item) {
      item.draftBlock = block;
    }
  }
  return { items, malformed: scanned.malformed, overflow: scanned.overflow };
}
