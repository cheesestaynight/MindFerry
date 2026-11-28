// NoteReader wrapping the hub store (createHubMongoStore) plus the
// data-schemas hub methods it is built on. All access is scoped to the
// token owner's user id at call time; nothing here is a singleton.
import { createHubMongoStore } from '../hub/mcp/mongoStore';
import type { NoteReader, RawItem } from './types';

/* eslint-disable @typescript-eslint/no-explicit-any */

export interface HubMethodsSubset {
  getHubNote: (userId: string, id: string) => Promise<any>;
  getHubThread: (userId: string, id: string) => Promise<any>;
  listHubThreads: (userId: string, limit?: number, surface?: string) => Promise<any[]>;
  listHubNotes: (userId: string, threadId?: string, limit?: number) => Promise<any[]>;
  searchHubNotes: (userId: string, query: string, limit?: number) => Promise<any[]>;
  searchHubThreads: (args: { userId: string; params: Record<string, unknown> }) => Promise<any[]>;
  [key: string]: (...args: any[]) => Promise<any>;
}

function threadBody(thread: any): string {
  const messages: any[] = Array.isArray(thread?.messages) ? thread.messages : [];
  const parts: string[] = [];
  for (const m of messages) {
    const segments: any[] = Array.isArray(m?.segments) ? m.segments : [];
    const text = segments
      .filter((s) => s && typeof s.text === 'string')
      .map((s) => s.text as string)
      .join('');
    if (text) {
      parts.push(text);
    }
  }
  if (parts.length > 0) {
    return parts.join('\n\n');
  }
  return typeof thread?.searchText === 'string' ? thread.searchText : '';
}

function noteToRaw(note: any): RawItem {
  return {
    id: String(note.id),
    kind: 'note',
    title: typeof note.title === 'string' ? note.title : '',
    body: typeof note.text === 'string' ? note.text : '',
    source: typeof note.surface === 'string' && note.surface ? note.surface : 'note',
    createdAt: note.createdAt ? new Date(note.createdAt) : null,
    updatedAt: note.updatedAt ? new Date(note.updatedAt) : null,
  };
}

function threadToRaw(thread: any): RawItem {
  return {
    id: String(thread.id),
    kind: 'thread',
    title: typeof thread.title === 'string' ? thread.title : '',
    body: threadBody(thread),
    source: typeof thread.provider === 'string' ? thread.provider : 'thread',
    createdAt: thread.createdAt ? new Date(thread.createdAt) : null,
    updatedAt: thread.updatedAt ? new Date(thread.updatedAt) : null,
  };
}

/** v1.1 library items. Library data comes from the data-schemas library
 * methods (searchLibraryDocuments / getLibraryDocument /
 * listLibraryHighlights / listLibraryDocuments), when the methods object
 * passed to the reader provides them. Readers without those methods
 * simply return no library items. */
function libraryToDate(v: unknown): Date | null {
  return v ? new Date(v as string) : null;
}

function libraryDocumentToRaw(doc: any): RawItem | null {
  if (!doc?.id) return null;
  const body = typeof doc.text === 'string' && doc.text ? doc.text : doc.excerpt ?? '';
  return { id: String(doc.id), kind: 'document', title: doc.title ?? '', body, source: 'library', createdAt: libraryToDate(doc.createdAt), updatedAt: libraryToDate(doc.updatedAt) };
}

function libraryNoteToRaw(doc: any): RawItem | null {
  if (!doc?.id || typeof doc.note !== 'string' || !doc.note.trim()) return null;
  return { id: String(doc.id) + ':note', kind: 'note', title: doc.title ?? '', body: doc.note.trim(), source: 'library', createdAt: libraryToDate(doc.createdAt), updatedAt: libraryToDate(doc.updatedAt) };
}

function libraryHighlightToRaw(hl: any, docTitle?: string): RawItem | null {
  if (!hl?.id) return null;
  const text = typeof hl.anchor?.exact === 'string' ? hl.anchor.exact : '';
  if (!text) return null;
  const body = typeof hl.note === 'string' && hl.note.trim() ? text + String.fromCharCode(10, 10) + 'Note: ' + hl.note.trim() : text;
  return { id: String(hl.id), kind: 'highlight', title: docTitle ?? 'Highlight', body, source: 'library', createdAt: libraryToDate(hl.createdAt), updatedAt: libraryToDate(hl.updatedAt) };
}

function matchesQuery(text: string, query: string): boolean {
  const tokens = query.toLowerCase().split(/\s+/).filter(Boolean);
  const hay = text.toLowerCase();
  return tokens.every((t) => hay.includes(t));
}

async function librarySearch(methods: HubMethodsSubset, ownerId: string, query: string, limit: number): Promise<RawItem[]> {
  const out: RawItem[] = [];
  const seen = new Set<string>();
  const push = (r: RawItem | null) => { if (r && !seen.has(r.id)) { seen.add(r.id); out.push(r); } };
  if (typeof methods.searchLibraryDocuments === 'function') {
    const docs = await methods.searchLibraryDocuments(ownerId, query, limit);
    for (const doc of docs ?? []) { push(libraryDocumentToRaw(doc)); if (matchesQuery((doc.note ?? '') + ' ' + (doc.title ?? ''), query)) push(libraryNoteToRaw(doc)); }
  }
  if (typeof methods.listLibraryDocuments === 'function') {
    const docs = await methods.listLibraryDocuments(ownerId, { limit: 500 });
    const titles = new Map<string, string>();
    for (const doc of docs ?? []) { titles.set(String(doc.id), doc.title ?? ''); if (matchesQuery((doc.note ?? '') + ' ' + (doc.title ?? ''), query)) push(libraryNoteToRaw(doc)); }
    if (typeof methods.listLibraryHighlights === 'function') {
      const hls = await methods.listLibraryHighlights(ownerId);
      for (const hl of hls ?? []) {
        const title = titles.get(String(hl.documentId)) ?? '';
        if (matchesQuery((hl.anchor?.exact ?? '') + ' ' + (hl.note ?? '') + ' ' + title, query)) push(libraryHighlightToRaw(hl, title || undefined));
      }
    }
  } else if (typeof methods.listLibraryHighlights === 'function') {
    const hls = await methods.listLibraryHighlights(ownerId);
    for (const hl of hls ?? []) {
      if (matchesQuery((hl.anchor?.exact ?? '') + ' ' + (hl.note ?? ''), query)) push(libraryHighlightToRaw(hl));
    }
  }
  return out;
}

async function libraryGet(methods: HubMethodsSubset, ownerId: string, id: string): Promise<RawItem | null> {
  if (typeof methods.getLibraryDocument !== 'function') return null;
  if (id.endsWith(':note')) {
    const doc = await methods.getLibraryDocument(ownerId, id.slice(0, -5));
    return doc ? libraryNoteToRaw(doc) : null;
  }
  const doc = await methods.getLibraryDocument(ownerId, id);
  if (doc) return libraryDocumentToRaw(doc);
  if (typeof methods.listLibraryHighlights === 'function') {
    const hls = await methods.listLibraryHighlights(ownerId);
    const hl = (hls ?? []).find((h: any) => String(h.id) === id);
    if (hl) {
      const parent = await methods.getLibraryDocument(ownerId, String(hl.documentId));
      return libraryHighlightToRaw(hl, parent?.title);
    }
  }
  return null;
}

async function libraryListAll(methods: HubMethodsSubset, ownerId: string): Promise<RawItem[]> {
  const out: RawItem[] = [];
  const titles = new Map<string, string>();
  if (typeof methods.listLibraryDocuments === 'function') {
    const docs = await methods.listLibraryDocuments(ownerId, { limit: 500 });
    for (const doc of docs ?? []) {
      titles.set(String(doc.id), doc.title ?? '');
      const raw = libraryDocumentToRaw(doc); if (raw) out.push(raw);
      const note = libraryNoteToRaw(doc); if (note) out.push(note);
    }
  }
  if (typeof methods.listLibraryHighlights === 'function') {
    const hls = await methods.listLibraryHighlights(ownerId);
    for (const hl of hls ?? []) {
      const raw = libraryHighlightToRaw(hl, titles.get(String(hl.documentId)) || undefined);
      if (raw) out.push(raw);
    }
  }
  return out;
}

/** Build a NoteReader for one owner from the data-schemas hub methods. */
export function createHubNoteReader(methods: HubMethodsSubset): NoteReader {
  return {
    async search(ownerId, query, limit) {
      // Reuse the hub's existing search engine (MongoHubStore).
      const store = createHubMongoStore({ methods: methods as never, userId: ownerId });
      const [notes, threads] = await Promise.all([
        store.searchNotes(query, limit),
        store.searchThreads({ query, limit, snippetLength: 300 }),
      ]);
      const out: RawItem[] = [];
      for (const n of notes as any[]) {
        out.push(noteToRaw(n));
      }
      for (const t of threads as any[]) {
        const raw = threadToRaw(t);
        // Search summaries carry a snippet, not full messages; keep it as body.
        if (typeof (t as any).snippet === 'string' && (t as any).snippet) {
          raw.body = (t as any).snippet;
        }
        out.push(raw);
      }
      out.push(...(await librarySearch(methods, ownerId, query, limit)));
      return out;
    },
    async get(ownerId, id) {
      const note = await methods.getHubNote(ownerId, id);
      if (note) {
        return noteToRaw(note);
      }
      const thread = await methods.getHubThread(ownerId, id);
      if (thread) {
        return threadToRaw(thread);
      }
      const lib = await libraryGet(methods, ownerId, id);
      if (lib) return lib;
      return null;
    },
    async listAll(ownerId) {
      const threads = await methods.listHubThreads(ownerId, 5000);
      const out: RawItem[] = [];
      for (const t of threads) {
        out.push(threadToRaw(t));
      }
    // Hub notes are mostly standalone (threadId unset); fetch ALL notes for
    // the owner instead of only the notes attached to a thread, otherwise
    // standalone notes are never counted or scanned.
    const notes = await methods.listHubNotes(ownerId, undefined, 5000);
    for (const n of notes) {
      out.push(noteToRaw(n));
    }
      out.push(...(await libraryListAll(methods, ownerId)));
      return out;
    },
  };
}
