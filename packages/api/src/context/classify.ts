// Deterministic classification for L3 v1. No LLM, no network, no I/O.
import type { ContextKind, ContextTrust, RawItem } from './types';

const PROJECT_TITLE_RE = /^\[([^\]]+)\] (\d{4}-\d{2}-\d{2}): (.+)$/;
const LOBBY_ONE_RE = /LobbyOne #\d+/;
const STATUS_RE = /^Status:\s*(.+?)\s*$/m;
const REVIEWED_RE = /^Reviewed(?:-at)?:\s*(.+?)\s*$/m;
const WIKI_LINK_RE = /\[\[([^\]]+)\]\]/g;
const TAG_RE = /(?:^|\s)#([A-Za-z0-9][A-Za-z0-9_-]*)/g;

export function parseProject(title: string): string {
  const m = PROJECT_TITLE_RE.exec(title.trim());
  return m ? m[1].trim().toLowerCase() : '_unfiled';
}

export function parseStatus(body: string): string | null {
  const m = STATUS_RE.exec(body);
  return m ? m[1].trim() : null;
}

export function parseReviewedAt(body: string): string | null {
  const m = REVIEWED_RE.exec(body);
  if (!m) {
    return null;
  }
  const d = new Date(m[1].trim());
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export function isHumanConfirmed(body: string): boolean {
  const m = STATUS_RE.exec(body);
  return !!m && m[1].trim().toLowerCase() === 'human-confirmed';
}

/**
 * Trust classification (deterministic):
 * - LobbyOne #<n> in title, or source is LobbyOne -> customer
 * - a `Status: human-confirmed` line -> human_confirmed
 * - library documents (v1.1: source 'library') -> external
 * - (v1.1) highlights and personal notes on library documents are
 *   human_confirmed by origin; the Status line above is kept only for
 *   hub notes, for backward compatibility.
 * - everything else -> agent
 */
export function classifyTrust(item: RawItem): ContextTrust {
  if (item.kind === 'highlight') return 'human_confirmed';
  if (item.kind === 'note' && item.source.toLowerCase() === 'library') return 'human_confirmed';
  if (LOBBY_ONE_RE.test(item.title) || item.source.toLowerCase() === 'lobbyone') {
    return 'customer';
  }
  if (isHumanConfirmed(item.body)) {
    return 'human_confirmed';
  }
  if (item.source.toLowerCase() === 'library') {
    return 'external';
  }
  return 'agent';
}

/** The human-facing part of a project title, e.g. "Broker follow-up". */
/** Library items have no '[Project]' title; they are always 'library' (v1.1). */
export function classifyProject(item: RawItem): string {
  if (item.source.toLowerCase() === 'library') return 'library';
  return parseProject(item.title);
}

export function displayTitle(title: string): string {
  const m = PROJECT_TITLE_RE.exec(title.trim());
  return m ? m[3].trim() : title.trim();
}

export function normalizeTitle(title: string): string {
  return title.trim().toLowerCase().replace(/\s+/g, ' ');
}

export function extractWikiLinks(body: string): string[] {
  const out: string[] = [];
  let m: RegExpExecArray | null;
  WIKI_LINK_RE.lastIndex = 0;
  while ((m = WIKI_LINK_RE.exec(body)) !== null) {
    out.push(m[1].trim());
  }
  return out;
}

export function extractTags(text: string): string[] {
  const out = new Set<string>();
  let m: RegExpExecArray | null;
  TAG_RE.lastIndex = 0;
  while ((m = TAG_RE.exec(text)) !== null) {
    out.add(m[1].toLowerCase());
  }
  return [...out];
}

export function snippetFor(body: string, chars: number): string {
  const flat = body.replace(/\s+/g, ' ').trim();
  return flat.length > chars ? flat.slice(0, chars) : flat;
}

export function toIso(d: Date | null | undefined): string | null {
  return d ? new Date(d).toISOString() : null;
}

export function kindLabel(kind: ContextKind): string {
  return kind;
}
