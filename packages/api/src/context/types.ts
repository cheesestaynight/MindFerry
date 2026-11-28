// Unified Context API (L3 v1) types. Pure data shapes; no I/O, no singletons.
export type ContextTrust = 'customer' | 'human_confirmed' | 'agent' | 'external';
export type ContextKind = 'note' | 'thread' | 'document' | 'highlight';

export interface ContextConfig {
  enabled: boolean;
  storeId: string;
  rateLimitPerMinute: number;
  maxLimit: number;
  snippetChars: number;
  maxBodyChars: number;
}

export const DEFAULT_CONTEXT_CONFIG: ContextConfig = {
  enabled: false,
  storeId: 'vps-prod',
  rateLimitPerMinute: 60,
  maxLimit: 20,
  snippetChars: 300,
  maxBodyChars: 20000,
};

export function resolveContextConfig(raw: unknown): ContextConfig {
  const r = (raw ?? {}) as Partial<ContextConfig>;
  return {
    enabled: r.enabled === true,
    storeId: typeof r.storeId === 'string' && r.storeId ? r.storeId : DEFAULT_CONTEXT_CONFIG.storeId,
    rateLimitPerMinute:
      typeof r.rateLimitPerMinute === 'number' && r.rateLimitPerMinute > 0
        ? Math.floor(r.rateLimitPerMinute)
        : DEFAULT_CONTEXT_CONFIG.rateLimitPerMinute,
    maxLimit:
      typeof r.maxLimit === 'number' && r.maxLimit > 0
        ? Math.floor(r.maxLimit)
        : DEFAULT_CONTEXT_CONFIG.maxLimit,
    snippetChars:
      typeof r.snippetChars === 'number' && r.snippetChars > 0
        ? Math.floor(r.snippetChars)
        : DEFAULT_CONTEXT_CONFIG.snippetChars,
    maxBodyChars:
      typeof r.maxBodyChars === 'number' && r.maxBodyChars > 0
        ? Math.floor(r.maxBodyChars)
        : DEFAULT_CONTEXT_CONFIG.maxBodyChars,
  };
}

export interface TokenScopes {
  projects: string[];
  trust: ContextTrust[];
  kinds: ContextKind[];
}

export interface ContextTokenRecord {
  id: string;
  name: string;
  ownerId: string;
  tokenHash: string;
  scopes: TokenScopes;
  createdAt: Date;
  expiresAt: Date | null;
  revokedAt: Date | null;
  lastUsedAt: Date | null;
}

export interface RawItem {
  id: string;
  kind: ContextKind;
  title: string;
  body: string;
  source: string;
  createdAt: Date | null;
  updatedAt: Date | null;
}

/** A reader over the hub store, scoped to one owner at call time. */
export interface NoteReader {
  /** Text search via the hub's existing search engine. */
  search(ownerId: string, query: string, limit: number): Promise<RawItem[]>;
  get(ownerId: string, id: string): Promise<RawItem | null>;
  /** All items for the owner (threads + notes), for status/projects/backlinks. */
  listAll(ownerId: string): Promise<RawItem[]>;
}

export interface ContextItem {
  id: string;
  kind: ContextKind;
  title: string;
  project: string;
  trust: ContextTrust;
  status: string | null;
  reviewed_at: string | null;
  body_format: 'markdown';
  body: string;
  truncated: boolean;
  links_out: { text: string; target_id: string | null; resolved: boolean }[];
  source: string;
  created_at: string | null;
  updated_at: string | null;
  snippet?: string;
  tags?: string[];
}

export interface AuditEntry {
  ts: Date;
  tokenId: string | null;
  route: string;
  status: number;
  q: string | null;
  ids: string[];
}

export interface TokenStore {
  findByHash(tokenHash: string): Promise<ContextTokenRecord | null>;
  create(record: ContextTokenRecord): Promise<ContextTokenRecord>;
  revoke(id: string): Promise<boolean>;
  touchLastUsed(id: string, at: Date): Promise<void>;
  count(): Promise<number>;
}

export interface AuditStore {
  log(entry: AuditEntry): Promise<void>;
  count(): Promise<number>;
  list(): Promise<AuditEntry[]>;
}
