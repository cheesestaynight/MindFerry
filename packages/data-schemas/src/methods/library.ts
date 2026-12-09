import { Types } from 'mongoose';
import { createHash, randomBytes } from 'crypto';
import type { Model } from 'mongoose';
import type {
  AdminLibraryBrief,
  AdminLibraryBriefDetail,
  AdminLibraryBriefListPage,
  AdminLibraryBriefListQuery,
  AdminLibraryDocument,
  AdminLibraryDocumentDeleteInfo,
  AdminLibraryDocumentDetail,
  AdminLibraryDocumentListPage,
  AdminLibraryDocumentListQuery,
  AdminLibraryShareDeleteInfo,
  AdminLibraryShareListPage,
  AdminLibraryShareRow,
  IUser,
  LibraryAnchorRecord,
  LibraryBookInput,
  LibraryBriefInput,
  LibraryBriefRecord,
  LibraryDataDeleteResult,
  LibraryDocumentInput,
  LibraryDocumentPatch,
  LibraryDocumentRecord,
  LibraryDocumentSaveResult,
  LibraryDocumentSummary,
  LibraryFolderCreateResult,
  LibraryFolderRecord,
  LibraryFolderRenameResult,
  LibraryManualBookInput,
  LibraryManualSessionInput,
  LibraryReadingDay,
  LibraryReadingStats,
  LibrarySessionInput,
  LibrarySessionRecord,
  LibrarySessionSummary,
  LibraryShareRecord,
  LibraryShareTarget,
  LibraryViewCreateResult,
  LibraryViewFilter,
  LibraryViewRecord,
  LibraryViewRenameResult,
  LibraryFeedAddResult,
  LibraryFeedInput,
  LibraryFeedRecord,
  LibraryInboxInfo,
  LibraryInboxOwner,
  LibraryFeedRefreshRecord,
  LibraryFeedState,
  LibraryHighlightInput,
  LibraryHighlightPatch,
  LibraryHighlightRecord,
  LibraryImageMediaType,
  LibraryListQuery,
  LibraryProgressRecord,
  LibraryReanchor,
  LibraryResourceInput,
  LibraryResourceRecord,
  LibrarySortValue,
  LibraryUnitRecord,
  LibraryUnitSummary,
  LibraryUnitTextInput,
  LibraryUnitTextResult,
} from '~/types';
import type { ILibraryHighlight } from '~/schema/libraryHighlight';
import type { ILibraryDocument } from '~/schema/libraryDocument';
import type { ILibraryProgress } from '~/schema/libraryProgress';
import type { ILibraryResource } from '~/schema/libraryResource';
import type { ILibrarySession } from '~/schema/librarySession';
import type { ILibrarySource } from '~/schema/librarySource';
import type { ILibraryFolder } from '~/schema/libraryFolder';
import type { ILibraryBrief } from '~/schema/libraryBrief';
import type { ILibraryShare } from '~/schema/libraryShare';
import type { ILibraryInbox } from '~/schema/libraryInbox';
import type { ILibraryView } from '~/schema/libraryView';
import type { ILibraryUnit } from '~/schema/libraryUnit';
import type { ILibraryFeed } from '~/schema/libraryFeed';
import { LIBRARY_SOURCE_CHUNK_BYTES } from '~/schema/librarySource';
import { tenantSafeBulkWrite } from '~/utils/tenantBulkWrite';
import { runAsSystem } from '~/config/tenantContext';
import logger from '~/config/winston';

export interface LibraryMethods {
  /** Upserts by `urlKey`: saving a page again refreshes its content but keeps its place and tags. */
  saveLibraryDocument: (
    userId: string,
    input: LibraryDocumentInput,
  ) => Promise<LibraryDocumentSaveResult>;
  /**
   * Saves an EPUB or PDF: the document row plus its units. A book whose `urlKey` is already stored
   * has its units replaced only when its content hash changed.
   */
  saveLibraryBook: (userId: string, input: LibraryBookInput) => Promise<LibraryDocumentSaveResult>;
  getLibraryDocument: (userId: string, id: string) => Promise<LibraryDocumentRecord | null>;
  /**
   * A document by its dedupe key. `null` when the person has no document with that key. Used to
   * tell a new note that would collide with an existing one from one that is genuinely new.
   */
  getLibraryDocumentByUrlKey: (
    userId: string,
    urlKey: string,
  ) => Promise<LibraryDocumentSummary | null>;
  /**
   * Keeps one small picture for an article, to show beside it in a list. `false` when the document is
   * not the user's own. An EPUB's cover is stored with the book and is not set here.
   */
  setLibraryThumbnail: (
    userId: string,
    documentId: string,
    image: { mediaType: LibraryImageMediaType; bytes: Uint8Array },
  ) => Promise<boolean>;
  /** One image of a book. `null` when the path is not one of the user's own book's images. */
  getLibraryResource: (
    userId: string,
    documentId: string,
    path: string,
  ) => Promise<LibraryResourceRecord | null>;
  /**
   * Keeps the original file of a PDF the user saved, replacing any earlier copy. `false` when the
   * document is not the user's PDF.
   */
  saveLibrarySource: (userId: string, documentId: string, bytes: Uint8Array) => Promise<boolean>;
  /** The stored original of a PDF. `null` when the user has none for that document. */
  getLibrarySource: (userId: string, documentId: string) => Promise<Buffer | null>;
  /** Drops the stored original, keeping the text and highlights. `false` when there was none. */
  deleteLibrarySource: (userId: string, documentId: string) => Promise<boolean>;
  /**
   * Fills in the text of a PDF page that had none (a scanned page, read by OCR). A page that already
   * has `minChars` or more characters is left alone (`has_text`), so this can never replace text a
   * person may have highlighted. The document's search text, size and `needsOcr` are brought up to date.
   */
  saveLibraryUnitText: (
    userId: string,
    documentId: string,
    index: number,
    input: LibraryUnitTextInput,
    minChars: number,
  ) => Promise<LibraryUnitTextResult>;
  /** The listing entries (no text) of the given documents that belong to the user, in no set order. */
  listLibraryDocumentsByIds: (userId: string, ids: string[]) => Promise<LibraryDocumentSummary[]>;
  /** Creates a folder; one with the same name (ignoring case) is returned as it is. */
  createLibraryFolder: (
    userId: string,
    name: string,
    maxFolders: number,
  ) => Promise<LibraryFolderCreateResult>;
  listLibraryFolders: (userId: string) => Promise<LibraryFolderRecord[]>;
  renameLibraryFolder: (
    userId: string,
    id: string,
    name: string,
  ) => Promise<LibraryFolderRenameResult>;
  /** Saves the list's filters under a name; one with the same name (ignoring case) is not replaced. */
  createLibraryView: (
    userId: string,
    name: string,
    filter: LibraryViewFilter,
    maxViews: number,
  ) => Promise<LibraryViewCreateResult>;
  listLibraryViews: (userId: string) => Promise<LibraryViewRecord[]>;
  renameLibraryView: (userId: string, id: string, name: string) => Promise<LibraryViewRenameResult>;
  /** `false` when it is not the user's. */
  deleteLibraryView: (userId: string, id: string) => Promise<boolean>;
  /** Deletes the folder only: its documents stay, now in no folder. `false` when it is not the user's. */
  deleteLibraryFolder: (userId: string, id: string) => Promise<boolean>;
  /** Chapter or page titles and sizes, in order, without their text. */
  listLibraryUnits: (userId: string, documentId: string) => Promise<LibraryUnitSummary[]>;
  getLibraryUnit: (
    userId: string,
    documentId: string,
    index: number,
  ) => Promise<LibraryUnitRecord | null>;
  listLibraryDocuments: (
    userId: string,
    query: LibraryListQuery,
  ) => Promise<LibraryDocumentSummary[]>;
  /**
   * Best text match first. A blank query matches nothing.
   * When options.minWordCount is set, only documents with at least
   * that many words are returned. Ask retrieval sets it to
   * the Ask minimum so title-only documents are never cited;
   * the library search leaves it unset.
   */
  searchLibraryDocuments: (
    userId: string,
    query: string,
    limit?: number,
    options?: { minWordCount?: number },
  ) => Promise<LibraryDocumentSummary[]>;
  /** How many documents the person has saved. */
  countLibraryDocuments: (userId: string) => Promise<number>;
  updateLibraryDocument: (
    userId: string,
    id: string,
    patch: LibraryDocumentPatch,
  ) => Promise<LibraryDocumentSummary | null>;
  /** Also removes the document's highlights and reading progress. `false` when it is not the user's. */
  deleteLibraryDocument: (userId: string, id: string) => Promise<boolean>;
  /** `null` when the document is not the user's, so a highlight never attaches to someone else's page. */
  createLibraryHighlight: (
    userId: string,
    input: LibraryHighlightInput,
  ) => Promise<LibraryHighlightRecord | null>;
  listLibraryHighlights: (
    userId: string,
    documentId?: string,
    limit?: number,
  ) => Promise<LibraryHighlightRecord[]>;
  updateLibraryHighlight: (
    userId: string,
    id: string,
    patch: LibraryHighlightPatch,
  ) => Promise<LibraryHighlightRecord | null>;
  deleteLibraryHighlight: (userId: string, id: string) => Promise<boolean>;
  /**
   * Highlights for the daily review: placed ones the person has not muted and not seen since `since`,
   * least recently reviewed first (never reviewed first of all), then newest.
   */
  listLibraryReviewHighlights: (
    userId: string,
    since: Date,
    limit: number,
  ) => Promise<LibraryHighlightRecord[]>;
  /** How many highlights the person has been through in the review since `since`. */
  countLibraryReviewedSince: (userId: string, since: Date) => Promise<number>;
  /** Records that the review showed a highlight; `mute` also keeps it out of later reviews. */
  markLibraryHighlightReviewed: (
    userId: string,
    id: string,
    options?: { mute?: boolean },
  ) => Promise<boolean>;
  /** Applies re-anchoring results in one write; highlights that did not resolve are kept as orphans. */
  reanchorLibraryHighlights: (
    userId: string,
    documentId: string,
    results: LibraryReanchor[],
  ) => Promise<number>;
  /** Makes the person's newsletter address, or replaces it; the old one stops working. */
  rotateLibraryInbox: (userId: string, tokenHash: string) => Promise<LibraryInboxInfo>;
  getLibraryInbox: (userId: string) => Promise<LibraryInboxInfo | null>;
  deleteLibraryInbox: (userId: string) => Promise<boolean>;
  /**
   * Whose address a secret is. Meant for the request that arrives with only the secret, so it reads
   * across tenants; everything after it must run in the owner's tenant.
   */
  findLibraryInboxOwner: (tokenHash: string) => Promise<LibraryInboxOwner | null>;
  getLibraryProgress: (userId: string, documentId: string) => Promise<LibraryProgressRecord | null>;
  setLibraryProgress: (
    userId: string,
    documentId: string,
    textOffset: number,
    contentHash: string,
    unitIndex?: number,
  ) => Promise<LibraryProgressRecord | null>;
  createLibraryBrief: (input: LibraryBriefInput) => Promise<LibraryBriefRecord>;
  updateLibraryBrief: (
    userId: string,
    briefId: string,
    patch: Partial<
      Pick<
        LibraryBriefRecord,
        | 'status'
        | 'markdown'
        | 'html'
        | 'wordCount'
        | 'sourcesUsed'
        | 'costUsd'
        | 'inputTokens'
        | 'outputTokens'
        | 'error'
      >
    >,
  ) => Promise<LibraryBriefRecord | null>;
  listLibraryBriefs: (userId: string, limit?: number) => Promise<LibraryBriefRecord[]>;
  getLibraryBrief: (userId: string, briefId: string) => Promise<LibraryBriefRecord | null>;
  /** Deletes the person's own brief; false when the id is not theirs or not found. */
  deleteLibraryBrief: (userId: string, briefId: string) => Promise<boolean>;
  /** Follows a feed. Following one already followed changes nothing; past `maxFeeds` nothing is added. */
  addLibraryFeed: (
    userId: string,
    input: LibraryFeedInput,
    maxFeeds: number,
  ) => Promise<LibraryFeedAddResult>;
  listLibraryFeeds: (userId: string) => Promise<LibraryFeedRecord[]>;
  /** One followed feed with what a refresh needs; `null` when it is not the user's. */
  getLibraryFeed: (userId: string, id: string) => Promise<LibraryFeedState | null>;
  recordLibraryFeedRefresh: (
    userId: string,
    id: string,
    refresh: LibraryFeedRefreshRecord,
  ) => Promise<boolean>;
  deleteLibraryFeed: (userId: string, id: string) => Promise<boolean>;
  deleteAllLibraryData: (userId: string) => Promise<LibraryDataDeleteResult>;
  /** The public link to a document, or `null` when it has none or is not the person's. */
  getLibraryShare: (userId: string, documentId: string) => Promise<LibraryShareRecord | null>;
  /**
   * Makes the public link to a document, or changes what it shows when it already has one. The token is
   * kept when the link is changed, so a link already handed out keeps working. `null` when the
   * document is not the person's.
   */
  upsertLibraryShare: (
    userId: string,
    documentId: string,
    options: { includeHighlights: boolean },
  ) => Promise<LibraryShareRecord | null>;
  /** Withdraws the public link to a document; `false` when there was none. */
  deleteLibraryShare: (userId: string, documentId: string) => Promise<boolean>;
  /** What a public token points at, or `null` when no link has that token (any more). */
  findLibraryShareByToken: (token: string) => Promise<LibraryShareTarget | null>;
  /** Admin-only reads: every library document with its owner, newest first. */
  listAdminLibraryDocuments: (
    query: AdminLibraryDocumentListQuery,
  ) => Promise<AdminLibraryDocumentListPage>;
  /** Admin-only read: one document with its body and its owner. `null` when there is none. */
  getAdminLibraryDocument: (id: string) => Promise<AdminLibraryDocumentDetail | null>;
  /**
   * Admin-only delete: the document plus its highlights, progress, units,
   * resources, sources, shares and sessions — the same cascade as
   * `deleteLibraryDocument`, without scoping to an owner. `null` when there is none.
   */
  deleteAdminLibraryDocument: (id: string) => Promise<AdminLibraryDocumentDeleteInfo | null>;
  /** Admin-only reads: briefs with their owners, newest first. The list never carries `markdown`/`html`. */
  listAdminLibraryBriefs: (query: AdminLibraryBriefListQuery) => Promise<AdminLibraryBriefListPage>;
  /** Admin-only read: one brief with its rendered body and its owner. `null` when there is none. */
  getAdminLibraryBrief: (id: string) => Promise<AdminLibraryBriefDetail | null>;
  /** Admin-only reads: every public link with its document title and owner, newest first. */
  listAdminLibraryShares: (query: {
    limit: number;
    offset?: number;
  }) => Promise<AdminLibraryShareListPage>;
  /**
   * Admin-only revoke: withdraws a public link by deleting its row — the same
   * mechanism as `deleteLibraryShare`. `null` when there is none.
   */
  deleteAdminLibraryShare: (id: string) => Promise<AdminLibraryShareDeleteInfo | null>;
  /**
   * Adds books read somewhere else, skipping any whose `externalId` is already there. Nothing the person
   * has since changed on a book already there is touched.
   */
  importLibraryManualBooks: (
    userId: string,
    books: LibraryManualBookInput[],
  ) => Promise<{ created: number; existing: number }>;
  /** Adds one book to track by hand, and returns it. */
  createLibraryManualBook: (
    userId: string,
    book: LibraryManualBookInput,
  ) => Promise<LibraryDocumentSummary>;
  /**
   * Records reading time for a session the reader is keeping. The numbers are totals so far, so a late or
   * repeated report can raise them but never lower them, and they are held to what the clock allows.
   * `null` when the document is not the person's or `sid` is not one the caller may write.
   */
  saveLibrarySession: (
    userId: string,
    documentId: string,
    sid: string,
    input: LibrarySessionInput,
    now?: Date,
  ) => Promise<LibrarySessionRecord | null>;
  /** Logs reading done elsewhere; `null` when the document is not the person's. */
  addLibraryManualSession: (
    userId: string,
    documentId: string,
    input: LibraryManualSessionInput,
    now?: Date,
  ) => Promise<LibrarySessionRecord | null>;
  /** The latest sessions on a document, and what all of them add up to. */
  getLibrarySessions: (
    userId: string,
    documentId: string,
    limit: number,
  ) => Promise<LibrarySessionSummary>;
  deleteLibrarySession: (userId: string, documentId: string, sid: string) => Promise<boolean>;
  /** Reading over the last `days` days of the person's own calendar. */
  getLibraryReadingStats: (
    userId: string,
    options: { days: number; offsetMinutes?: number; now?: Date },
  ) => Promise<LibraryReadingStats>;
}

const UNIT_INSERT_BATCH = 100;
/** The most text kept on a book's own row for search; matches the limit used when it is first saved. */
const BOOK_SEARCH_TEXT_CHARS = 100_000;
/** A PDF with fewer characters per page than this is treated as scanned images. */
const NEEDS_OCR_CHARS_PER_PAGE = 10;
/** Items remembered per feed. Older keys drop off, so an item old enough to drop is old enough not to return. */
const MAX_SEEN_KEYS = 500;
/** Images are large; a few per write keeps each insert well under the wire-protocol message limit. */
const RESOURCE_INSERT_BATCH = 4;

/** Where an article's picture is kept among its resources. No book chapter can refer to it. */
const THUMBNAIL_PATH = '__thumbnail__';

const SESSION_SID = /^[A-Za-z0-9_-]{16,64}$/;
/** No one reads for longer than this in one sitting that the reader would keep a session open for. */
const MAX_SESSION_SECONDS = 6 * 60 * 60;
/** A manual entry may cover a whole day. */
const MAX_MANUAL_MINUTES = 24 * 60;
/** 15 words a second is 900 a minute: faster than anyone reads, so more than this is not reading. */
const MAX_WORDS_PER_SECOND = 15;
const MAX_MANUAL_WORDS = 2_000_000;
/** The reader reports a little ahead of the clock; this much is let through. */
const SESSION_CLOCK_SLACK_SECONDS = 5;
const MAX_SESSION_AGE_MS = 12 * 60 * 60_000;
const DAY_MS = 24 * 60 * 60_000;

/** 128 bits: enough that a link cannot be found by trying. */
const SHARE_TOKEN_BYTES = 16;

const EXCERPT_CHARS = 200;

/** The opening of a text on one line, cut at a word so it does not end mid-word. */
function makeExcerpt(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat.length <= EXCERPT_CHARS) {
    return flat;
  }
  const cut = flat.slice(0, EXCERPT_CHARS);
  const space = cut.lastIndexOf(' ');
  return `${(space > EXCERPT_CHARS / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

const SORTS: Record<LibrarySortValue, Record<string, 1 | -1>> = {
  updated: { updatedAt: -1, _id: -1 },
  created: { createdAt: -1, _id: -1 },
  title: { title: 1, _id: 1 },
  shortest: { readingMinutes: 1, _id: 1 },
  longest: { readingMinutes: -1, _id: -1 },
};

const SUMMARY_PROJECTION = { contentHtml: 0, text: 0 } as const;

function toObjectId(id: string): Types.ObjectId {
  return new Types.ObjectId(id);
}

function toSummary(doc: ILibraryDocument): LibraryDocumentSummary {
  return {
    id: (doc._id as Types.ObjectId).toString(),
    urlKey: doc.urlKey,
    normalizedUrl: doc.normalizedUrl,
    kind: doc.kind ?? 'article',
    title: doc.title,
    byline: doc.byline,
    siteName: doc.siteName,
    lang: doc.lang,
    publishedTime: doc.publishedTime,
    contentHash: doc.contentHash,
    ...(doc.excerpt ? { excerpt: doc.excerpt } : {}),
    ...(doc.note ? { note: doc.note } : {}),
    ...(doc.summary ? { summary: doc.summary } : {}),
    ...(doc.thumbnailPath ? { thumbnailPath: doc.thumbnailPath } : {}),
    ...(doc.pages ? { pages: doc.pages } : {}),
    ...(doc.metaEdited ? { metaEdited: true } : {}),
    wordCount: doc.wordCount,
    readingMinutes: doc.readingMinutes,
    unitCount: doc.unitCount ?? 0,
    toc: (doc.toc ?? []).map((entry) => ({
      title: entry.title,
      depth: entry.depth,
      ...(entry.unitIndex === undefined ? {} : { unitIndex: entry.unitIndex }),
      ...(entry.fragment === undefined ? {} : { fragment: entry.fragment }),
    })),
    ...(doc.needsOcr === undefined ? {} : { needsOcr: doc.needsOcr }),
    ...(doc.truncated === undefined ? {} : { truncated: doc.truncated }),
    hasSource: doc.hasSource === true,
    ...(doc.source ? { source: JSON.parse(JSON.stringify(doc.source)) } : {}),
    location: doc.location,
    ...(doc.readingStatus ? { readingStatus: doc.readingStatus } : {}),
    ...(doc.rating ? { rating: doc.rating } : {}),
    ...(doc.finishedAt ? { finishedAt: doc.finishedAt } : {}),
    tags: doc.tags ?? [],
    ...(doc.folderId ? { folderId: doc.folderId.toString() } : {}),
    fetchedAt: doc.fetchedAt,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

function toDocumentRecord(doc: ILibraryDocument): LibraryDocumentRecord {
  return { ...toSummary(doc), contentHtml: doc.contentHtml, text: doc.text };
}

function toAnchor(anchor: LibraryAnchorRecord): LibraryAnchorRecord {
  return {
    exact: anchor.exact,
    prefix: anchor.prefix,
    suffix: anchor.suffix,
    start: anchor.start,
    end: anchor.end,
  };
}

function toHighlightRecord(doc: ILibraryHighlight): LibraryHighlightRecord {
  return {
    id: (doc._id as Types.ObjectId).toString(),
    documentId: doc.documentId.toString(),
    anchor: toAnchor(doc.anchor),
    color: doc.color,
    note: doc.note,
    tags: doc.tags ?? [],
    ...(doc.unit ? { unit: { kind: doc.unit.kind, index: doc.unit.index } } : {}),
    contentHash: doc.contentHash,
    orphaned: doc.orphaned,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

function toFeedRecord(doc: ILibraryFeed): LibraryFeedRecord {
  return {
    id: (doc._id as Types.ObjectId).toString(),
    feedUrl: doc.feedUrl,
    title: doc.title,
    ...(doc.siteUrl === undefined ? {} : { siteUrl: doc.siteUrl }),
    ...(doc.lastRefreshedAt === undefined ? {} : { lastRefreshedAt: doc.lastRefreshedAt }),
    createdAt: doc.createdAt,
  };
}

function toFeedState(doc: ILibraryFeed): LibraryFeedState {
  return {
    ...toFeedRecord(doc),
    ...(doc.etag === undefined ? {} : { etag: doc.etag }),
    ...(doc.lastModified === undefined ? {} : { lastModified: doc.lastModified }),
    seenKeys: doc.seenKeys ?? [],
  };
}

function toUnitSummary(doc: ILibraryUnit): LibraryUnitSummary {
  return {
    index: doc.index,
    kind: doc.kind,
    ...(doc.title === undefined ? {} : { title: doc.title }),
    wordCount: doc.wordCount,
    contentHash: doc.contentHash,
  };
}

function toUnitRecord(doc: ILibraryUnit): LibraryUnitRecord {
  return {
    ...toUnitSummary(doc),
    documentId: doc.documentId.toString(),
    contentHtml: doc.contentHtml ?? '',
    text: doc.text ?? '',
  };
}

function toProgressRecord(doc: ILibraryProgress): LibraryProgressRecord {
  return {
    documentId: doc.documentId.toString(),
    ...(doc.unitIndex === undefined || doc.unitIndex === null ? {} : { unitIndex: doc.unitIndex }),
    textOffset: doc.textOffset,
    contentHash: doc.contentHash,
    updatedAt: doc.updatedAt,
  };
}
function toBriefRecord(doc: ILibraryBrief): LibraryBriefRecord {
  return {
    id: String(doc._id),
    userId: String(doc.userId),
    question: doc.question,
    language: doc.language,
    documentIds: (doc.documentIds ?? []).map((id) => String(id)),
    status: doc.status,
    markdown: doc.markdown ?? null,
    html: doc.html ?? null,
    wordCount: doc.wordCount ?? 0,
    sourcesUsed: doc.sourcesUsed ?? 0,
    costUsd: doc.costUsd ?? 0,
    inputTokens: doc.inputTokens ?? 0,
    outputTokens: doc.outputTokens ?? 0,
    error: doc.error ?? null,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

export function createLibraryMethods(mongoose: typeof import('mongoose')): LibraryMethods {
  async function saveLibraryDocument(
    userId: string,
    input: LibraryDocumentInput,
  ): Promise<LibraryDocumentSaveResult> {
    const LibraryDocument = mongoose.models.LibraryDocument;
    const owner = toObjectId(userId);
    const { location, tags, ...content } = input;
    try {
      const before = (await LibraryDocument.findOne(
        { userId: owner, urlKey: input.urlKey },
        { contentHash: 1, metaEdited: 1 },
      ).lean()) as unknown as Pick<ILibraryDocument, 'contentHash' | 'metaEdited'> | null;
      // A title or author the person changed stays, whatever the page says when it is saved again.
      // The page's own title and author are kept beside the person's, so the edit can be undone.
      const edited = before?.metaEdited === true;
      const { title, byline, ...rest } = content;
      const fresh = edited
        ? { ...rest, pageTitle: title, ...(byline ? { pageByline: byline } : {}) }
        : content;
      const saved = (await LibraryDocument.findOneAndUpdate(
        { userId: owner, urlKey: input.urlKey },
        {
          $set: { ...fresh, excerpt: makeExcerpt(content.text), userId: owner },
          $setOnInsert: { location: location ?? 'inbox', tags: tags ?? [] },
          ...(edited && !byline ? { $unset: { pageByline: '' } } : {}),
        },
        { upsert: true, new: true },
      ).lean()) as unknown as ILibraryDocument;
      return {
        document: toDocumentRecord(saved),
        created: before === null,
        contentChanged: before !== null && before.contentHash !== input.contentHash,
      };
    } catch (error) {
      logger.error('[saveLibraryDocument] Error saving document:', error);
      throw error;
    }
  }

  async function saveLibraryBook(
    userId: string,
    input: LibraryBookInput,
  ): Promise<LibraryDocumentSaveResult> {
    const { units, resources = [], ...documentInput } = input;
    const saved = await saveLibraryDocument(userId, {
      ...documentInput,
      kind: input.kind ?? (units[0]?.kind === 'page' ? 'pdf' : 'epub'),
      unitCount: units.length,
    });
    // Same file, same units: nothing to rewrite. A new or changed book replaces its units whole,
    // so a failed earlier attempt that left only some of them is repaired by the next save.
    const scope = { userId: toObjectId(userId), documentId: toObjectId(saved.document.id) };
    const [storedUnits, storedResources] = await Promise.all([
      mongoose.models.LibraryUnit.countDocuments(scope),
      mongoose.models.LibraryResource.countDocuments(scope),
    ]);
    if (
      saved.created ||
      saved.contentChanged ||
      storedUnits !== units.length ||
      storedResources !== resources.length
    ) {
      await replaceUnits(userId, saved.document.id, units);
      await replaceResources(userId, saved.document.id, resources);
    }
    return saved;
  }

  async function replaceUnits(
    userId: string,
    documentId: string,
    units: LibraryBookInput['units'],
  ): Promise<void> {
    const owner = toObjectId(userId);
    const docId = toObjectId(documentId);
    const LibraryUnit = mongoose.models.LibraryUnit;
    await LibraryUnit.deleteMany({ userId: owner, documentId: docId });
    for (let i = 0; i < units.length; i += UNIT_INSERT_BATCH) {
      await LibraryUnit.insertMany(
        units.slice(i, i + UNIT_INSERT_BATCH).map((unit) => ({
          ...unit,
          contentHtml: unit.contentHtml ?? '',
          userId: owner,
          documentId: docId,
        })),
      );
    }
  }

  async function replaceResources(
    userId: string,
    documentId: string,
    resources: LibraryResourceInput[],
  ): Promise<void> {
    const owner = toObjectId(userId);
    const docId = toObjectId(documentId);
    const LibraryResource = mongoose.models.LibraryResource;
    await LibraryResource.deleteMany({ userId: owner, documentId: docId });
    for (let i = 0; i < resources.length; i += RESOURCE_INSERT_BATCH) {
      await LibraryResource.insertMany(
        resources.slice(i, i + RESOURCE_INSERT_BATCH).map((resource) => ({
          path: resource.path,
          mediaType: resource.mediaType,
          bytes: Buffer.from(resource.bytes),
          size: resource.bytes.byteLength,
          userId: owner,
          documentId: docId,
        })),
      );
    }
  }

  async function setLibraryThumbnail(
    userId: string,
    documentId: string,
    image: { mediaType: LibraryImageMediaType; bytes: Uint8Array },
  ): Promise<boolean> {
    if (!Types.ObjectId.isValid(documentId)) {
      return false;
    }
    const owner = toObjectId(userId);
    const docId = toObjectId(documentId);
    const owned = await mongoose.models.LibraryDocument.exists({ _id: docId, userId: owner });
    if (!owned) {
      return false;
    }
    await mongoose.models.LibraryResource.updateOne(
      { userId: owner, documentId: docId, path: THUMBNAIL_PATH },
      {
        $set: {
          mediaType: image.mediaType,
          bytes: Buffer.from(image.bytes),
          size: image.bytes.byteLength,
        },
      },
      { upsert: true },
    );
    await mongoose.models.LibraryDocument.updateOne(
      { _id: docId, userId: owner },
      { $set: { thumbnailPath: THUMBNAIL_PATH } },
    );
    return true;
  }

  async function getLibraryResource(
    userId: string,
    documentId: string,
    path: string,
  ): Promise<LibraryResourceRecord | null> {
    if (!Types.ObjectId.isValid(documentId) || typeof path !== 'string' || path.length === 0) {
      return null;
    }
    const doc = (await mongoose.models.LibraryResource.findOne({
      userId: toObjectId(userId),
      documentId: toObjectId(documentId),
      path,
    }).lean()) as unknown as ILibraryResource | null;
    if (!doc) {
      return null;
    }
    // A lean read hands back the driver's Binary wrapper rather than a Buffer.
    const raw = doc.bytes as unknown as Buffer | { buffer: Uint8Array };
    const bytes = Buffer.isBuffer(raw) ? raw : Buffer.from(raw.buffer);
    return { path: doc.path, mediaType: doc.mediaType, bytes };
  }

  async function saveLibrarySource(
    userId: string,
    documentId: string,
    bytes: Uint8Array,
  ): Promise<boolean> {
    if (!Types.ObjectId.isValid(documentId) || bytes.byteLength === 0) {
      return false;
    }
    const owner = toObjectId(userId);
    const docId = toObjectId(documentId);
    const mine = await mongoose.models.LibraryDocument.exists({
      _id: docId,
      userId: owner,
      kind: 'pdf',
    });
    if (!mine) {
      return false;
    }
    const LibrarySource = mongoose.models.LibrarySource;
    await LibrarySource.deleteMany({ userId: owner, documentId: docId });
    for (let offset = 0, index = 0; offset < bytes.byteLength; index++) {
      const end = Math.min(offset + LIBRARY_SOURCE_CHUNK_BYTES, bytes.byteLength);
      await LibrarySource.create({
        userId: owner,
        documentId: docId,
        index,
        bytes: Buffer.from(bytes.subarray(offset, end)),
      });
      offset = end;
    }
    await mongoose.models.LibraryDocument.updateOne(
      { _id: docId, userId: owner },
      { $set: { hasSource: true } },
    );
    return true;
  }

  async function getLibrarySource(userId: string, documentId: string): Promise<Buffer | null> {
    if (!Types.ObjectId.isValid(documentId)) {
      return null;
    }
    const chunks = (await mongoose.models.LibrarySource.find({
      userId: toObjectId(userId),
      documentId: toObjectId(documentId),
    })
      .sort({ index: 1 })
      .lean()) as unknown as ILibrarySource[];
    if (chunks.length === 0) {
      return null;
    }
    // A lean read hands back the driver's Binary wrapper rather than a Buffer.
    return Buffer.concat(
      chunks.map((chunk) => {
        const raw = chunk.bytes as unknown as Buffer | { buffer: Uint8Array };
        return Buffer.isBuffer(raw) ? raw : Buffer.from(raw.buffer);
      }),
    );
  }

  async function deleteLibrarySource(userId: string, documentId: string): Promise<boolean> {
    if (!Types.ObjectId.isValid(documentId)) {
      return false;
    }
    const owner = toObjectId(userId);
    const docId = toObjectId(documentId);
    const result = await mongoose.models.LibrarySource.deleteMany({
      userId: owner,
      documentId: docId,
    });
    await mongoose.models.LibraryDocument.updateOne(
      { _id: docId, userId: owner },
      { $unset: { hasSource: '' } },
    );
    return result.deletedCount > 0;
  }

  async function saveLibraryUnitText(
    userId: string,
    documentId: string,
    index: number,
    input: LibraryUnitTextInput,
    minChars: number,
  ): Promise<LibraryUnitTextResult> {
    if (!Types.ObjectId.isValid(documentId) || !Number.isInteger(index) || index < 0) {
      return { status: 'not_found' };
    }
    const owner = toObjectId(userId);
    const docId = toObjectId(documentId);
    const LibraryUnit = mongoose.models.LibraryUnit;
    const LibraryDocument = mongoose.models.LibraryDocument;
    const mine = await LibraryDocument.exists({ _id: docId, userId: owner, kind: 'pdf' });
    if (!mine) {
      return { status: 'not_found' };
    }
    const scope = { userId: owner, documentId: docId };
    const current = (await LibraryUnit.findOne({
      ...scope,
      index,
    }).lean()) as unknown as ILibraryUnit | null;
    if (!current) {
      return { status: 'not_found' };
    }
    if ((current.text ?? '').trim().length >= minChars) {
      return { status: 'has_text' };
    }
    // The condition repeats the check, so two pages racing cannot both write.
    const updated = (await LibraryUnit.findOneAndUpdate(
      { ...scope, index, text: current.text },
      { $set: { text: input.text, contentHash: input.contentHash, wordCount: input.wordCount } },
      { new: true },
    ).lean()) as unknown as ILibraryUnit | null;
    if (!updated) {
      return { status: 'has_text' };
    }

    let words = 0;
    let chars = 0;
    let pages = 0;
    let searchText = '';
    const cursor = LibraryUnit.find(scope, { text: 1, wordCount: 1 }).sort({ index: 1 }).cursor();
    for await (const unit of cursor as AsyncIterable<ILibraryUnit>) {
      const text = unit.text ?? '';
      words += unit.wordCount ?? 0;
      chars += text.trim().length;
      pages++;
      if (searchText.length < BOOK_SEARCH_TEXT_CHARS) {
        searchText = `${searchText}${searchText ? '\n\n' : ''}${text}`.slice(
          0,
          BOOK_SEARCH_TEXT_CHARS,
        );
      }
    }
    // The same test the PDF reader applies when a file is first read: almost no text per page.
    const needsOcr = pages > 0 && chars / pages < NEEDS_OCR_CHARS_PER_PAGE;
    // `contentHash` of the document is left as it is: it identifies the uploaded file's text as first
    // read, and changing it would make a re-upload of the same file look like new content.
    await LibraryDocument.updateOne(
      { _id: docId, userId: owner },
      {
        $set: {
          text: searchText,
          excerpt: makeExcerpt(searchText),
          wordCount: words,
          readingMinutes: Math.max(1, Math.ceil(words / 230)),
          needsOcr,
        },
      },
    );
    return {
      status: 'saved',
      needsOcr,
      unit: toUnitRecord(updated),
    };
  }

  function toFolderRecord(doc: ILibraryFolder, documentCount: number): LibraryFolderRecord {
    return {
      id: (doc._id as Types.ObjectId).toString(),
      name: doc.name,
      documentCount,
      createdAt: doc.createdAt,
    };
  }

  async function countInFolder(owner: Types.ObjectId, folderId: Types.ObjectId): Promise<number> {
    return mongoose.models.LibraryDocument.countDocuments({ userId: owner, folderId });
  }

  async function createLibraryFolder(
    userId: string,
    name: string,
    maxFolders: number,
  ): Promise<LibraryFolderCreateResult> {
    const LibraryFolder = mongoose.models.LibraryFolder;
    const owner = toObjectId(userId);
    const clean = name.trim().replace(/\s+/g, ' ');
    const nameKey = clean.toLowerCase();
    const existing = (await LibraryFolder.findOne({
      userId: owner,
      nameKey,
    }).lean()) as unknown as ILibraryFolder | null;
    if (existing) {
      return {
        status: 'exists',
        folder: toFolderRecord(
          existing,
          await countInFolder(owner, existing._id as Types.ObjectId),
        ),
      };
    }
    if ((await LibraryFolder.countDocuments({ userId: owner })) >= maxFolders) {
      return { status: 'limit' };
    }
    const created = (await LibraryFolder.findOneAndUpdate(
      { userId: owner, nameKey },
      { $setOnInsert: { userId: owner, name: clean, nameKey } },
      { upsert: true, new: true },
    ).lean()) as unknown as ILibraryFolder;
    return { status: 'created', folder: toFolderRecord(created, 0) };
  }

  async function listLibraryFolders(userId: string): Promise<LibraryFolderRecord[]> {
    const owner = toObjectId(userId);
    const [folders, counts] = await Promise.all([
      mongoose.models.LibraryFolder.find({ userId: owner })
        .sort({ nameKey: 1 })
        .lean() as unknown as Promise<ILibraryFolder[]>,
      mongoose.models.LibraryDocument.aggregate([
        { $match: { userId: owner, folderId: { $exists: true } } },
        { $group: { _id: '$folderId', count: { $sum: 1 } } },
      ]) as Promise<Array<{ _id: Types.ObjectId; count: number }>>,
    ]);
    const byFolder = new Map(counts.map((entry) => [entry._id.toString(), entry.count]));
    return folders.map((folder) =>
      toFolderRecord(folder, byFolder.get((folder._id as Types.ObjectId).toString()) ?? 0),
    );
  }

  async function renameLibraryFolder(
    userId: string,
    id: string,
    name: string,
  ): Promise<LibraryFolderRenameResult> {
    if (!Types.ObjectId.isValid(id)) {
      return { status: 'not_found' };
    }
    const owner = toObjectId(userId);
    const folderId = toObjectId(id);
    const clean = name.trim().replace(/\s+/g, ' ');
    const nameKey = clean.toLowerCase();
    const LibraryFolder = mongoose.models.LibraryFolder;
    const clash = await LibraryFolder.exists({ userId: owner, nameKey, _id: { $ne: folderId } });
    if (clash) {
      return { status: 'exists' };
    }
    const renamed = (await LibraryFolder.findOneAndUpdate(
      { _id: folderId, userId: owner },
      { $set: { name: clean, nameKey } },
      { new: true },
    ).lean()) as unknown as ILibraryFolder | null;
    return renamed
      ? { status: 'renamed', folder: toFolderRecord(renamed, await countInFolder(owner, folderId)) }
      : { status: 'not_found' };
  }

  function toViewRecord(doc: ILibraryView): LibraryViewRecord {
    const { location, kind, tag, folder, sort } = doc.filter ?? {};
    return {
      id: (doc._id as Types.ObjectId).toString(),
      name: doc.name,
      filter: {
        ...(location ? { location } : {}),
        ...(kind ? { kind } : {}),
        ...(tag ? { tag } : {}),
        ...(folder ? { folder } : {}),
        ...(sort ? { sort } : {}),
      },
      createdAt: doc.createdAt,
    };
  }

  async function createLibraryView(
    userId: string,
    name: string,
    filter: LibraryViewFilter,
    maxViews: number,
  ): Promise<LibraryViewCreateResult> {
    const LibraryView = mongoose.models.LibraryView;
    const owner = toObjectId(userId);
    const clean = name.trim().replace(/\s+/g, ' ');
    const nameKey = clean.toLowerCase();
    const existing = (await LibraryView.findOne({
      userId: owner,
      nameKey,
    }).lean()) as unknown as ILibraryView | null;
    if (existing) {
      return { status: 'exists', view: toViewRecord(existing) };
    }
    if ((await LibraryView.countDocuments({ userId: owner })) >= maxViews) {
      return { status: 'limit' };
    }
    const created = (await LibraryView.findOneAndUpdate(
      { userId: owner, nameKey },
      { $setOnInsert: { userId: owner, name: clean, nameKey, filter } },
      { upsert: true, new: true },
    ).lean()) as unknown as ILibraryView;
    return { status: 'created', view: toViewRecord(created) };
  }

  async function listLibraryViews(userId: string): Promise<LibraryViewRecord[]> {
    const views = (await mongoose.models.LibraryView.find({ userId: toObjectId(userId) })
      .sort({ createdAt: 1, _id: 1 })
      .lean()) as unknown as ILibraryView[];
    return views.map(toViewRecord);
  }

  async function renameLibraryView(
    userId: string,
    id: string,
    name: string,
  ): Promise<LibraryViewRenameResult> {
    if (!Types.ObjectId.isValid(id)) {
      return { status: 'not_found' };
    }
    const owner = toObjectId(userId);
    const viewId = toObjectId(id);
    const clean = name.trim().replace(/\s+/g, ' ');
    const nameKey = clean.toLowerCase();
    const LibraryView = mongoose.models.LibraryView;
    if (await LibraryView.exists({ userId: owner, nameKey, _id: { $ne: viewId } })) {
      return { status: 'exists' };
    }
    const renamed = (await LibraryView.findOneAndUpdate(
      { _id: viewId, userId: owner },
      { $set: { name: clean, nameKey } },
      { new: true },
    ).lean()) as unknown as ILibraryView | null;
    return renamed ? { status: 'renamed', view: toViewRecord(renamed) } : { status: 'not_found' };
  }

  async function deleteLibraryView(userId: string, id: string): Promise<boolean> {
    if (!Types.ObjectId.isValid(id)) {
      return false;
    }
    const result = await mongoose.models.LibraryView.deleteOne({
      _id: toObjectId(id),
      userId: toObjectId(userId),
    });
    return result.deletedCount > 0;
  }

  async function deleteLibraryFolder(userId: string, id: string): Promise<boolean> {
    if (!Types.ObjectId.isValid(id)) {
      return false;
    }
    const owner = toObjectId(userId);
    const folderId = toObjectId(id);
    const result = await mongoose.models.LibraryFolder.deleteOne({ _id: folderId, userId: owner });
    if (result.deletedCount === 0) {
      return false;
    }
    await Promise.all([
      mongoose.models.LibraryDocument.updateMany(
        { userId: owner, folderId },
        { $unset: { folderId: '' } },
      ),
      // A view of a folder that is gone would show nothing and could not be explained.
      mongoose.models.LibraryView.deleteMany({ userId: owner, 'filter.folder': id }),
    ]);
    return true;
  }

  async function listLibraryUnits(
    userId: string,
    documentId: string,
  ): Promise<LibraryUnitSummary[]> {
    if (!Types.ObjectId.isValid(documentId)) {
      return [];
    }
    const docs = (await mongoose.models.LibraryUnit.find(
      { userId: toObjectId(userId), documentId: toObjectId(documentId) },
      { contentHtml: 0, text: 0 },
    )
      .sort({ index: 1 })
      .lean()) as unknown as ILibraryUnit[];
    return docs.map(toUnitSummary);
  }

  async function getLibraryUnit(
    userId: string,
    documentId: string,
    index: number,
  ): Promise<LibraryUnitRecord | null> {
    if (!Types.ObjectId.isValid(documentId) || !Number.isInteger(index) || index < 0) {
      return null;
    }
    const doc = (await mongoose.models.LibraryUnit.findOne({
      userId: toObjectId(userId),
      documentId: toObjectId(documentId),
      index,
    }).lean()) as unknown as ILibraryUnit | null;
    return doc ? toUnitRecord(doc) : null;
  }

  async function getLibraryDocument(
    userId: string,
    id: string,
  ): Promise<LibraryDocumentRecord | null> {
    if (!Types.ObjectId.isValid(id)) {
      return null;
    }
    const LibraryDocument = mongoose.models.LibraryDocument;
    const doc = (await LibraryDocument.findOne({
      _id: toObjectId(id),
      userId: toObjectId(userId),
    }).lean()) as unknown as ILibraryDocument | null;
    return doc ? toDocumentRecord(doc) : null;
  }

  async function getLibraryDocumentByUrlKey(
    userId: string,
    urlKey: string,
  ): Promise<LibraryDocumentSummary | null> {
    if (typeof urlKey !== 'string' || urlKey.length === 0) {
      return null;
    }
    const LibraryDocument = mongoose.models.LibraryDocument;
    const doc = (await LibraryDocument.findOne(
      {
        userId: toObjectId(userId),
        urlKey,
      },
      SUMMARY_PROJECTION,
    ).lean()) as unknown as ILibraryDocument | null;
    return doc ? toSummary(doc) : null;
  }

  async function listLibraryDocuments(
    userId: string,
    query: LibraryListQuery,
  ): Promise<LibraryDocumentSummary[]> {
    const LibraryDocument = mongoose.models.LibraryDocument;
    const filter: Record<string, unknown> = { userId: toObjectId(userId) };
    if (query.location) {
      filter.location = query.location;
    }
    if (query.tag) {
      filter.tags = query.tag;
    }
    if (query.kind) {
      filter.kind = query.kind;
    }
    if (query.status === 'none') {
      filter.readingStatus = { $exists: false };
    } else if (query.status) {
      filter.readingStatus = query.status;
    }
    if (query.folder === 'none') {
      filter.folderId = { $exists: false };
    } else if (query.folder) {
      if (!Types.ObjectId.isValid(query.folder)) {
        return [];
      }
      filter.folderId = toObjectId(query.folder);
    }
    const docs = (await LibraryDocument.find(filter, SUMMARY_PROJECTION)
      .sort(SORTS[query.sort ?? 'updated'])
      .skip(query.skip ?? 0)
      .limit(query.limit)
      .lean()) as unknown as ILibraryDocument[];
    return docs.map(toSummary);
  }

  async function listLibraryDocumentsByIds(
    userId: string,
    ids: string[],
  ): Promise<LibraryDocumentSummary[]> {
    const valid = [...new Set(ids)].filter((id) => Types.ObjectId.isValid(id));
    if (valid.length === 0) {
      return [];
    }
    const docs = (await mongoose.models.LibraryDocument.find(
      { userId: toObjectId(userId), _id: { $in: valid.map(toObjectId) } },
      SUMMARY_PROJECTION,
    ).lean()) as unknown as ILibraryDocument[];
    return docs.map(toSummary);
  }

  async function countLibraryDocuments(userId: string): Promise<number> {
    return mongoose.models.LibraryDocument.countDocuments({ userId: toObjectId(userId) });
  }

  /**
   * Common English words that carry no topic, so they never earn a title bonus.
   * Query terms that do carry the topic (claude, code, codex, gemini, cli, ...)
   * are not in this list.
   */
  const LIBRARY_SEARCH_STOPWORDS = new Set([
    'a',
    'an',
    'and',
    'are',
    'as',
    'at',
    'be',
    'been',
    'but',
    'by',
    'can',
    'could',
    'did',
    'do',
    'does',
    'for',
    'from',
    'has',
    'have',
    'how',
    'in',
    'is',
    'it',
    'its',
    'of',
    'on',
    'or',
    'that',
    'the',
    'to',
    'was',
    'were',
    'what',
    'when',
    'where',
    'which',
    'who',
    'why',
    'will',
    'with',
    'would',
    'you',
    'your',
  ]);

  /**
   * A document shorter than this is a snippet, not a source to compare against.
   * Library text comes from Raindrop excerpts, so most documents are short;
   * 50 words keeps the bar low while still filtering one-sentence posts.
   */
  const MIN_SUBSTANCE_WORDS = 50;

  /**
   * The substance bonus stops here: log10(wordCount + 1) - 1 reaches ~1.3 at
   * 200 words, and past that a document must win on relevance, not length.
   * Without the cap an 11,000-word document earned +3.1 on length alone and
   * outranked a short document that actually answered the question.
   */
  const MAX_SUBSTANCE_BONUS = 1.3;

  /**
   * Past this many words, MongoDB $text textScore keeps growing with term
   * frequency in the body, so a very long document can outrank a short one
   * that actually answers the question. The ranking subtracts
   * log10(wordCount / LENGTH_PENALTY_WORDS) from textScore past this point —
   * the same 200-word saturation point and log scale the substance and depth
   * bonuses already use — so length stops helping a document's relevance
   * score past 200 words.
   */
  const LENGTH_PENALTY_WORDS = 200;

  /**
   * How much extra a document earns for being long enough to discuss the
   * topic, on top of `substanceBonus`. It grows with the log of the word
   * count past the substance bar and stops at +0.6 (reached at 200 words),
   * so a very long document cannot outrank a more relevant one on length
   * alone. A 60-word post adds ~0.08, a 100-word document ~0.30, and a
   * 200-word document the full 0.6.
   */
  const MAX_DEPTH_BONUS = 0.6;

  /**
   * How much each distinct query term covered by the title is worth, on
   * top of `titleBonus`. A title that names more of the question's terms is
   * more likely to be about the question than one that mentions a single
   * tool, so covering three terms beats covering two even when the title
   * bonus itself is capped. Capped at +0.75, so a title that merely lists
   * the tools still cannot dominate.
   */
  const COVERAGE_PER_TERM = 0.17;
  const MAX_COVERAGE_BONUS = 0.75;

  /**
   * Re-rank MongoDB $text candidates. $text textScore rewards term density, so a
   * one-sentence post that lists every query term outranks a longer document
   * that discusses the topic. The adjusted score keeps textScore as the base,
   * minus a length penalty past 200 words (log10(wordCount / 200), so a very
   * long document cannot win on raw term frequency in its body alone), and
   * adds four bounded signals from the summary projection: title relevance
   * (+0.25 per distinct query term present as a whole word in the title,
   * capped at +0.5, so a title that merely lists the tools cannot dominate),
   * substance (log10(wordCount + 1) - 1, floored at 0 and capped at +1.3, so
   * a 10-word post adds ~0 and a document stops earning for length past
   * 200 words), depth
   * (log10(wordCount / 50), floored at 0 and capped at +0.6, so a document
   * keeps earning for length up to 200 words and no further), and title
   * coverage (+0.17 per distinct query term present in the title, capped
   * at +0.75, so a document that covers more of the question's terms
   * outranks one that only repeats a single term). Documents
   * under MIN_SUBSTANCE_WORDS rank below every document that clears the bar.
   */
  function rankLibrarySearchResults(
    docs: (ILibraryDocument & { score?: number })[],
    query: string,
  ): (ILibraryDocument & { score?: number })[] {
    const terms = [...new Set(query.toLowerCase().split(/[^a-z0-9]+/))].filter(
      (term) => term.length > 1 && !LIBRARY_SEARCH_STOPWORDS.has(term),
    );
    const ranked = docs.map((doc) => {
      const titleWords = new Set((doc.title ?? '').toLowerCase().split(/[^a-z0-9]+/));
      const titleHits = terms.filter((term) => titleWords.has(term)).length;
      const titleBonus = Math.min(0.5, 0.25 * titleHits);
      const lengthPenalty = Math.max(0, Math.log10((doc.wordCount ?? 0) / LENGTH_PENALTY_WORDS));
      const substanceBonus = Math.min(
        MAX_SUBSTANCE_BONUS,
        Math.max(0, Math.log10((doc.wordCount ?? 0) + 1) - 1),
      );
      const depthBonus = Math.min(
        MAX_DEPTH_BONUS,
        Math.max(0, Math.log10((doc.wordCount ?? 0) / 50)),
      );
      const coverageBonus = Math.min(MAX_COVERAGE_BONUS, COVERAGE_PER_TERM * titleHits);
      return {
        doc,
        substantive: (doc.wordCount ?? 0) >= MIN_SUBSTANCE_WORDS,
        score:
          (doc.score ?? 0) -
          lengthPenalty +
          titleBonus +
          substanceBonus +
          depthBonus +
          coverageBonus,
      };
    });
    ranked.sort((a, b) => {
      if (a.substantive !== b.substantive) {
        return a.substantive ? -1 : 1;
      }
      if (b.score !== a.score) {
        return b.score - a.score;
      }
      // Deterministic tie-break: equal adjusted scores must not depend on the
      // order MongoDB returns $text candidates in, which is unspecified for
      // equal textScores. The A4 retrieval run hash (retrieval-question-set.cjs)
      // flipped between identical live runs on ties in the lower ranks, so the
      // final order is pinned to the document id. This changes order only, never
      // any ranking weight.
      return String(a.doc._id).localeCompare(String(b.doc._id));
    });
    return ranked.map(({ doc }) => doc);
  }

  async function searchLibraryDocuments(
    userId: string,
    query: string,
    limit: number = 20,
    options?: { minWordCount?: number },
  ): Promise<LibraryDocumentSummary[]> {
    const term = query.trim();
    if (term.length === 0) {
      return [];
    }
    const LibraryDocument = mongoose.models.LibraryDocument;
    const docs = (await LibraryDocument.find(
      {
        userId: toObjectId(userId),
        $text: { $search: term },
        // Ask retrieval only: skip title-only documents (wordCount below
        // the Ask minimum) - they carry no citable content. The library
        // search leaves minWordCount unset, so it still finds them.
        ...(options?.minWordCount !== undefined
          ? { wordCount: { $gte: options.minWordCount } }
          : {}),
      },
      { ...SUMMARY_PROJECTION, score: { $meta: 'textScore' } },
    )
      .sort({ score: { $meta: 'textScore' }, _id: 1 })
      .limit(limit)
      .lean()) as unknown as (ILibraryDocument & { score?: number })[];
    return rankLibrarySearchResults(docs, term).map(toSummary);
  }

  async function updateLibraryDocument(
    userId: string,
    id: string,
    patch: LibraryDocumentPatch,
  ): Promise<LibraryDocumentSummary | null> {
    if (!Types.ObjectId.isValid(id)) {
      return null;
    }
    const set: Record<string, unknown> = {};
    if (patch.location !== undefined) {
      set.location = patch.location;
    }
    if (patch.tags !== undefined) {
      set.tags = patch.tags;
    }
    const unset: Record<string, ''> = {};
    if (patch.restoreMeta || patch.title !== undefined || patch.byline !== undefined) {
      const existing = (await mongoose.models.LibraryDocument.findOne(
        { _id: toObjectId(id), userId: toObjectId(userId) },
        { title: 1, byline: 1, metaEdited: 1, pageTitle: 1, pageByline: 1 },
      ).lean()) as unknown as Pick<
        ILibraryDocument,
        'title' | 'byline' | 'metaEdited' | 'pageTitle' | 'pageByline'
      > | null;
      if (!existing) {
        return null;
      }
      if (patch.restoreMeta) {
        // Back to what the page said; a title or author that was never edited has nothing to undo.
        if (existing.metaEdited) {
          set.title = existing.pageTitle ?? existing.title;
          if (existing.pageByline) {
            set.byline = existing.pageByline;
          } else {
            unset.byline = '';
          }
          unset.metaEdited = '';
          unset.pageTitle = '';
          unset.pageByline = '';
        }
      } else {
        // The first edit remembers the page's own values.
        if (!existing.metaEdited) {
          set.pageTitle = existing.title;
          if (existing.byline) {
            set.pageByline = existing.byline;
          }
        }
        set.metaEdited = true;
        if (patch.title !== undefined) {
          set.title = patch.title;
        }
        if (patch.byline !== undefined) {
          if (patch.byline) {
            set.byline = patch.byline;
          } else {
            unset.byline = '';
          }
        }
      }
    }
    for (const field of ['note', 'summary'] as const) {
      if (patch[field] === undefined) {
        continue;
      }
      if (patch[field]) {
        set[field] = patch[field];
      } else {
        unset[field] = '';
      }
    }
    if (patch.readingStatus === null) {
      unset.readingStatus = '';
      unset.finishedAt = '';
    } else if (patch.readingStatus !== undefined) {
      set.readingStatus = patch.readingStatus;
      if (patch.readingStatus === 'finished') {
        // Saying "finished" again keeps the first date. Done ahead of the update below so it comes back with it.
        await mongoose.models.LibraryDocument.updateOne(
          { _id: toObjectId(id), userId: toObjectId(userId), finishedAt: { $exists: false } },
          { $set: { finishedAt: new Date() } },
          { timestamps: false },
        );
      } else {
        unset.finishedAt = '';
      }
    }
    if (patch.rating === null) {
      unset.rating = '';
    } else if (patch.rating !== undefined) {
      set.rating = patch.rating;
    }
    if (patch.folderId === null) {
      unset.folderId = '';
    } else if (patch.folderId !== undefined) {
      // Only a folder the person owns can be filed into.
      if (
        !Types.ObjectId.isValid(patch.folderId) ||
        !(await mongoose.models.LibraryFolder.exists({
          _id: toObjectId(patch.folderId),
          userId: toObjectId(userId),
        }))
      ) {
        return null;
      }
      set.folderId = toObjectId(patch.folderId);
    }
    const LibraryDocument = mongoose.models.LibraryDocument;
    const doc = (await LibraryDocument.findOneAndUpdate(
      { _id: toObjectId(id), userId: toObjectId(userId) },
      {
        ...(Object.keys(set).length > 0 ? { $set: set } : {}),
        ...(Object.keys(unset).length > 0 ? { $unset: unset } : {}),
      },
      { new: true, projection: SUMMARY_PROJECTION },
    ).lean()) as unknown as ILibraryDocument | null;
    return doc ? toSummary(doc) : null;
  }

  async function deleteLibraryDocument(userId: string, id: string): Promise<boolean> {
    if (!Types.ObjectId.isValid(id)) {
      return false;
    }
    const owner = toObjectId(userId);
    const documentId = toObjectId(id);
    const result = await mongoose.models.LibraryDocument.deleteOne({
      _id: documentId,
      userId: owner,
    });
    if (result.deletedCount === 0) {
      return false;
    }
    await Promise.all([
      mongoose.models.LibraryHighlight.deleteMany({ userId: owner, documentId }),
      mongoose.models.LibraryProgress.deleteMany({ userId: owner, documentId }),
      mongoose.models.LibraryUnit.deleteMany({ userId: owner, documentId }),
      mongoose.models.LibraryResource.deleteMany({ userId: owner, documentId }),
      mongoose.models.LibrarySource.deleteMany({ userId: owner, documentId }),
      mongoose.models.LibraryShare.deleteMany({ userId: owner, documentId }),
      mongoose.models.LibrarySession.deleteMany({ userId: owner, documentId }),
    ]);
    return true;
  }

  async function createLibraryHighlight(
    userId: string,
    input: LibraryHighlightInput,
  ): Promise<LibraryHighlightRecord | null> {
    if (!Types.ObjectId.isValid(input.documentId)) {
      return null;
    }
    const owner = toObjectId(userId);
    const documentId = toObjectId(input.documentId);
    const owned = await mongoose.models.LibraryDocument.exists({ _id: documentId, userId: owner });
    if (!owned) {
      return null;
    }
    const created = await mongoose.models.LibraryHighlight.create({
      userId: owner,
      documentId,
      anchor: toAnchor(input.anchor),
      color: input.color ?? 'yellow',
      note: input.note,
      tags: input.tags ?? [],
      unit: input.unit,
      contentHash: input.contentHash,
    });
    return toHighlightRecord(created.toObject() as unknown as ILibraryHighlight);
  }

  async function listLibraryHighlights(
    userId: string,
    documentId?: string,
    limit = 500,
  ): Promise<LibraryHighlightRecord[]> {
    const filter: Record<string, unknown> = { userId: toObjectId(userId) };
    if (documentId !== undefined) {
      if (!Types.ObjectId.isValid(documentId)) {
        return [];
      }
      filter.documentId = toObjectId(documentId);
    }
    const docs = (await mongoose.models.LibraryHighlight.find(filter)
      .sort({ createdAt: 1, _id: 1 })
      .limit(limit)
      .lean()) as unknown as ILibraryHighlight[];
    return docs.map(toHighlightRecord);
  }

  async function updateLibraryHighlight(
    userId: string,
    id: string,
    patch: LibraryHighlightPatch,
  ): Promise<LibraryHighlightRecord | null> {
    if (!Types.ObjectId.isValid(id)) {
      return null;
    }
    const set: Record<string, unknown> = {};
    const unset: Record<string, 1> = {};
    if (patch.color !== undefined) {
      set.color = patch.color;
    }
    if (patch.tags !== undefined) {
      set.tags = patch.tags;
    }
    if (patch.note === null) {
      unset.note = 1;
    } else if (patch.note !== undefined) {
      set.note = patch.note;
    }
    const update: Record<string, unknown> = {};
    if (Object.keys(set).length > 0) {
      update.$set = set;
    }
    if (Object.keys(unset).length > 0) {
      update.$unset = unset;
    }
    const filter = { _id: toObjectId(id), userId: toObjectId(userId) };
    const LibraryHighlight = mongoose.models.LibraryHighlight;
    const doc = (Object.keys(update).length > 0
      ? await LibraryHighlight.findOneAndUpdate(filter, update, { new: true }).lean()
      : await LibraryHighlight.findOne(filter).lean()) as unknown as ILibraryHighlight | null;
    return doc ? toHighlightRecord(doc) : null;
  }

  async function deleteLibraryHighlight(userId: string, id: string): Promise<boolean> {
    if (!Types.ObjectId.isValid(id)) {
      return false;
    }
    const result = await mongoose.models.LibraryHighlight.deleteOne({
      _id: toObjectId(id),
      userId: toObjectId(userId),
    });
    return result.deletedCount > 0;
  }

  async function listLibraryReviewHighlights(
    userId: string,
    since: Date,
    limit: number,
  ): Promise<LibraryHighlightRecord[]> {
    if (limit <= 0) {
      return [];
    }
    const docs = (await mongoose.models.LibraryHighlight.find({
      userId: toObjectId(userId),
      orphaned: false,
      reviewMuted: { $ne: true },
      $or: [
        { reviewedAt: { $exists: false } },
        { reviewedAt: null },
        { reviewedAt: { $lt: since } },
      ],
    })
      .sort({ reviewedAt: 1, createdAt: -1, _id: -1 })
      .limit(limit)
      .lean()) as unknown as ILibraryHighlight[];
    return docs.map(toHighlightRecord);
  }

  async function countLibraryReviewedSince(userId: string, since: Date): Promise<number> {
    return mongoose.models.LibraryHighlight.countDocuments({
      userId: toObjectId(userId),
      reviewedAt: { $gte: since },
    });
  }

  async function markLibraryHighlightReviewed(
    userId: string,
    id: string,
    options: { mute?: boolean } = {},
  ): Promise<boolean> {
    if (!Types.ObjectId.isValid(id)) {
      return false;
    }
    const result = await mongoose.models.LibraryHighlight.updateOne(
      { _id: toObjectId(id), userId: toObjectId(userId) },
      {
        $set: { reviewedAt: new Date(), ...(options.mute === true ? { reviewMuted: true } : {}) },
        $inc: { reviewCount: 1 },
      },
    );
    return result.matchedCount > 0;
  }

  async function reanchorLibraryHighlights(
    userId: string,
    documentId: string,
    results: LibraryReanchor[],
  ): Promise<number> {
    if (results.length === 0 || !Types.ObjectId.isValid(documentId)) {
      return 0;
    }
    const owner = toObjectId(userId);
    const docId = toObjectId(documentId);
    const operations = results
      .filter((result) => Types.ObjectId.isValid(result.id))
      .map((result) => ({
        updateOne: {
          filter: { _id: toObjectId(result.id), userId: owner, documentId: docId },
          update: {
            $set: result.anchor
              ? {
                  anchor: toAnchor(result.anchor),
                  orphaned: false,
                  contentHash: result.contentHash,
                }
              : { orphaned: true },
          },
        },
      }));
    if (operations.length === 0) {
      return 0;
    }
    const written = await tenantSafeBulkWrite(mongoose.models.LibraryHighlight, operations);
    return written.modifiedCount;
  }

  async function getLibraryProgress(
    userId: string,
    documentId: string,
  ): Promise<LibraryProgressRecord | null> {
    if (!Types.ObjectId.isValid(documentId)) {
      return null;
    }
    const doc = (await mongoose.models.LibraryProgress.findOne({
      userId: toObjectId(userId),
      documentId: toObjectId(documentId),
    }).lean()) as unknown as ILibraryProgress | null;
    return doc ? toProgressRecord(doc) : null;
  }

  async function setLibraryProgress(
    userId: string,
    documentId: string,
    textOffset: number,
    contentHash: string,
    unitIndex?: number,
  ): Promise<LibraryProgressRecord | null> {
    if (!Types.ObjectId.isValid(documentId)) {
      return null;
    }
    const owner = toObjectId(userId);
    const docId = toObjectId(documentId);
    const owned = await mongoose.models.LibraryDocument.exists({ _id: docId, userId: owner });
    if (!owned) {
      return null;
    }
    if (textOffset > 0 || (unitIndex !== undefined && unitIndex > 0)) {
      // Starting to read puts a document with no status on "reading". The listing order is left alone.
      await mongoose.models.LibraryDocument.updateOne(
        { _id: docId, userId: owner, readingStatus: { $exists: false } },
        { $set: { readingStatus: 'reading' } },
        { timestamps: false },
      );
    }
    const doc = (await mongoose.models.LibraryProgress.findOneAndUpdate(
      { userId: owner, documentId: docId },
      unitIndex === undefined
        ? { $set: { textOffset, contentHash }, $unset: { unitIndex: 1 } }
        : { $set: { textOffset, contentHash, unitIndex } },
      { upsert: true, new: true },
    ).lean()) as unknown as ILibraryProgress;
    return toProgressRecord(doc);
  }
  async function createLibraryBrief(input: LibraryBriefInput): Promise<LibraryBriefRecord> {
    const doc = (await mongoose.models.LibraryBrief.create({
      userId: toObjectId(input.userId),
      question: input.question,
      language: input.language,
      documentIds: input.documentIds.map((id) => toObjectId(id)),
      status: 'running',
    })) as unknown as ILibraryBrief;
    return toBriefRecord(doc);
  }

  async function updateLibraryBrief(
    userId: string,
    briefId: string,
    patch: Partial<
      Pick<
        LibraryBriefRecord,
        | 'status'
        | 'markdown'
        | 'html'
        | 'wordCount'
        | 'sourcesUsed'
        | 'costUsd'
        | 'inputTokens'
        | 'outputTokens'
        | 'error'
      >
    >,
  ): Promise<LibraryBriefRecord | null> {
    if (!Types.ObjectId.isValid(briefId)) {
      return null;
    }
    const doc = (await mongoose.models.LibraryBrief.findOneAndUpdate(
      { _id: toObjectId(briefId), userId: toObjectId(userId) },
      { $set: patch },
      { new: true },
    ).lean()) as unknown as ILibraryBrief | null;
    return doc ? toBriefRecord(doc) : null;
  }

  async function listLibraryBriefs(userId: string, limit = 20): Promise<LibraryBriefRecord[]> {
    const docs = (await mongoose.models.LibraryBrief.find({ userId: toObjectId(userId) })
      .sort({ createdAt: -1 })
      .limit(limit)
      .lean()) as unknown as ILibraryBrief[];
    return docs.map((doc) => toBriefRecord(doc));
  }

  async function getLibraryBrief(
    userId: string,
    briefId: string,
  ): Promise<LibraryBriefRecord | null> {
    if (!Types.ObjectId.isValid(briefId)) {
      return null;
    }
    const doc = (await mongoose.models.LibraryBrief.findOne({
      _id: toObjectId(briefId),
      userId: toObjectId(userId),
    }).lean()) as unknown as ILibraryBrief | null;
    return doc ? toBriefRecord(doc) : null;
  }

  async function deleteLibraryBrief(userId: string, briefId: string): Promise<boolean> {
    if (!Types.ObjectId.isValid(briefId)) {
      return false;
    }
    const result = await mongoose.models.LibraryBrief.deleteOne({
      _id: toObjectId(briefId),
      userId: toObjectId(userId),
    });
    return result.deletedCount > 0;
  }

  async function addLibraryFeed(
    userId: string,
    input: LibraryFeedInput,
    maxFeeds: number,
  ): Promise<LibraryFeedAddResult> {
    const owner = toObjectId(userId);
    const LibraryFeed = mongoose.models.LibraryFeed;
    const existing = (await LibraryFeed.findOne({
      userId: owner,
      feedUrl: input.feedUrl,
    }).lean()) as unknown as ILibraryFeed | null;
    if (existing) {
      return { status: 'exists', feed: toFeedRecord(existing) };
    }
    if ((await LibraryFeed.countDocuments({ userId: owner })) >= maxFeeds) {
      return { status: 'limit' };
    }
    const created = await LibraryFeed.findOneAndUpdate(
      { userId: owner, feedUrl: input.feedUrl },
      {
        $setOnInsert: {
          userId: owner,
          feedUrl: input.feedUrl,
          title: input.title,
          ...(input.siteUrl ? { siteUrl: input.siteUrl } : {}),
          seenKeys: [],
        },
      },
      { upsert: true, new: true },
    ).lean();
    return { status: 'added', feed: toFeedRecord(created as unknown as ILibraryFeed) };
  }

  async function listLibraryFeeds(userId: string): Promise<LibraryFeedRecord[]> {
    const docs = (await mongoose.models.LibraryFeed.find({ userId: toObjectId(userId) })
      .sort({ createdAt: -1, _id: -1 })
      .lean()) as unknown as ILibraryFeed[];
    return docs.map(toFeedRecord);
  }

  async function getLibraryFeed(userId: string, id: string): Promise<LibraryFeedState | null> {
    if (!Types.ObjectId.isValid(id)) {
      return null;
    }
    const doc = (await mongoose.models.LibraryFeed.findOne({
      _id: toObjectId(id),
      userId: toObjectId(userId),
    }).lean()) as unknown as ILibraryFeed | null;
    return doc ? toFeedState(doc) : null;
  }

  async function recordLibraryFeedRefresh(
    userId: string,
    id: string,
    refresh: LibraryFeedRefreshRecord,
  ): Promise<boolean> {
    if (!Types.ObjectId.isValid(id)) {
      return false;
    }
    const filter = { _id: toObjectId(id), userId: toObjectId(userId) };
    const LibraryFeed = mongoose.models.LibraryFeed;
    const set: Record<string, unknown> = { lastRefreshedAt: new Date() };
    const unset: Record<string, 1> = {};
    if (refresh.title) {
      set.title = refresh.title;
    }
    if (refresh.etag === null) {
      unset.etag = 1;
    } else if (refresh.etag !== undefined) {
      set.etag = refresh.etag;
    }
    if (refresh.lastModified === null) {
      unset.lastModified = 1;
    } else if (refresh.lastModified !== undefined) {
      set.lastModified = refresh.lastModified;
    }
    const update: Record<string, unknown> = {
      $set: set,
      ...(refresh.newKeys.length > 0
        ? { $push: { seenKeys: { $each: refresh.newKeys, $slice: -MAX_SEEN_KEYS } } }
        : {}),
      ...(Object.keys(unset).length > 0 ? { $unset: unset } : {}),
    };
    const result = await LibraryFeed.updateOne(filter, update);
    return result.matchedCount > 0;
  }

  async function deleteLibraryFeed(userId: string, id: string): Promise<boolean> {
    if (!Types.ObjectId.isValid(id)) {
      return false;
    }
    const result = await mongoose.models.LibraryFeed.deleteOne({
      _id: toObjectId(id),
      userId: toObjectId(userId),
    });
    return result.deletedCount > 0;
  }

  async function rotateLibraryInbox(userId: string, tokenHash: string): Promise<LibraryInboxInfo> {
    const doc = (await mongoose.models.LibraryInbox.findOneAndUpdate(
      { userId: toObjectId(userId) },
      { $set: { tokenHash } },
      { new: true, upsert: true, setDefaultsOnInsert: true },
    ).lean()) as unknown as ILibraryInbox;
    return { createdAt: doc.updatedAt };
  }

  async function getLibraryInbox(userId: string): Promise<LibraryInboxInfo | null> {
    const doc = (await mongoose.models.LibraryInbox.findOne({
      userId: toObjectId(userId),
    }).lean()) as unknown as ILibraryInbox | null;
    return doc ? { createdAt: doc.updatedAt } : null;
  }

  async function deleteLibraryInbox(userId: string): Promise<boolean> {
    const result = await mongoose.models.LibraryInbox.deleteOne({ userId: toObjectId(userId) });
    return result.deletedCount > 0;
  }

  async function findLibraryInboxOwner(tokenHash: string): Promise<LibraryInboxOwner | null> {
    const doc = (await runAsSystem(async () =>
      mongoose.models.LibraryInbox.findOne({ tokenHash }).lean(),
    )) as unknown as ILibraryInbox | null;
    if (!doc) {
      return null;
    }
    return {
      userId: doc.userId.toString(),
      ...(doc.tenantId ? { tenantId: doc.tenantId } : {}),
    };
  }

  async function deleteAllLibraryData(userId: string): Promise<LibraryDataDeleteResult> {
    const owner = toObjectId(userId);
    const [
      documents,
      highlights,
      progress,
      units,
      resources,
      sources,
      folders,
      feeds,
      inboxes,
      views,
      shares,
      sessions,
    ] = await Promise.all([
      mongoose.models.LibraryDocument.deleteMany({ userId: owner }),
      mongoose.models.LibraryHighlight.deleteMany({ userId: owner }),
      mongoose.models.LibraryProgress.deleteMany({ userId: owner }),
      mongoose.models.LibraryUnit.deleteMany({ userId: owner }),
      mongoose.models.LibraryResource.deleteMany({ userId: owner }),
      mongoose.models.LibrarySource.deleteMany({ userId: owner }),
      mongoose.models.LibraryFolder.deleteMany({ userId: owner }),
      mongoose.models.LibraryFeed.deleteMany({ userId: owner }),
      mongoose.models.LibraryInbox.deleteMany({ userId: owner }),
      mongoose.models.LibraryView.deleteMany({ userId: owner }),
      mongoose.models.LibraryShare.deleteMany({ userId: owner }),
      mongoose.models.LibrarySession.deleteMany({ userId: owner }),
    ]);
    return {
      documents: documents.deletedCount,
      highlights: highlights.deletedCount,
      progress: progress.deletedCount,
      units: units.deletedCount,
      resources: resources.deletedCount,
      sources: sources.deletedCount,
      folders: folders.deletedCount,
      feeds: feeds.deletedCount,
      inboxes: inboxes.deletedCount,
      views: views.deletedCount,
      shares: shares.deletedCount,
      sessions: sessions.deletedCount,
    };
  }

  const EMPTY_HASH = createHash('sha256').update('').digest('hex');
  const MANUAL_BATCH = 500;

  /** The upsert that adds a tracked-by-hand book once, keyed by where it came from or by a fresh name. */
  function manualBookOp(owner: Types.ObjectId, book: LibraryManualBookInput, now: Date) {
    const urlKey = createHash('sha256')
      .update(`manual:${book.externalId ?? randomBytes(SHARE_TOKEN_BYTES).toString('hex')}`)
      .digest('hex');
    const finished = book.readingStatus === 'finished';
    return {
      urlKey,
      op: {
        updateOne: {
          filter: { userId: owner, urlKey },
          update: {
            $setOnInsert: {
              userId: owner,
              urlKey,
              normalizedUrl: `manual://${urlKey.slice(0, 16)}`,
              kind: 'manual',
              title: book.title,
              ...(book.byline ? { byline: book.byline } : {}),
              ...(book.pages ? { pages: book.pages } : {}),
              contentHtml: '',
              text: '',
              contentHash: EMPTY_HASH,
              wordCount: 0,
              readingMinutes: 0,
              unitCount: 0,
              toc: [],
              location: book.location ?? 'inbox',
              tags: book.tags ?? [],
              ...(book.readingStatus ? { readingStatus: book.readingStatus } : {}),
              ...(book.rating ? { rating: book.rating } : {}),
              ...(finished ? { finishedAt: book.finishedAt ?? now } : {}),
              fetchedAt: now,
            },
          },
          upsert: true,
        },
      },
    };
  }

  async function importLibraryManualBooks(
    userId: string,
    books: LibraryManualBookInput[],
  ): Promise<{ created: number; existing: number }> {
    const owner = toObjectId(userId);
    const now = new Date();
    let created = 0;
    for (let i = 0; i < books.length; i += MANUAL_BATCH) {
      const ops = books.slice(i, i + MANUAL_BATCH).map((book) => manualBookOp(owner, book, now).op);
      const result = await tenantSafeBulkWrite(mongoose.models.LibraryDocument, ops);
      created += result.upsertedCount;
    }
    return { created, existing: books.length - created };
  }

  async function createLibraryManualBook(
    userId: string,
    book: LibraryManualBookInput,
  ): Promise<LibraryDocumentSummary> {
    const owner = toObjectId(userId);
    const { urlKey, op } = manualBookOp(owner, book, new Date());
    await tenantSafeBulkWrite(mongoose.models.LibraryDocument, [op]);
    const doc = (await mongoose.models.LibraryDocument.findOne(
      { userId: owner, urlKey },
      SUMMARY_PROJECTION,
    ).lean()) as unknown as ILibraryDocument;
    return toSummary(doc);
  }

  function toSessionRecord(session: ILibrarySession): LibrarySessionRecord {
    return {
      id: session.sid,
      documentId: session.documentId.toString(),
      kind: session.kind,
      startedAt: session.startedAt,
      endedAt: session.endedAt,
      activeSeconds: session.activeSeconds,
      words: session.words,
    };
  }

  function wholeNumber(value: number, max: number): number {
    return Number.isFinite(value) ? Math.min(max, Math.max(0, Math.floor(value))) : 0;
  }

  async function ownsDocument(userId: string, documentId: string): Promise<boolean> {
    if (!Types.ObjectId.isValid(documentId)) {
      return false;
    }
    return Boolean(
      await mongoose.models.LibraryDocument.exists({
        _id: toObjectId(documentId),
        userId: toObjectId(userId),
      }),
    );
  }

  async function saveLibrarySession(
    userId: string,
    documentId: string,
    sid: string,
    input: LibrarySessionInput,
    now: Date = new Date(),
  ): Promise<LibrarySessionRecord | null> {
    if (!SESSION_SID.test(sid) || !(await ownsDocument(userId, documentId))) {
      return null;
    }
    const owner = toObjectId(userId);
    const doc = toObjectId(documentId);
    const Session = mongoose.models.LibrarySession;
    const existing = (await Session.findOne({
      userId: owner,
      sid,
    }).lean()) as unknown as ILibrarySession | null;
    if (existing && existing.documentId.toString() !== doc.toString()) {
      return null;
    }
    // The start is what the reader first said, kept within the last half day and not in the future.
    const asked = input.startedAt.getTime();
    const startedAt =
      existing?.startedAt ??
      new Date(
        Number.isFinite(asked)
          ? Math.min(now.getTime(), Math.max(now.getTime() - MAX_SESSION_AGE_MS, asked))
          : now.getTime(),
      );
    const allowed = Math.min(
      MAX_SESSION_SECONDS,
      Math.floor((now.getTime() - startedAt.getTime()) / 1000) + SESSION_CLOCK_SLACK_SECONDS,
    );
    const activeSeconds = wholeNumber(input.activeSeconds, Math.max(0, allowed));
    const words = wholeNumber(input.words, activeSeconds * MAX_WORDS_PER_SECOND);
    const write = () =>
      Session.findOneAndUpdate(
        { userId: owner, sid },
        {
          $setOnInsert: { documentId: doc, kind: 'auto', startedAt },
          $set: { endedAt: now },
          $max: { activeSeconds, words },
        },
        { upsert: true, new: true },
      ).lean() as unknown as Promise<ILibrarySession>;
    try {
      return toSessionRecord(await write());
    } catch (error) {
      // Two reports for a new session at once: the second finds the first and updates it.
      if ((error as { code?: number }).code === 11000) {
        return toSessionRecord(await write());
      }
      throw error;
    }
  }

  async function addLibraryManualSession(
    userId: string,
    documentId: string,
    input: LibraryManualSessionInput,
    now: Date = new Date(),
  ): Promise<LibrarySessionRecord | null> {
    if (!(await ownsDocument(userId, documentId))) {
      return null;
    }
    const seconds = wholeNumber(input.minutes, MAX_MANUAL_MINUTES) * 60;
    if (seconds === 0) {
      return null;
    }
    const asked = input.date?.getTime();
    const startedAt = new Date(
      asked !== undefined && Number.isFinite(asked)
        ? Math.min(now.getTime(), asked)
        : now.getTime(),
    );
    const doc = (await mongoose.models.LibrarySession.create({
      userId: toObjectId(userId),
      documentId: toObjectId(documentId),
      sid: randomBytes(SHARE_TOKEN_BYTES).toString('base64url'),
      kind: 'manual',
      startedAt,
      endedAt: new Date(startedAt.getTime() + seconds * 1000),
      activeSeconds: seconds,
      words: wholeNumber(input.words ?? 0, MAX_MANUAL_WORDS),
    })) as unknown as ILibrarySession;
    return toSessionRecord(doc);
  }

  async function getLibrarySessions(
    userId: string,
    documentId: string,
    limit: number,
  ): Promise<LibrarySessionSummary> {
    const empty = { sessions: [], totals: { seconds: 0, words: 0, sessions: 0 } };
    if (!Types.ObjectId.isValid(documentId)) {
      return empty;
    }
    const match = { userId: toObjectId(userId), documentId: toObjectId(documentId) };
    const Session = mongoose.models.LibrarySession;
    const [rows, totals] = await Promise.all([
      Session.find(match).sort({ startedAt: -1 }).limit(limit).lean() as unknown as Promise<
        ILibrarySession[]
      >,
      Session.aggregate([
        { $match: match },
        {
          $group: {
            _id: null,
            seconds: { $sum: '$activeSeconds' },
            words: { $sum: '$words' },
            sessions: { $sum: 1 },
          },
        },
      ]) as Promise<Array<{ seconds: number; words: number; sessions: number }>>,
    ]);
    const total = totals[0];
    return {
      sessions: rows.map(toSessionRecord),
      totals: total
        ? { seconds: total.seconds, words: total.words, sessions: total.sessions }
        : empty.totals,
    };
  }

  async function deleteLibrarySession(
    userId: string,
    documentId: string,
    sid: string,
  ): Promise<boolean> {
    if (!Types.ObjectId.isValid(documentId)) {
      return false;
    }
    const result = await mongoose.models.LibrarySession.deleteOne({
      userId: toObjectId(userId),
      documentId: toObjectId(documentId),
      sid,
    });
    return result.deletedCount > 0;
  }

  /** Minutes east of UTC, from the browser's minutes behind UTC; none that make sense means UTC. */
  function eastMinutesOf(offsetMinutes: number | undefined): number {
    const usable =
      typeof offsetMinutes === 'number' &&
      Number.isInteger(offsetMinutes) &&
      Math.abs(offsetMinutes) <= 14 * 60;
    return usable ? -offsetMinutes : 0;
  }

  /** `+HH:MM`, the form a MongoDB date operator takes. */
  function timezoneOf(eastMinutes: number): string {
    const abs = Math.abs(eastMinutes);
    const hh = String(Math.floor(abs / 60)).padStart(2, '0');
    const mm = String(abs % 60).padStart(2, '0');
    return `${eastMinutes < 0 ? '-' : '+'}${hh}:${mm}`;
  }

  async function getLibraryReadingStats(
    userId: string,
    options: { days: number; offsetMinutes?: number; now?: Date },
  ): Promise<LibraryReadingStats> {
    const now = options.now ?? new Date();
    const days = Math.min(366, Math.max(1, Math.floor(options.days)));
    const east = eastMinutesOf(options.offsetMinutes);
    const timezone = timezoneOf(east);
    const eastMs = east * 60_000;
    // The person's calendar: shift by their offset, read the date off, and shift back for the query.
    const localNow = new Date(now.getTime() + eastMs);
    const todayLocal = Date.UTC(
      localNow.getUTCFullYear(),
      localNow.getUTCMonth(),
      localNow.getUTCDate(),
    );
    const firstLocal = todayLocal - (days - 1) * DAY_MS;
    const since = new Date(firstLocal - eastMs);
    const owner = toObjectId(userId);
    const match = { userId: owner, startedAt: { $gte: since } };
    const Session = mongoose.models.LibrarySession;
    const [perDay, overall, finished] = await Promise.all([
      Session.aggregate([
        { $match: match },
        {
          $group: {
            _id: { $dateToString: { format: '%Y-%m-%d', date: '$startedAt', timezone } },
            seconds: { $sum: '$activeSeconds' },
            words: { $sum: '$words' },
            sessions: { $sum: 1 },
          },
        },
      ]) as Promise<Array<{ _id: string; seconds: number; words: number; sessions: number }>>,
      Session.aggregate([
        { $match: match },
        {
          $group: {
            _id: null,
            documents: { $addToSet: '$documentId' },
            longest: { $max: '$activeSeconds' },
          },
        },
      ]) as Promise<Array<{ documents: unknown[]; longest: number }>>,
      mongoose.models.LibraryDocument.countDocuments({
        userId: owner,
        finishedAt: { $gte: since },
      }),
    ]);
    const byDate = new Map(perDay.map((row) => [row._id, row]));
    const list: LibraryReadingDay[] = [];
    for (let i = 0; i < days; i++) {
      const date = new Date(firstLocal + i * DAY_MS).toISOString().slice(0, 10);
      const row = byDate.get(date);
      list.push({
        date,
        seconds: row?.seconds ?? 0,
        words: row?.words ?? 0,
        sessions: row?.sessions ?? 0,
      });
    }
    return {
      days: list,
      totals: {
        seconds: list.reduce((sum, day) => sum + day.seconds, 0),
        words: list.reduce((sum, day) => sum + day.words, 0),
        sessions: list.reduce((sum, day) => sum + day.sessions, 0),
        documents: overall[0]?.documents.length ?? 0,
        finished,
      },
      longestSessionSeconds: overall[0]?.longest ?? 0,
    };
  }

  function toShareRecord(share: ILibraryShare): LibraryShareRecord {
    return {
      token: share.token,
      includeHighlights: share.includeHighlights,
      createdAt: share.createdAt,
    };
  }

  async function getLibraryShare(
    userId: string,
    documentId: string,
  ): Promise<LibraryShareRecord | null> {
    if (!Types.ObjectId.isValid(documentId)) {
      return null;
    }
    const share = (await mongoose.models.LibraryShare.findOne({
      userId: toObjectId(userId),
      documentId: toObjectId(documentId),
    }).lean()) as unknown as ILibraryShare | null;
    return share ? toShareRecord(share) : null;
  }

  async function upsertLibraryShare(
    userId: string,
    documentId: string,
    options: { includeHighlights: boolean },
  ): Promise<LibraryShareRecord | null> {
    if (!Types.ObjectId.isValid(documentId)) {
      return null;
    }
    const owner = toObjectId(userId);
    const doc = toObjectId(documentId);
    // Only a document the person owns can be shared.
    // Only a document the person owns can be shared, and a book tracked by hand has nothing to show.
    if (
      !(await mongoose.models.LibraryDocument.exists({
        _id: doc,
        userId: owner,
        kind: { $ne: 'manual' },
      }))
    ) {
      return null;
    }
    const share = (await mongoose.models.LibraryShare.findOneAndUpdate(
      { userId: owner, documentId: doc },
      {
        $set: { includeHighlights: options.includeHighlights },
        $setOnInsert: { token: randomBytes(SHARE_TOKEN_BYTES).toString('base64url') },
      },
      { upsert: true, new: true },
    ).lean()) as unknown as ILibraryShare;
    return toShareRecord(share);
  }

  async function deleteLibraryShare(userId: string, documentId: string): Promise<boolean> {
    if (!Types.ObjectId.isValid(documentId)) {
      return false;
    }
    const result = await mongoose.models.LibraryShare.deleteOne({
      userId: toObjectId(userId),
      documentId: toObjectId(documentId),
    });
    return result.deletedCount > 0;
  }

  async function findLibraryShareByToken(token: string): Promise<LibraryShareTarget | null> {
    if (typeof token !== 'string' || token.length < 16 || token.length > 64) {
      return null;
    }
    // The visitor has no tenant, so this one lookup reads across them, as the newsletter address does.
    const share = (await runAsSystem(async () =>
      mongoose.models.LibraryShare.findOne({ token }).lean(),
    )) as unknown as ILibraryShare | null;
    if (!share) {
      return null;
    }
    return {
      userId: share.userId.toString(),
      documentId: share.documentId.toString(),
      includeHighlights: share.includeHighlights,
      ...(share.tenantId ? { tenantId: share.tenantId } : {}),
    };
  }

  /**
   * Admin-only owner lookup: one User read for the given ids. The map holds
   * only users that still exist, so a missing key means the owner is gone.
   */
  type LibraryOwnerMap = Map<string, { email: string | null; name: string | null }>;

  async function findLibraryOwners(userIds: string[]): Promise<LibraryOwnerMap> {
    const owners: LibraryOwnerMap = new Map();
    const unique = [...new Set(userIds)].filter((id) => Types.ObjectId.isValid(id));
    if (unique.length === 0) {
      return owners;
    }
    const User = mongoose.models.User as Model<IUser>;
    const docs = (await User.find(
      { _id: { $in: unique.map(toObjectId) } },
      'name username email',
    ).lean()) as unknown as Array<Pick<IUser, '_id' | 'name' | 'username' | 'email'>>;
    for (const user of docs) {
      owners.set(String(user._id), {
        email: user.email ?? null,
        name: user.name || user.username || null,
      });
    }
    return owners;
  }

  /** Admin-only orphan check: every user id that still exists. */
  async function listLibraryOwnerIds(): Promise<Set<string>> {
    const User = mongoose.models.User as Model<IUser>;
    const docs = (await User.find({}, '_id').lean()) as unknown as Array<Pick<IUser, '_id'>>;
    return new Set(docs.map((user) => String(user._id)));
  }

  function toAdminDocument(doc: ILibraryDocument, owners: LibraryOwnerMap): AdminLibraryDocument {
    const ownerId = String(doc.userId);
    const owner = owners.get(ownerId);
    return {
      ...toSummary(doc),
      ownerId,
      ownerEmail: owner?.email ?? null,
      ownerName: owner?.name ?? null,
      orphaned: !owners.has(ownerId),
    };
  }

  function toAdminDocumentDetail(
    doc: ILibraryDocument,
    owners: LibraryOwnerMap,
  ): AdminLibraryDocumentDetail {
    return { ...toAdminDocument(doc, owners), contentHtml: doc.contentHtml, text: doc.text };
  }

  function toAdminBrief(doc: ILibraryBrief, owners: LibraryOwnerMap): AdminLibraryBrief {
    const owner = owners.get(String(doc.userId));
    return {
      id: String(doc._id),
      userId: String(doc.userId),
      question: doc.question,
      language: doc.language,
      documentIds: (doc.documentIds ?? []).map((id) => String(id)),
      status: doc.status,
      wordCount: doc.wordCount ?? 0,
      sourcesUsed: doc.sourcesUsed ?? 0,
      costUsd: doc.costUsd ?? 0,
      inputTokens: doc.inputTokens ?? 0,
      outputTokens: doc.outputTokens ?? 0,
      error: doc.error ?? null,
      createdAt: doc.createdAt,
      updatedAt: doc.updatedAt,
      ownerEmail: owner?.email ?? null,
      ownerName: owner?.name ?? null,
    };
  }

  function toAdminBriefDetail(
    doc: ILibraryBrief,
    owners: LibraryOwnerMap,
  ): AdminLibraryBriefDetail {
    return {
      ...toAdminBrief(doc, owners),
      markdown: doc.markdown ?? null,
      html: doc.html ?? null,
    };
  }

  async function listAdminLibraryDocuments(
    query: AdminLibraryDocumentListQuery,
  ): Promise<AdminLibraryDocumentListPage> {
    const LibraryDocument = mongoose.models.LibraryDocument;
    const filter: Record<string, unknown> = {};
    if (query.owner) {
      if (!Types.ObjectId.isValid(query.owner)) {
        return { documents: [], total: 0 };
      }
      filter.userId = toObjectId(query.owner);
    }
    if (query.kind) {
      filter.kind = query.kind;
    }
    if (query.source === 'web') {
      filter['source.provider'] = { $exists: false };
    } else if (query.source) {
      filter['source.provider'] = query.source;
    }
    const sort: Record<string, 1 | -1> = { createdAt: -1, _id: -1 };
    const limit = query.limit;
    const offset = query.offset ?? 0;
    if (query.orphan === undefined) {
      const [docs, total] = await Promise.all([
        LibraryDocument.find(filter, SUMMARY_PROJECTION)
          .sort(sort)
          .skip(offset)
          .limit(limit)
          .lean(),
        LibraryDocument.countDocuments(filter),
      ]);
      const typed = docs as unknown as ILibraryDocument[];
      const owners = await findLibraryOwners(typed.map((d) => String(d.userId)));
      return { documents: typed.map((d) => toAdminDocument(d, owners)), total };
    }
    /**
     * Orphanhood is a join against the User collection, so it cannot be
     * expressed in the document filter: read the filtered set, keep the side
     * asked for, then page. Bounded by the filtered set, as the deployment's
     * orphan-balance list does with the same two-collection read.
     */
    const knownOwners = await listLibraryOwnerIds();
    const docs = (await LibraryDocument.find(filter, SUMMARY_PROJECTION)
      .sort(sort)
      .lean()) as unknown as ILibraryDocument[];
    const kept = docs.filter((d) =>
      query.orphan ? !knownOwners.has(String(d.userId)) : knownOwners.has(String(d.userId)),
    );
    const page = kept.slice(offset, offset + limit);
    const owners = await findLibraryOwners(page.map((d) => String(d.userId)));
    return { documents: page.map((d) => toAdminDocument(d, owners)), total: kept.length };
  }

  async function getAdminLibraryDocument(id: string): Promise<AdminLibraryDocumentDetail | null> {
    if (!Types.ObjectId.isValid(id)) {
      return null;
    }
    const doc = (await mongoose.models.LibraryDocument.findOne({
      _id: toObjectId(id),
    }).lean()) as unknown as ILibraryDocument | null;
    if (!doc) {
      return null;
    }
    const owners = await findLibraryOwners([String(doc.userId)]);
    return toAdminDocumentDetail(doc, owners);
  }

  async function deleteAdminLibraryDocument(
    id: string,
  ): Promise<AdminLibraryDocumentDeleteInfo | null> {
    if (!Types.ObjectId.isValid(id)) {
      return null;
    }
    const doc = (await mongoose.models.LibraryDocument.findOne(
      { _id: toObjectId(id) },
      { userId: 1, title: 1 },
    ).lean()) as unknown as Pick<ILibraryDocument, 'userId' | 'title'> | null;
    if (!doc) {
      return null;
    }
    const owner = toObjectId(String(doc.userId));
    const documentId = toObjectId(id);
    await mongoose.models.LibraryDocument.deleteOne({ _id: documentId });
    /** Same cascade as `deleteLibraryDocument`: highlights, progress, units,
     * resources, sources, shares and sessions of this document go with it. */
    await Promise.all([
      mongoose.models.LibraryHighlight.deleteMany({ userId: owner, documentId }),
      mongoose.models.LibraryProgress.deleteMany({ userId: owner, documentId }),
      mongoose.models.LibraryUnit.deleteMany({ userId: owner, documentId }),
      mongoose.models.LibraryResource.deleteMany({ userId: owner, documentId }),
      mongoose.models.LibrarySource.deleteMany({ userId: owner, documentId }),
      mongoose.models.LibraryShare.deleteMany({ userId: owner, documentId }),
      mongoose.models.LibrarySession.deleteMany({ userId: owner, documentId }),
    ]);
    return { ownerId: String(doc.userId), title: doc.title };
  }

  async function listAdminLibraryBriefs(
    query: AdminLibraryBriefListQuery,
  ): Promise<AdminLibraryBriefListPage> {
    const filter: Record<string, unknown> = {};
    if (query.owner) {
      if (!Types.ObjectId.isValid(query.owner)) {
        return { briefs: [], total: 0 };
      }
      filter.userId = toObjectId(query.owner);
    }
    if (query.date) {
      /** `date` is a UTC calendar day: the half-open day window in UTC. */
      const start = new Date(`${query.date}T00:00:00.000Z`);
      filter.createdAt = { $gte: start, $lt: new Date(start.getTime() + DAY_MS) };
    }
    const [docs, total] = await Promise.all([
      mongoose.models.LibraryBrief.find(filter, { markdown: 0, html: 0 })
        .sort({ createdAt: -1, _id: -1 })
        .skip(query.offset ?? 0)
        .limit(query.limit)
        .lean(),
      mongoose.models.LibraryBrief.countDocuments(filter),
    ]);
    const typed = docs as unknown as ILibraryBrief[];
    const owners = await findLibraryOwners(typed.map((d) => String(d.userId)));
    return { briefs: typed.map((d) => toAdminBrief(d, owners)), total };
  }

  async function getAdminLibraryBrief(id: string): Promise<AdminLibraryBriefDetail | null> {
    if (!Types.ObjectId.isValid(id)) {
      return null;
    }
    const doc = (await mongoose.models.LibraryBrief.findOne({
      _id: toObjectId(id),
    }).lean()) as unknown as ILibraryBrief | null;
    if (!doc) {
      return null;
    }
    const owners = await findLibraryOwners([String(doc.userId)]);
    return toAdminBriefDetail(doc, owners);
  }

  async function listAdminLibraryShares(query: {
    limit: number;
    offset?: number;
  }): Promise<AdminLibraryShareListPage> {
    const [shares, total] = await Promise.all([
      mongoose.models.LibraryShare.find({})
        .sort({ createdAt: -1, _id: -1 })
        .skip(query.offset ?? 0)
        .limit(query.limit)
        .lean(),
      mongoose.models.LibraryShare.countDocuments({}),
    ]);
    const typed = shares as unknown as ILibraryShare[];
    const docIds = [...new Set(typed.map((s) => String(s.documentId)))].filter((id) =>
      Types.ObjectId.isValid(id),
    );
    const titles = new Map<string, string>();
    if (docIds.length > 0) {
      const docs = (await mongoose.models.LibraryDocument.find(
        { _id: { $in: docIds.map(toObjectId) } },
        'title',
      ).lean()) as unknown as Array<Pick<ILibraryDocument, '_id' | 'title'>>;
      for (const d of docs) {
        titles.set(String(d._id), d.title);
      }
    }
    const owners = await findLibraryOwners(typed.map((s) => String(s.userId)));
    const links: AdminLibraryShareRow[] = typed.map((s) => ({
      id: String(s._id),
      documentId: String(s.documentId),
      documentTitle: titles.get(String(s.documentId)) ?? null,
      ownerId: String(s.userId),
      ownerEmail: owners.get(String(s.userId))?.email ?? null,
      token: s.token,
      createdAt: s.createdAt,
    }));
    return { links, total };
  }

  async function deleteAdminLibraryShare(id: string): Promise<AdminLibraryShareDeleteInfo | null> {
    if (!Types.ObjectId.isValid(id)) {
      return null;
    }
    const share = (await mongoose.models.LibraryShare.findOne({
      _id: toObjectId(id),
    }).lean()) as unknown as ILibraryShare | null;
    if (!share) {
      return null;
    }
    const doc = (await mongoose.models.LibraryDocument.findOne(
      { _id: share.documentId },
      'title',
    ).lean()) as unknown as Pick<ILibraryDocument, 'title'> | null;
    /** Withdrawing a public link is deleting its row — the same mechanism as
     * `deleteLibraryShare`, looked up by share id instead of (owner, document). */
    await mongoose.models.LibraryShare.deleteOne({ _id: toObjectId(id) });
    return {
      ownerId: String(share.userId),
      documentId: String(share.documentId),
      documentTitle: doc?.title ?? null,
    };
  }

  return {
    saveLibraryDocument,
    saveLibraryBook,
    getLibraryDocument,
    getLibraryDocumentByUrlKey,
    listLibraryDocumentsByIds,
    listLibraryUnits,
    getLibraryUnit,
    setLibraryThumbnail,
    getLibraryResource,
    saveLibraryUnitText,
    createLibraryFolder,
    listLibraryFolders,
    renameLibraryFolder,
    deleteLibraryFolder,
    createLibraryView,
    listLibraryViews,
    renameLibraryView,
    deleteLibraryView,
    saveLibrarySource,
    getLibrarySource,
    deleteLibrarySource,
    listLibraryDocuments,
    searchLibraryDocuments,
    countLibraryDocuments,
    updateLibraryDocument,
    deleteLibraryDocument,
    createLibraryHighlight,
    listLibraryHighlights,
    updateLibraryHighlight,
    deleteLibraryHighlight,
    rotateLibraryInbox,
    getLibraryInbox,
    deleteLibraryInbox,
    findLibraryInboxOwner,
    listLibraryReviewHighlights,
    countLibraryReviewedSince,
    markLibraryHighlightReviewed,
    reanchorLibraryHighlights,
    getLibraryProgress,
    setLibraryProgress,
    createLibraryBrief,
    updateLibraryBrief,
    listLibraryBriefs,
    getLibraryBrief,
    deleteLibraryBrief,
    addLibraryFeed,
    listLibraryFeeds,
    getLibraryFeed,
    recordLibraryFeedRefresh,
    deleteLibraryFeed,
    deleteAllLibraryData,
    getLibraryShare,
    upsertLibraryShare,
    deleteLibraryShare,
    findLibraryShareByToken,
    listAdminLibraryDocuments,
    getAdminLibraryDocument,
    deleteAdminLibraryDocument,
    listAdminLibraryBriefs,
    getAdminLibraryBrief,
    listAdminLibraryShares,
    deleteAdminLibraryShare,
    importLibraryManualBooks,
    createLibraryManualBook,
    saveLibrarySession,
    addLibraryManualSession,
    getLibrarySessions,
    deleteLibrarySession,
    getLibraryReadingStats,
  };
}
