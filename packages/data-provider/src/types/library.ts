/** The reading library: saved articles, PDFs and EPUBs, their highlights, and reading position. */

export type TLibraryLocation = 'inbox' | 'later' | 'archive' | 'feed';
/** `manual` is a book read somewhere else and tracked here by hand; it has no text. `video` is a Skyloom clip: its file lives on disk, played from the media route. */
export type TLibraryKind = 'article' | 'pdf' | 'epub' | 'manual' | 'video';
export type TLibraryReadingStatus = 'want' | 'reading' | 'finished' | 'dropped';
export type TLibraryHighlightColor = 'yellow' | 'blue' | 'green' | 'red' | 'purple';

export type TLibraryTocEntry = {
  title: string;
  depth: number;
  /** Chapter (EPUB) or page (PDF) the entry points at; absent when it points nowhere. */
  unitIndex?: number;
  fragment?: string;
};

/** A document without its text, which is what listings and search return. */
export type TLibraryDocumentSummary = {
  id: string;
  urlKey: string;
  normalizedUrl: string;
  kind: TLibraryKind;
  title: string;
  byline?: string;
  siteName?: string;
  lang?: string;
  publishedTime?: string;
  contentHash: string;
  /** The person changed the title or author; the page's own can be put back. */
  metaEdited?: boolean;
  /** The opening of the text, for a line under the title in a list. Absent on older documents. */
  excerpt?: string;
  /** The person's own note on the document. */
  note?: string;
  /** A short summary the person keeps with the document. */
  summary?: string;
  wordCount: number;
  readingMinutes: number;
  /** Chapters (EPUB) or pages (PDF); 0 for an article. */
  unitCount: number;
  /** Pages of a book tracked by hand, when known. */
  pages?: number;
  toc: TLibraryTocEntry[];
  /** A PDF with almost no text: probably scanned images. */
  needsOcr?: boolean;
  /** A PDF with more pages than were read. */
  truncated?: boolean;
  /** Path of the stored picture to show beside the document, fetched like a book's image. */
  thumbnailPath?: string;
  /** The original PDF is stored, so a page can be shown as the page itself. */
  hasSource: boolean;
  location: TLibraryLocation;
  /** Where the person is with it; unset until they say, or start reading it. */
  readingStatus?: TLibraryReadingStatus;
  /** Whole stars, 1 to 5. */
  rating?: number;
  /** When it was marked finished. */
  finishedAt?: string;
  tags: string[];
  /** The folder it is filed in, if any. */
  folderId?: string;
  fetchedAt: string;
  createdAt: string;
  updatedAt: string;
};

/** What can be changed on a saved document. */
export type TLibraryDocumentPatch = {
  location?: TLibraryLocation;
  tags?: string[];
  folderId?: string | null;
  title?: string;
  /** Null or empty takes the author off. */
  byline?: string | null;
  /** Puts back the title and author the page itself gave. */
  restoreMeta?: true;
  /** Empty removes the note, or the summary. */
  note?: string;
  summary?: string;
  /** Null clears it. */
  readingStatus?: TLibraryReadingStatus | null;
  /** Whole stars, 1 to 5; null clears it. */
  rating?: number | null;
};

/** An article with its text. Highlight offsets are `textContent` offsets of `contentHtml`. */
export type TLibraryDocument = TLibraryDocumentSummary & {
  contentHtml: string;
  text: string;
};

export type TLibraryUnitSummary = {
  index: number;
  kind: 'chapter' | 'page';
  title?: string;
  wordCount: number;
  contentHash: string;
};

/** One chapter or page. An EPUB chapter anchors on `text`/`contentHtml`; a PDF page anchors on its reflowed `text`. */
export type TLibraryUnit = TLibraryUnitSummary & {
  documentId: string;
  contentHtml: string;
  text: string;
};

export type TLibraryAnchor = {
  exact: string;
  prefix: string;
  suffix: string;
  start: number;
  end: number;
};

export type TLibraryHighlight = {
  id: string;
  documentId: string;
  anchor: TLibraryAnchor;
  color: TLibraryHighlightColor;
  note?: string;
  tags: string[];
  unit?: { kind: 'chapter' | 'page'; index: number };
  contentHash: string;
  /** The text changed and this passage could not be found again; it is kept, not shown in place. */
  orphaned: boolean;
  createdAt: string;
  updatedAt: string;
};

export type TLibraryProgress = {
  documentId: string;
  unitIndex?: number;
  textOffset: number;
  contentHash: string;
  updatedAt: string;
};

export type TLibrarySort = 'updated' | 'created' | 'title' | 'shortest' | 'longest';

export type TLibraryListParams = {
  q?: string;
  location?: TLibraryLocation;
  /** Only documents carrying this tag. */
  tag?: string;
  /** A folder id, or `none` for documents in no folder. */
  folder?: string;
  kind?: TLibraryKind;
  /** A reading status, or `none` for documents with none. */
  status?: TLibraryReadingStatus | 'none';
  sort?: TLibrarySort;
  limit?: number;
  skip?: number;
};

export type TLibraryListResponse = { documents: TLibraryDocumentSummary[] };

/** A saved article or a book's listing: a book carries `units` and no text. */
export type TLibraryDocumentResponse =
  | {
      document: TLibraryDocument;
      units?: undefined;
      highlights: TLibraryHighlight[];
      progress: TLibraryProgress | null;
    }
  | {
      document: TLibraryDocumentSummary;
      units: TLibraryUnitSummary[];
      highlights: TLibraryHighlight[];
      progress: TLibraryProgress | null;
    };

export type TLibrarySaveRequest = { url: string; html?: string; location?: TLibraryLocation };

export type TLibrarySaveResponse = {
  document: TLibraryDocumentSummary;
  created: boolean;
  reanchored?: { kept: number; orphaned: number };
};

export type TLibraryReviewItem = {
  highlight: TLibraryHighlight;
  document: Pick<TLibraryDocumentSummary, 'id' | 'title' | 'siteName' | 'kind'>;
};

/** One day's review of old highlights. */
export type TLibraryDailyReview = {
  items: TLibraryReviewItem[];
  /** Highlights gone through since the day began. */
  reviewedToday: number;
  /** How many make up the day's review, counting any "review more". */
  goal: number;
};

/** What to run the chat on, and which chapter or page to ask about (leave out for an article or the book). */
export type TLibraryChatRequest = { endpoint?: string; model?: string; unitIndex?: number };

export type TLibraryChatResponse = { conversationId: string };

/** What the person wants to do with the whole library. */
/**
 * The model to write a summary with, run on the person's own credentials. Left out, the
 * deployment's own summary model is used, if it has one.
 */
export type TLibrarySummaryRequest = { endpoint?: string; model?: string };

/** A draft summary: it is not saved until the person keeps it. */
export type TLibrarySummaryResponse = { summary: string };
/** A stored concierge brief: Markdown + HTML, private to the person who asked for it. */
export type TLibraryBrief = {
  id: string;
  question: string;
  language: 'vi' | 'en';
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
  createdAt: string;
  updatedAt: string;
};

/** The brief language. When omitted, it is detected from the question; the question itself is never translated. */
export type TLibraryBriefRequest = {
  documentIds: string[];
  question: string;
  language?: 'vi' | 'en';
};

export type TLibraryBriefResponse = { brief: TLibraryBrief };

export type TLibraryBriefListResponse = { briefs: TLibraryBrief[] };

export type TLibraryAskMode = 'find' | 'learn' | 'research' | 'catchup' | 'recommend';

/** `topic` is required for find, learn and research. */
export type TLibraryAskRequest = {
  mode: TLibraryAskMode;
  topic?: string;
  endpoint?: string;
  model?: string;
};

export type TLibraryCount = { count: number };

/** When the person's newsletter address was made; `null` if they have none. */
export type TLibraryInbox = { createdAt: string } | null;

/** The secret that completes the newsletter address. Shown once; only a hash is kept. */
export type TLibraryInboxCreated = { token: string; createdAt: string };

export type TLibraryReviewAction = 'done' | 'mute';

export type TLibraryUnitResponse = { unit: TLibraryUnit; highlights: TLibraryHighlight[] };

export type TLibraryCreateHighlight = {
  documentId: string;
  anchor: TLibraryAnchor;
  contentHash: string;
  color?: TLibraryHighlightColor;
  note?: string;
  tags?: string[];
  unit?: { kind: 'chapter' | 'page'; index: number };
};

export type TLibraryPatchHighlight = {
  color?: TLibraryHighlightColor;
  note?: string | null;
  tags?: string[];
};

export type TLibraryFeedItem = {
  guid: string;
  url: string | null;
  title: string;
  author: string | null;
  publishedAt: string | null;
  summary: string | null;
};

export type TLibraryFeedPreview = {
  title: string;
  siteUrl: string | null;
  feedUrl: string;
  description: string | null;
  items: TLibraryFeedItem[];
};

export type TLibraryFeed = {
  id: string;
  feedUrl: string;
  title: string;
  siteUrl?: string;
  lastRefreshedAt?: string;
  createdAt: string;
};

export type TLibraryFeedRefresh = {
  /** New items saved to the Feed tab. */
  added: number;
  /** Items that could not be read; they are not tried again. */
  failed: number;
  /** Items left for a later refresh. */
  skipped: number;
  notModified: boolean;
};

export type TLibraryFollowResponse =
  | { status: 'followed'; feed: TLibraryFeed; refresh: TLibraryFeedRefresh }
  | { status: 'exists'; feed: TLibraryFeed };

/** The filters of the list that a pinned view keeps. `folder` is a folder id, or `none`. */
export type TLibraryViewFilter = {
  location?: TLibraryLocation;
  kind?: TLibraryKind;
  tag?: string;
  folder?: string;
  sort?: TLibrarySort;
};

/** A set of list filters kept under a name, shown in the sidebar. */
export type TLibraryView = {
  id: string;
  name: string;
  filter: TLibraryViewFilter;
  createdAt: string;
};

export type TLibraryFolder = {
  id: string;
  name: string;
  documentCount: number;
  createdAt: string;
};

/** A public link to a document, as its owner sees it. */
export type TLibraryShare = {
  token: string;
  includeHighlights: boolean;
  createdAt: string;
};

/** `enabled` is whether this deployment offers public links at all; `notice` is the operator's text, if any. */
export type TLibraryShareResponse = {
  enabled: boolean;
  notice?: string;
  share?: TLibraryShare | null;
};

/** A document as a visitor with a public link sees it: the text and where it came from, nothing of the owner's. */
export type TLibrarySharedDocument = Pick<
  TLibraryDocumentSummary,
  | 'id'
  | 'kind'
  | 'title'
  | 'byline'
  | 'siteName'
  | 'lang'
  | 'publishedTime'
  | 'summary'
  | 'thumbnailPath'
  | 'wordCount'
  | 'readingMinutes'
  | 'unitCount'
  | 'toc'
  | 'hasSource'
> & {
  /** The page it was saved from, when that was a web page. */
  sourceUrl?: string;
  /** Present for an article; a book's text comes a chapter or page at a time. */
  text?: string;
  contentHtml?: string;
};

/** A highlight without the owner's note and tags. */
export type TLibrarySharedHighlight = Pick<
  TLibraryHighlight,
  'id' | 'anchor' | 'color' | 'unit' | 'contentHash' | 'orphaned'
>;

export type TLibrarySharedResponse = {
  document: TLibrarySharedDocument;
  units?: TLibraryUnitSummary[];
  highlights: TLibrarySharedHighlight[];
  /** The operator's text to show above the page, such as a disclaimer. */
  notice?: string;
  /** Where to report the page. */
  reportEmail?: string;
};

export type TLibrarySharedUnitResponse = {
  unit: TLibraryUnit;
  highlights: TLibrarySharedHighlight[];
};

/** One stretch of reading a document. `auto` is kept by the reader; `manual` was logged by hand. */
export type TLibrarySession = {
  id: string;
  documentId: string;
  kind: 'auto' | 'manual';
  startedAt: string;
  endedAt: string;
  activeSeconds: number;
  words: number;
};

export type TLibrarySessionSummary = {
  sessions: TLibrarySession[];
  totals: { seconds: number; words: number; sessions: number };
};

/** What the reader reports for the session it is keeping: the totals so far. */
export type TLibrarySessionReport = {
  startedAt: string;
  activeSeconds: number;
  words: number;
};

/** Reading done elsewhere. */
export type TLibraryManualSession = {
  minutes: number;
  words?: number;
  /** An ISO date-time; now when left out. */
  date?: string;
};

export type TLibraryReadingDay = {
  /** The person's own calendar day, `YYYY-MM-DD`. */
  date: string;
  seconds: number;
  words: number;
  sessions: number;
};

export type TLibraryReadingStats = {
  days: TLibraryReadingDay[];
  totals: {
    seconds: number;
    words: number;
    sessions: number;
    documents: number;
    finished: number;
  };
  longestSessionSeconds: number;
};

/** A book to track by hand. */
export type TLibraryBookDraft = {
  title: string;
  byline?: string;
  pages?: number;
  readingStatus?: TLibraryReadingStatus;
  rating?: number;
  tags?: string[];
};

export type TLibraryGoodreadsResult = {
  created: number;
  /** Books already there from an earlier import. */
  existing: number;
  /** Rows with no title, or past the limit. */
  skipped: number;
};

export type TLibraryKindleResult = {
  /** Books whose highlights were read from the file. */
  books: number;
  /** Highlights added; ones already there from an earlier import are not counted. */
  highlights: number;
  existing: number;
  /** Highlights that came in with a note. */
  notes: number;
  skipped: number;
};
