import type { AppConfig } from '@librechat/data-schemas';
import type { LibraryIsolationConfig } from './worker';
import { DEFAULT_REVIEW_PER_DAY } from './review';
import { DEFAULT_CHAT_MAX_CHARS } from './chat';
import { DEFAULT_COST_CAPS } from '../billing/pricing';
import type { LlmCostCaps } from './costCaps';
import { BRIEF_DEFAULT_COST_CAP_USD, BRIEF_MAX_QUOTE_WORDS } from './brief';

const ISOLATION_DEFAULTS: LibraryIsolationConfig = {
  mode: 'process',
  maxConcurrent: 2,
  maxQueue: 16,
  timeoutMs: 60_000,
  memoryMb: 768,
};

/** The isolation settings in force: the operator's, with anything unset filled in safe defaults. */
export function getLibraryIsolation(config: AppConfig | undefined): LibraryIsolationConfig {
  return { ...ISOLATION_DEFAULTS, ...config?.contextHub?.library?.isolation };
}

/** New documents are tagged with their site and keywords unless the operator turns it off. */
export function getLibraryAutoTag(config: AppConfig | undefined): boolean {
  return config?.contextHub?.library?.autoTag !== false;
}

/** How many highlights the daily review shows in a day (`contextHub.library.reviewPerDay`). */
export function getLibraryReviewPerDay(config: AppConfig | undefined): number {
  return config?.contextHub?.library?.reviewPerDay ?? DEFAULT_REVIEW_PER_DAY;
}

/** How much text "Ask about this" shows the model (`contextHub.library.chatMaxChars`). */
export function getLibraryChatMaxChars(config: AppConfig | undefined): number {
  return config?.contextHub?.library?.chatMaxChars ?? DEFAULT_CHAT_MAX_CHARS;
}

export interface LibrarySummaryModel {
  endpoint: string;
  model: string;
  perUserPerDay: number;
}

/** The model the deployment writes summaries with (`contextHub.library.summary`), if it set one. */
export function getLibrarySummaryModel(
  config: AppConfig | undefined,
): LibrarySummaryModel | undefined {
  const summary = config?.contextHub?.library?.summary;
  if (!summary?.endpoint || !summary.model) {
    return undefined;
  }
  return {
    endpoint: summary.endpoint,
    model: summary.model,
    perUserPerDay: summary.perUserPerDay ?? 30,
  };
}

/**
 * B2 (cost caps): USD caps for Ask / summary / brief. Defaults match
 * DEFAULT_COST_CAPS in billing/pricing.ts and the configSchema defaults.
 */
export function getLibraryCostCaps(config?: AppConfig): LlmCostCaps {
  const caps = config?.contextHub?.library?.costCaps;
  return {
    perUserDailyUsd: caps?.perUserDailyUsd ?? DEFAULT_COST_CAPS.perUserDailyUsd,
    deploymentTotalUsd: caps?.deploymentTotalUsd ?? DEFAULT_COST_CAPS.deploymentTotalUsd,
  };
}

export interface LibrarySharing {
  enabled: boolean;
  notice?: string;
  reportEmail?: string;
}

/** Public links to documents (`contextHub.library.sharing`): off unless the operator turns them on. */
export function getLibrarySharing(config: AppConfig | undefined): LibrarySharing {
  const sharing = config?.contextHub?.library?.sharing;
  return {
    enabled: sharing?.enabled === true,
    ...(sharing?.notice ? { notice: sharing.notice } : {}),
    ...(sharing?.reportEmail ? { reportEmail: sharing.reportEmail } : {}),
  };
}

/**
 * Whether an uploaded PDF's original file is kept so its pages can be shown as the page itself.
 * Off by default: it multiplies what is stored per user, and keeps a copy of the file, not only text.
 */
export function getLibraryKeepPdfOriginals(config: AppConfig | undefined): boolean {
  return config?.contextHub?.library?.keepPdfOriginals === true;
}

/**
 * The reading library is opt-in per deployment (`contextHub.library.enabled`). It fetches URLs on
 * behalf of users and stores third-party content, so an operator turns it on deliberately.
 */
export function isLibraryEnabled(config: AppConfig | undefined): boolean {
  return config?.contextHub?.library?.enabled === true;
}

export interface LibraryBriefConfig {
  enabled: boolean;
  maxSources: number;
  maxWords: number;
  maxQuoteWords: number;
  costCapUsd: number;
}

/**
 * C1: the `library.brief` settings in force, with the schema defaults filled
 * in. Briefs are off unless `enabled` is true. The defaults mirror the
 * `library.brief` block in the config schema (packages/data-provider).
 */
export function getLibraryBrief(config: AppConfig | undefined): LibraryBriefConfig {
  const brief = config?.contextHub?.library?.brief;
  return {
    enabled: brief?.enabled === true,
    maxSources: brief?.maxSources ?? 10,
    maxWords: brief?.maxWords ?? 1000,
    maxQuoteWords: brief?.maxQuoteWords ?? BRIEF_MAX_QUOTE_WORDS,
    costCapUsd: brief?.costCapUsd ?? BRIEF_DEFAULT_COST_CAP_USD,
  };
}
