/**
 * Public surface of the reading library. The ingestion internals (`core.ts`) stay private: names
 * like `similarity` or `FetchError` are too generic to export from the package root.
 */
export {
  isLibraryEnabled,
  getLibraryIsolation,
  getLibraryKeepPdfOriginals,
  getLibrarySharing,
  getLibraryAutoTag,
  getLibraryReviewPerDay,
  getLibraryChatMaxChars,
  getLibrarySummaryModel,
  getLibraryCostCaps,
  getLibraryBrief,
} from './config';
export type { LibraryBriefConfig } from './config';
export { createLibraryService } from './service';
export { createLibraryTextGenerator, LibraryModelError } from './llm';
export { buildBrief, buildExtractPrompt, countWords, buildSynthesizePrompt, parseExtract, renderBriefHtml, renderBriefMarkdown, renderSourceTable, selectBriefSources, verifyBriefMarkdown, BRIEF_DEFAULT_COST_CAP_USD, BRIEF_ENDPOINT, BRIEF_MAX_BODY_WORDS, BRIEF_MAX_QUOTE_WORDS, BRIEF_MAX_SOURCES, BRIEF_MODEL, BRIEF_SECTION_HEADINGS, BRIEF_TIME_ZONE, briefHeadings, briefLanguageName, briefSynthesisLabel, formatBriefDate, isSynthesisLine, localizeBriefHeadings, resolveBriefLanguage } from './brief';
export type { BriefBuildOptions, BriefCost, BriefExtract, BriefExtractQuote, BriefHighlight, BriefLanguage, BriefResult, BriefSourceInput, BriefSourceSelection, BriefVerification } from './brief';
export type { LibraryTextGenerator } from './llm';
export { startOfDay as startOfReviewDay } from './review';
export type { DailyReview, ReviewItem, ReviewAction } from './review';
export type {
  LibraryService,
  LibraryServiceDeps,
  SaveResult,
  CreateHighlightOutcome,
} from './service';
export {
  createLibraryIngest,
  createIsolatedIngest,
  createProcessRunner,
  resolveWorkerEntry,
} from './worker';
export type { LibraryIsolationConfig, LibraryIngest, ProcessRunner } from './worker';
export {
  createLibraryHandlers,
  createLibraryInboxAuth,
  createLibraryShareAuth,
  librarySharedLimiter,
  libraryInboxLimiter,
  libraryBrowseLimiter,
  librarySaveLimiter,
  librarySummaryLimiter,
  libraryBriefLimiter,
  LIBRARY_MAX_HTML_CHARS,
  LIBRARY_MAX_UPLOAD_BYTES,
} from './routes';
export type { LibraryHandlers } from './routes';

export {
  checkLlmCostCaps,
  decideLlmCostCap,
  getLlmCostDay,
  getLlmCostTotals,
  isLibraryAskConversation,
  LIBRARY_ASK_CONVERSATION_TAG,
  markLibraryAskConversation,
  recordLlmCost,
} from './costCaps';
export type {
  LlmCostCaps,
  LlmCostCheck,
  LlmCostFeature,
  LlmCostRecordInput,
  LlmCostTotals,
} from './costCaps';
