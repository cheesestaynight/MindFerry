/**
 * Storage-engine-neutral shapes for the reading library. Like the hub types, these carry no
 * Mongoose type in any exported signature, and `data-schemas` does not import them from
 * `@librechat/api`; the service layer maps its own document shape onto these.
 */

export type LibraryLocationValue = 'inbox' | 'later' | 'archive' | 'feed';
export type LibraryKindValue = 'article' | 'pdf' | 'epub' | 'manual' | 'video';
export type LibraryReadingStatusValue = 'want' | 'reading' | 'finished' | 'dropped';
export type LibraryHighlightColorValue = 'yellow' | 'blue' | 'green' | 'red' | 'purple';

export interface LibraryAnchorRecord {
  exact: string;
  prefix: string;
  suffix: string;
  start: number;
  end: number;
}

export interface LibraryTocRecord {
  title: string;
  depth: number;
  unitIndex?: number;
  fragment?: string;
}

export interface LibraryDocumentInput {
  urlKey: string;
  normalizedUrl: string;
  /** Defaults to `article`. */
  kind?: LibraryKindValue;
  title: string;
  byline?: string;
  siteName?: string;
  lang?: string;
  publishedTime?: string;
  contentHtml: string;
  text: string;
  contentHash: string;
  wordCount: number;
  readingMinutes: number;
  unitCount?: number;
  toc?: LibraryTocRecord[];
  needsOcr?: boolean;
  truncated?: boolean;
  /** Path of a stored resource to show as the document's picture. */
  thumbnailPath?: string;
  fetchedAt: Date;
  /** Only applied when the document is new; saving a page again never moves it out of the archive. */
  location?: LibraryLocationValue;
  source?: {
    provider?: 'raindrop' | 'skyloom' | 'notion' | 'vault';
    externalId?: string;
    collectionId?: number;
    collection?: string;
    lastUpdate?: Date;
    highlights?: Array<{ text?: string; note?: string; color?: string; createdAt?: Date }>;
    /** Skyloom only: path of the clip file under the video directory. */
    mediaPath?: string;
  };
  /** Only applied when the document is new; a re-save never changes the tags the person has set. */
  tags?: string[];
}

/** A document without its body, which is what listings and search return. */
export interface LibraryDocumentSummary {
  id: string;
  urlKey: string;
  normalizedUrl: string;
  kind: LibraryKindValue;
  title: string;
  byline?: string;
  siteName?: string;
  lang?: string;
  publishedTime?: string;
  contentHash: string;
  /** The opening of the text, for a line under the title in a listing. Absent on documents saved before it existed. */
  excerpt?: string;
  /** The person's own note on the document. */
  note?: string;
  /** The person changed the title or author; the page's own can be put back. */
  metaEdited?: boolean;
  /** A short summary the person keeps with the document. */
  summary?: string;
  wordCount: number;
  readingMinutes: number;
  unitCount: number;
  /** Pages of a book tracked by hand, when known. */
  pages?: number;
  toc: LibraryTocRecord[];
  needsOcr?: boolean;
  truncated?: boolean;
  /** Path of a stored resource that is the document's picture, when it has one. */
  thumbnailPath?: string;
  /** The original PDF is kept, so its pages can be shown as images. */
  hasSource: boolean;
  source?: {
    provider?: 'raindrop' | 'skyloom' | 'notion' | 'vault';
    externalId?: string;
    collectionId?: number;
    collection?: string;
    lastUpdate?: Date;
    highlights?: Array<{ text?: string; note?: string; color?: string; createdAt?: Date }>;
    /** Skyloom only: path of the clip file under the video directory. */
    mediaPath?: string;
  };
  location: LibraryLocationValue;
  readingStatus?: LibraryReadingStatusValue;
  /** Whole stars, 1 to 5. */
  rating?: number;
  finishedAt?: Date;
  tags: string[];
  folderId?: string;
  fetchedAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

export interface LibraryDocumentRecord extends LibraryDocumentSummary {
  contentHtml: string;
  text: string;
}

export interface LibraryUnitInput {
  index: number;
  kind: 'chapter' | 'page';
  title?: string;
  contentHtml?: string;
  text: string;
  wordCount: number;
  contentHash: string;
}

/** A unit without its text, which is what a table of contents or a page list needs. */
export interface LibraryUnitSummary {
  index: number;
  kind: 'chapter' | 'page';
  title?: string;
  wordCount: number;
  contentHash: string;
}

export interface LibraryUnitRecord extends LibraryUnitSummary {
  documentId: string;
  contentHtml: string;
  text: string;
}

export type LibraryImageMediaType = 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';

export interface LibraryResourceInput {
  path: string;
  mediaType: LibraryImageMediaType;
  bytes: Uint8Array;
}

export interface LibraryResourceRecord {
  path: string;
  mediaType: LibraryImageMediaType;
  bytes: Buffer;
}

export interface LibraryBookInput extends LibraryDocumentInput {
  units: LibraryUnitInput[];
  /** Images the chapters refer to. Replaced together with the units. */
  resources?: LibraryResourceInput[];
}

export interface LibraryDocumentSaveResult {
  document: LibraryDocumentRecord;
  created: boolean;
  /** The text differs from the stored copy, so existing highlights need re-anchoring. */
  contentChanged: boolean;
}

export interface LibraryDocumentPatch {
  location?: LibraryLocationValue;
  tags?: string[];
  /** Setting the title or author keeps them through later saves of the same page. */
  title?: string;
  /** `null` or an empty string takes the author off. */
  byline?: string | null;
  /** Puts back the title and author the page itself gave, undoing the person's edits to them. */
  restoreMeta?: boolean;
  /** An empty string removes the note. */
  note?: string;
  /** An empty string removes the summary. */
  summary?: string;
  /** A folder id to file the document in, or `null` to take it out of its folder. */
  folderId?: string | null;
  /** `null` clears it. Setting `finished` records when; any other value forgets that. */
  readingStatus?: LibraryReadingStatusValue | null;
  /** Whole stars, 1 to 5; `null` clears it. */
  rating?: number | null;
}

export interface LibraryListQuery {
  location?: LibraryLocationValue;
  /** Only documents carrying this tag. */
  tag?: string;
  /** Only documents in this folder, or only those in none when `'none'`. */
  folder?: string;
  /** Only this kind of document. */
  kind?: LibraryKindValue;
  /** Only documents with this reading status, or only those with none when `'none'`. */
  status?: LibraryReadingStatusValue | 'none';
  /** Newest change first when left out. */
  sort?: LibrarySortValue;
  limit: number;
  skip?: number;
}

export type LibrarySortValue = 'updated' | 'created' | 'title' | 'shortest' | 'longest';

export interface LibraryHighlightInput {
  documentId: string;
  anchor: LibraryAnchorRecord;
  color?: LibraryHighlightColorValue;
  note?: string;
  tags?: string[];
  unit?: { kind: 'chapter' | 'page'; index: number };
  contentHash: string;
}

export interface LibraryHighlightRecord {
  id: string;
  documentId: string;
  anchor: LibraryAnchorRecord;
  color: LibraryHighlightColorValue;
  note?: string;
  tags: string[];
  unit?: { kind: 'chapter' | 'page'; index: number };
  contentHash: string;
  orphaned: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface LibraryHighlightPatch {
  color?: LibraryHighlightColorValue;
  note?: string | null;
  tags?: string[];
}

/** The outcome of re-resolving one highlight against revised text. `anchor: null` orphans it. */
export interface LibraryReanchor {
  id: string;
  anchor: LibraryAnchorRecord | null;
  contentHash: string;
}

export interface LibraryProgressRecord {
  documentId: string;
  unitIndex?: number;
  textOffset: number;
  contentHash: string;
  updatedAt: Date;
}

/** C1: one brief a user asked for, as the API sees it. Private to the user. */
export interface LibraryBriefRecord {
  id: string;
  userId: string;
  question: string;
  language: string;
  documentIds: string[];
  status: 'running' | 'ready' | 'failed';
  markdown: string | null;
  html: string | null;
  wordCount: number;
  sourcesUsed: number;
  costUsd: number;
  inputTokens: number;
  outputTokens: number;
  error: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface LibraryBriefInput {
  userId: string;
  question: string;
  language: string;
  documentIds: string[];
}

/** A book read somewhere else and tracked here by hand. It has no text. */
export interface LibraryManualBookInput {
  /** Names the book in the place it came from, so importing the same list twice adds nothing new. */
  externalId?: string;
  title: string;
  byline?: string;
  pages?: number;
  readingStatus?: LibraryReadingStatusValue;
  /** Whole stars, 1 to 5. */
  rating?: number;
  finishedAt?: Date;
  tags?: string[];
  location?: LibraryLocationValue;
}

/** One stretch of reading, as its owner sees it. */
export interface LibrarySessionRecord {
  id: string;
  documentId: string;
  kind: 'auto' | 'manual';
  startedAt: Date;
  endedAt: Date;
  activeSeconds: number;
  words: number;
}

/** What the reader reports for a session it is keeping: the totals so far, not what changed. */
export interface LibrarySessionInput {
  startedAt: Date;
  activeSeconds: number;
  words: number;
}

/** Reading done somewhere else, logged by hand. */
export interface LibraryManualSessionInput {
  minutes: number;
  words?: number;
  /** When it happened; now when left out. */
  date?: Date;
}

export interface LibrarySessionSummary {
  sessions: LibrarySessionRecord[];
  totals: { seconds: number; words: number; sessions: number };
}

export interface LibraryReadingDay {
  /** The person's own calendar day, `YYYY-MM-DD`. */
  date: string;
  seconds: number;
  words: number;
  sessions: number;
}

export interface LibraryReadingStats {
  /** One entry per day of the window, oldest first, with zeros for days nothing was read. */
  days: LibraryReadingDay[];
  totals: {
    seconds: number;
    words: number;
    sessions: number;
    /** Different documents read in the window. */
    documents: number;
    /** Documents marked finished in the window. */
    finished: number;
  };
  longestSessionSeconds: number;
}

export interface LibraryDataDeleteResult {
  documents: number;
  highlights: number;
  progress: number;
  units: number;
  resources: number;
  sources: number;
  folders: number;
  views: number;
  feeds: number;
  inboxes: number;
  shares: number;
  sessions: number;
}

/** A public link to a document, as its owner sees it. */
export interface LibraryShareRecord {
  token: string;
  includeHighlights: boolean;
  createdAt: Date;
}

/** What a public token points at: whose document, which one, and what of the owner's is shown with it. */
export interface LibraryShareTarget {
  userId: string;
  documentId: string;
  includeHighlights: boolean;
  tenantId?: string;
}

/** A person's newsletter address, as far as anyone but its holder may know: when it was made. */
export interface LibraryInboxInfo {
  createdAt: Date;
}

/** Who a newsletter address belongs to, for the unauthenticated request that arrives at it. */
export interface LibraryInboxOwner {
  userId: string;
  tenantId?: string;
}

export interface LibraryFeedRecord {
  id: string;
  feedUrl: string;
  title: string;
  siteUrl?: string;
  lastRefreshedAt?: Date;
  createdAt: Date;
}

/** What a refresh needs to remember about a feed: its validators and how many items it has seen. */
export interface LibraryFeedState extends LibraryFeedRecord {
  etag?: string;
  lastModified?: string;
  seenKeys: string[];
}

export interface LibraryFeedInput {
  feedUrl: string;
  title: string;
  siteUrl?: string;
}

export type LibraryFeedAddResult =
  | { status: 'added' | 'exists'; feed: LibraryFeedRecord }
  | { status: 'limit' };

export interface LibraryFeedRefreshRecord {
  title?: string;
  etag?: string | null;
  lastModified?: string | null;
  /** Keys to add to those already seen. */
  newKeys: string[];
}

export interface LibraryFolderRecord {
  id: string;
  name: string;
  /** Documents currently filed in it. */
  documentCount: number;
  createdAt: Date;
}

export type LibraryFolderCreateResult =
  | { status: 'created' | 'exists'; folder: LibraryFolderRecord }
  | { status: 'limit' };

/** The filters of the list that a pinned view keeps. `folder` is a folder id, or `none`. */
export interface LibraryViewFilter {
  location?: LibraryLocationValue;
  kind?: LibraryKindValue;
  tag?: string;
  folder?: string;
  sort?: LibrarySortValue;
}

export interface LibraryViewRecord {
  id: string;
  name: string;
  filter: LibraryViewFilter;
  createdAt: Date;
}

export type LibraryViewCreateResult =
  | { status: 'created' | 'exists'; view: LibraryViewRecord }
  | { status: 'limit' };

export type LibraryViewRenameResult =
  | { status: 'renamed'; view: LibraryViewRecord }
  | { status: 'exists' }
  | { status: 'not_found' };

export type LibraryFolderRenameResult =
  | { status: 'renamed'; folder: LibraryFolderRecord }
  | { status: 'not_found' }
  | { status: 'exists' };

export interface LibraryUnitTextInput {
  text: string;
  contentHash: string;
  wordCount: number;
}

export type LibraryUnitTextResult =
  | { status: 'saved'; unit: LibraryUnitRecord; needsOcr: boolean }
  | { status: 'not_found' | 'has_text' };

/* ── Admin library reads (ACCESS_ADMIN only) ────────────────────────────── */

/** A document as the admin list sees it: the summary plus its owner. */
export interface AdminLibraryDocument extends LibraryDocumentSummary {
  ownerId: string;
  ownerEmail: string | null;
  ownerName: string | null;
  /** The owner user no longer exists; the document is kept for review, never auto-deleted. */
  orphaned: boolean;
}

/** A document as the admin detail view sees it: the admin summary plus its body. */
export interface AdminLibraryDocumentDetail extends AdminLibraryDocument {
  contentHtml: string;
  text: string;
}

/** Filters for the admin document list. `source: 'web'` means no `source.provider` is set. */
export interface AdminLibraryDocumentListQuery {
  owner?: string;
  kind?: LibraryKindValue;
  source?: 'web' | 'raindrop' | 'skyloom' | 'notion' | 'vault';
  /** Only documents whose owner user no longer exists (`true`), or only owned ones (`false`). */
  orphan?: boolean;
  limit: number;
  offset?: number;
}

export interface AdminLibraryDocumentListPage {
  documents: AdminLibraryDocument[];
  total: number;
}

/** What the admin delete returns about the removed document, for the audit entry. */
export interface AdminLibraryDocumentDeleteInfo {
  ownerId: string;
  title: string;
}

/**
 * A brief as the admin list sees it: the record without its rendered body,
 * plus its owner. The list never carries `markdown`/`html`; the detail does.
 */
export interface AdminLibraryBrief extends Omit<LibraryBriefRecord, 'markdown' | 'html'> {
  ownerEmail: string | null;
  ownerName: string | null;
}

/** A brief as the admin detail view sees it: the admin brief plus its rendered body. */
export interface AdminLibraryBriefDetail extends AdminLibraryBrief {
  markdown: string | null;
  html: string | null;
}

/** Filters for the admin brief list. `date` is a UTC calendar day (`YYYY-MM-DD`). */
export interface AdminLibraryBriefListQuery {
  owner?: string;
  date?: string;
  limit: number;
  offset?: number;
}

export interface AdminLibraryBriefListPage {
  briefs: AdminLibraryBrief[];
  total: number;
}

/**
 * One public link (a `LibraryShare` row) as the admin list stores it. The
 * `token` stays server-side: the HTTP layer turns it into the public `url`
 * and never sends the token itself.
 */
export interface AdminLibraryShareRow {
  id: string;
  documentId: string;
  documentTitle: string | null;
  ownerId: string;
  ownerEmail: string | null;
  token: string;
  createdAt: Date;
}

export interface AdminLibraryShareListPage {
  links: AdminLibraryShareRow[];
  total: number;
}

/** What the admin revoke returns about the withdrawn link, for the audit entry. */
export interface AdminLibraryShareDeleteInfo {
  ownerId: string;
  documentId: string;
  documentTitle: string | null;
}

/** A public link as the admin dashboard consumes it: the share's public URL, no token. */
export interface AdminPublicLink {
  id: string;
  documentId: string;
  documentTitle: string | null;
  ownerId: string;
  ownerEmail: string | null;
  url: string | null;
  createdAt: Date;
}
