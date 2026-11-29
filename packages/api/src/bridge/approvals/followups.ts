/**
 * Reads the follow-up tasks an agent suggests at the end of its result. The format is strict on
 * purpose: one optional section, a few one-line items, and anything else is plain text that makes
 * nothing. An item is only a suggestion; nothing runs until a person approves it.
 *
 *   ## Proposed follow-ups
 *   - role: seo-strategist-petvee | task: Draft the Google Play short description.
 *
 * A fenced block after an item is skipped as a unit: it carries a vault-note draft (see
 * vaultNote.ts), so `# ` lines and item-like lines inside it never end the section or count as
 * malformed. A ```vault-note block attaches to the most recent preceding item.
 */

export const MAX_FOLLOW_UPS = 5;

export interface FollowUpItem {
  /** Position among the items found, from 0. Part of the proposal's dedupe key. */
  index: number;
  role: string;
  task: string;
}

export interface FollowUps {
  items: FollowUpItem[];
  /** Lines inside the section that are not an item. They are ignored. */
  malformed: number;
  /** Items past the limit. They are ignored. */
  overflow: number;
}

export interface FollowUpScan extends FollowUps {
  /** Fenced vault-note blocks, keyed by the item index they followed. */
  drafts: Map<number, string>;
}

const HEADING = /^\s{0,3}#{1,6}\s*proposed follow-ups\s*:?\s*$/i;
const ANY_HEADING = /^\s{0,3}#{1,6}\s/;
const ITEM = /^\s*(?:[-*]|\d{1,2}[.)])\s*role:\s*([a-z0-9][a-z0-9-]{0,79})\s*\|\s*task:\s*(\S.*)$/i;
const FENCE_OPEN = /^\s*```(\S.*)?$/;
const FENCE_CLOSE = /^\s*```\s*$/;
const VAULT_NOTE_FENCE = /^vault-note(?:\s+.*)?$/;

/**
 * Reads the follow-ups section of an agent result. The section ends at the next heading. A
 * fenced block (``` ... ```) is skipped as a unit: `# ` lines and item-like lines inside a draft
 * never end the section or count as malformed, and a ```vault-note block attaches to the most
 * recent preceding item. A vault-note block with no preceding item is dropped.
 */
export function scanFollowUps(text: string, max: number = MAX_FOLLOW_UPS): FollowUpScan {
  const lines = String(text || '')
    .normalize('NFC')
    .split('\n');
  const start = lines.findIndex((line) => HEADING.test(line));
  const found: FollowUpScan = { items: [], malformed: 0, overflow: 0, drafts: new Map() };
  if (start === -1) {
    return found;
  }
  let currentIndex = -1;
  let fence: { info: string; lines: string[] } | null = null;
  for (let i = start + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (fence) {
      if (FENCE_CLOSE.test(line.trim())) {
        if (
          VAULT_NOTE_FENCE.test(fence.info) &&
          currentIndex >= 0 &&
          !found.drafts.has(currentIndex)
        ) {
          found.drafts.set(currentIndex, ['```' + fence.info, ...fence.lines, '```'].join('\n'));
        }
        fence = null;
      } else {
        fence.lines.push(line);
      }
      continue;
    }
    const fenceOpen = FENCE_OPEN.exec(line.trim());
    if (fenceOpen) {
      fence = { info: (fenceOpen[1] ?? '').trim(), lines: [] };
      continue;
    }
    if (ANY_HEADING.test(line)) {
      break;
    }
    if (line.trim().length === 0) {
      continue;
    }
    const match = ITEM.exec(line);
    if (!match) {
      found.malformed += 1;
      continue;
    }
    if (found.items.length >= max) {
      found.overflow += 1;
      continue;
    }
    currentIndex = found.items.length;
    found.items.push({
      index: currentIndex,
      role: match[1].toLowerCase(),
      task: match[2].replace(/\s+/g, ' ').trim(),
    });
  }
  return found;
}

export function parseFollowUps(text: string, max: number = MAX_FOLLOW_UPS): FollowUps {
  const { items, malformed, overflow } = scanFollowUps(text, max);
  return { items, malformed, overflow };
}
