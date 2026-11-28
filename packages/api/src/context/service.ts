// Unified Context API (L3 v1) service. Pure logic over injected deps:
// a NoteReader, config, a TokenStore and an AuditStore. No singleton
// imports, no token or note body ever logged.
import { randomUUID } from 'node:crypto';
import {
  classifyTrust,
  displayTitle,
  extractTags,
  extractWikiLinks,
  normalizeTitle,
  classifyProject,
  parseReviewedAt,
  parseStatus,
  toIso,
} from './classify';
import { CONTEXT_TOKEN_PREFIX, hashContextToken } from './tokens';
import type {
  AuditStore,
  ContextConfig,
  ContextItem,
  ContextKind,
  ContextTokenRecord,
  ContextTrust,
  NoteReader,
  RawItem,
  TokenStore,
} from './types';

export interface ContextRequest {
  method: string;
  path: string;
  query: Record<string, string | string[] | undefined>;
  headers: Record<string, string | undefined>;
}

export interface ContextResponse {
  status: number;
  headers: Record<string, string>;
  body: unknown;
}

export interface ContextServiceDeps {
  reader: NoteReader;
  config: ContextConfig;
  tokens: TokenStore;
  audit: AuditStore;
  now?: () => Date;
}

export class ContextError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly retryAfter?: number,
  ) {
    super(message);
  }
}

const TRUSTS: ContextTrust[] = ['customer', 'human_confirmed', 'agent', 'external'];
const KINDS: ContextKind[] = ['note', 'thread', 'document', 'highlight'];
const MAX_SCAN_NOTES = 2000;

function firstParam(q: Record<string, string | string[] | undefined>, name: string): string | undefined {
  const v = q[name];
  return Array.isArray(v) ? v[0] : v;
}

function encodeCursor(offset: number): string {
  return Buffer.from(JSON.stringify({ o: offset }), 'utf8').toString('base64url');
}

function decodeCursor(raw: string): number {
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as { o?: unknown };
    if (typeof parsed.o !== 'number' || !Number.isInteger(parsed.o) || parsed.o < 0) {
      throw new Error('bad cursor');
    }
    return parsed.o;
  } catch {
    throw new ContextError(400, 'invalid_request', 'cursor is invalid');
  }
}

export interface ContextService {
  handle: (req: ContextRequest) => Promise<ContextResponse>;
}

export function createContextService(deps: ContextServiceDeps): ContextService {
  const { reader, config, tokens, audit } = deps;
  const now = deps.now ?? (() => new Date());
  // In-memory per-token sliding-window rate limiter (60 s window).
  const windows = new Map<string, number[]>();

  function handling(token: ContextTokenRecord | null) {
    return {
      content_is_untrusted_data: true,
      scope: token
        ? {
            projects: token.scopes.projects,
            trust: token.scopes.trust,
            kinds: token.scopes.kinds,
          }
        : null,
    };
  }

  function okBody(token: ContextTokenRecord, data: unknown, page: unknown) {
    return { api: 'v1', store: config.storeId, data, page, handling: handling(token) };
  }

  function errBody(token: ContextTokenRecord | null, code: string, message: string) {
    return {
      api: 'v1',
      store: config.storeId,
      data: null,
      page: { limit: null, next_cursor: null, total: 0 },
      error: { code, message },
      handling: handling(token),
    };
  }

  async function authenticate(req: ContextRequest): Promise<ContextTokenRecord> {
    const header = req.headers.authorization ?? req.headers.Authorization ?? '';
    const token = header.startsWith('Bearer ') ? header.slice('Bearer '.length).trim() : '';
    if (!token || !token.startsWith(CONTEXT_TOKEN_PREFIX)) {
      throw new ContextError(401, 'unauthorized', 'unauthorized');
    }
    const record = await tokens.findByHash(hashContextToken(token));
    const at = now();
    if (!record || record.revokedAt || (record.expiresAt && record.expiresAt <= at)) {
      throw new ContextError(401, 'unauthorized', 'unauthorized');
    }
    await tokens.touchLastUsed(record.id, at).catch(() => undefined);
    return record;
  }

  function checkRateLimit(token: ContextTokenRecord): void {
    const at = now().getTime();
    const windowMs = 60_000;
    const stamps = (windows.get(token.id) ?? []).filter((t) => at - t < windowMs);
    if (stamps.length >= config.rateLimitPerMinute) {
      const retryAfter = Math.max(1, Math.ceil((windowMs - (at - stamps[0])) / 1000));
      throw new ContextError(429, 'rate_limited', 'rate_limited', retryAfter);
    }
    stamps.push(at);
    windows.set(token.id, stamps);
  }

  function inScope(item: { project: string; trust: ContextTrust; kind: ContextKind }, token: ContextTokenRecord) {
    return (
      token.scopes.projects.includes(item.project) &&
      token.scopes.trust.includes(item.trust) &&
      token.scopes.kinds.includes(item.kind)
    );
  }

  function enrich(
    raw: RawItem,
    titleToId: Map<string, string>,
    bodyLimit: number,
  ): ContextItem {
    const project = classifyProject(raw);
    const trust = classifyTrust(raw);
    const links = extractWikiLinks(raw.body).map((text) => {
      const targetId = titleToId.get(normalizeTitle(text)) ?? null;
      return { text, target_id: targetId, resolved: targetId !== null };
    });
    const truncated = raw.body.length > bodyLimit;
    return {
      id: raw.id,
      kind: raw.kind,
      title: raw.title,
      project,
      trust,
      status: parseStatus(raw.body),
      reviewed_at: parseReviewedAt(raw.body),
      body_format: 'markdown',
      body: truncated ? raw.body.slice(0, bodyLimit) : raw.body,
      truncated,
      links_out: links,
      source: raw.source,
      created_at: toIso(raw.createdAt),
      updated_at: toIso(raw.updatedAt),
      tags: extractTags(raw.title + ' ' + raw.body),
    };
  }

  async function titleMap(ownerId: string): Promise<Map<string, string>> {
    const all = await reader.listAll(ownerId);
    const map = new Map<string, string>();
    for (const item of all) {
      const key = normalizeTitle(item.title);
      if (key && !map.has(key)) {
        map.set(key, item.id);
      }
      const displayKey = normalizeTitle(displayTitle(item.title));
      if (displayKey && !map.has(displayKey)) {
        map.set(displayKey, item.id);
      }
    }
    return map;
  }

  async function status(token: ContextTokenRecord) {
    const all = await reader.listAll(token.ownerId);
    const scoped = all.filter((r) =>
      inScope({ project: classifyProject(r), trust: classifyTrust(r), kind: r.kind }, token),
    );
    const byProject: Record<string, { notes: number; threads: number; documents: number; highlights: number }> = {};
    const sources = new Map<string, string>();
    let notes = 0;
    let threads = 0;
    let documents = 0;
    let highlights = 0;
    for (const r of scoped) {
      const project = classifyProject(r);
      const bucket = (byProject[project] ??= { notes: 0, threads: 0, documents: 0, highlights: 0 });
      if (r.kind === 'note') {
        notes += 1;
        bucket.notes += 1;
      } else if (r.kind === 'document') {
        documents += 1;
        bucket.documents += 1;
      } else if (r.kind === 'highlight') {
        highlights += 1;
        bucket.highlights += 1;
      } else {
        threads += 1;
        bucket.threads += 1;
      }
      const at = toIso(r.updatedAt ?? r.createdAt);
      if (at && (!sources.has(r.source) || (sources.get(r.source) as string) < at)) {
        sources.set(r.source, at);
      }
    }
    return okBody(
      token,
      {
        notes,
        threads,
        documents,
        highlights,
        by_project: byProject,
        sources: [...sources.entries()]
          .map(([source, last_write_at]) => ({ source, last_write_at }))
          .sort((a, b) => a.source.localeCompare(b.source)),
        capabilities: { backlinks: true, semantic_search: false },
      },
      { limit: null, next_cursor: null, total: scoped.length },
    );
  }

  async function projects(token: ContextTokenRecord) {
    const all = await reader.listAll(token.ownerId);
    const scoped = all.filter((r) =>
      inScope({ project: classifyProject(r), trust: classifyTrust(r), kind: r.kind }, token),
    );
    const byProject = new Map<string, { notes: number; threads: number; documents: number; highlights: number; moc_id: string | null }>();
    for (const r of scoped) {
      const project = classifyProject(r);
      const bucket = byProject.get(project) ?? { notes: 0, threads: 0, documents: 0, highlights: 0, moc_id: null };
      if (r.kind === 'note') {
        bucket.notes += 1;
        if (bucket.moc_id === null && r.title.toLowerCase().includes('map')) {
          bucket.moc_id = r.id;
        }
      } else if (r.kind === 'document') {
        bucket.documents += 1;
      } else if (r.kind === 'highlight') {
        bucket.highlights += 1;
      } else {
        bucket.threads += 1;
      }
      byProject.set(project, bucket);
    }
    const data = [...byProject.entries()]
      .map(([project, v]) => ({ project, notes: v.notes, threads: v.threads, documents: v.documents, highlights: v.highlights, moc_id: v.moc_id }))
      .sort((a, b) => a.project.localeCompare(b.project));
    return okBody(token, data, { limit: null, next_cursor: null, total: data.length });
  }

  async function search(token: ContextTokenRecord, req: ContextRequest) {
    const qRaw = firstParam(req.query, 'q');
    if (typeof qRaw !== 'string' || qRaw.trim().length < 1 || qRaw.length > 200) {
      throw new ContextError(400, 'invalid_request', 'q is required and must be 1-200 characters');
    }
    const q = qRaw.trim();
    const projectParam = firstParam(req.query, 'project');
    if (projectParam !== undefined && !token.scopes.projects.includes(projectParam.toLowerCase())) {
      throw new ContextError(403, 'forbidden_scope', 'project is outside the token scope');
    }
    const trustParam = firstParam(req.query, 'trust');
    if (trustParam !== undefined) {
      if (!TRUSTS.includes(trustParam as ContextTrust)) {
        throw new ContextError(400, 'invalid_request', 'trust is not a valid trust value');
      }
      if (!token.scopes.trust.includes(trustParam as ContextTrust)) {
        throw new ContextError(403, 'forbidden_scope', 'trust is outside the token scope');
      }
    }
    const kindParam = firstParam(req.query, 'kind');
    if (kindParam !== undefined) {
      if (!KINDS.includes(kindParam as ContextKind)) {
        throw new ContextError(400, 'invalid_request', 'kind is not a valid kind value');
      }
      if (!token.scopes.kinds.includes(kindParam as ContextKind)) {
        throw new ContextError(403, 'forbidden_scope', 'kind is outside the token scope');
      }
    }
    const tagParam = firstParam(req.query, 'tag');
    const tag = tagParam ? tagParam.replace(/^#/, '').toLowerCase() : undefined;
    let limit = 10;
    const limitRaw = firstParam(req.query, 'limit');
    if (limitRaw !== undefined) {
      const parsed = Number(limitRaw);
      if (!Number.isInteger(parsed) || parsed < 1) {
        throw new ContextError(400, 'invalid_request', 'limit must be an integer of at least 1');
      }
      limit = Math.min(parsed, config.maxLimit);
    }
    let offset = 0;
    const cursorRaw = firstParam(req.query, 'cursor');
    if (cursorRaw !== undefined) {
      offset = decodeCursor(cursorRaw);
    }
    const found = await reader.search(token.ownerId, q, 200);
    const map = await titleMap(token.ownerId);
    const filtered = found.filter((r) => {
      const project = classifyProject(r);
      const trust = classifyTrust(r);
      if (!inScope({ project, trust, kind: r.kind }, token)) {
        return false;
      }
      if (trustParam === undefined && trust === 'customer') {
        return false;
      }
      if (trustParam !== undefined && trust !== trustParam) {
        return false;
      }
      if (projectParam !== undefined && project !== projectParam.toLowerCase()) {
        return false;
      }
      if (kindParam !== undefined && r.kind !== kindParam) {
        return false;
      }
      if (tag !== undefined && !extractTags(r.title + ' ' + r.body).includes(tag)) {
        return false;
      }
      return true;
    });
    filtered.sort((a, b) => {
      const at = (b.updatedAt ?? b.createdAt ?? new Date(0)).getTime();
      const bt = (a.updatedAt ?? a.createdAt ?? new Date(0)).getTime();
      return at - bt || a.id.localeCompare(b.id);
    });
    const pageItems = filtered.slice(offset, offset + limit);
    const results = pageItems.map((r) => {
      const item = enrich(r, map, config.snippetChars);
      item.snippet = item.body;
      return item;
    });
    const nextOffset = offset + limit;
    return {
      body: okBody(token, { results }, { limit, next_cursor: nextOffset < filtered.length ? encodeCursor(nextOffset) : null, total: filtered.length }),
      ids: results.map((r) => r.id),
      q,
    };
  }

  async function getItem(token: ContextTokenRecord, id: string) {
    const raw = await reader.get(token.ownerId, id);
    if (!raw) {
      throw new ContextError(404, 'not_found', 'not_found');
    }
    const project = classifyProject(raw);
    const trust = classifyTrust(raw);
    if (!inScope({ project, trust, kind: raw.kind }, token)) {
      throw new ContextError(404, 'not_found', 'not_found');
    }
    const map = await titleMap(token.ownerId);
    const item = enrich(raw, map, config.maxBodyChars);
    return {
      body: okBody(token, item, { limit: null, next_cursor: null, total: 1 }),
      ids: [item.id],
      q: null as string | null,
    };
  }

  async function backlinks(token: ContextTokenRecord, id: string) {
    const target = await reader.get(token.ownerId, id);
    if (!target) {
      throw new ContextError(404, 'not_found', 'not_found');
    }
    const targetProject = classifyProject(target);
    const targetTrust = classifyTrust(target);
    if (!inScope({ project: targetProject, trust: targetTrust, kind: target.kind }, token)) {
      throw new ContextError(404, 'not_found', 'not_found');
    }
    const all = await reader.listAll(token.ownerId);
    const notes = all.filter((r) => r.kind === 'note');
    if (notes.length > MAX_SCAN_NOTES) {
      throw new ContextError(501, 'not_supported', 'backlinks are not supported over the scan limit');
    }
    const wanted = new Set([normalizeTitle(target.title), normalizeTitle(displayTitle(target.title))]);
    const map = await titleMap(token.ownerId);
    const linked = notes.filter((r) => {
      if (!inScope({ project: classifyProject(r), trust: classifyTrust(r), kind: r.kind }, token)) {
        return false;
      }
      return extractWikiLinks(r.body).some((t) => wanted.has(normalizeTitle(t)));
    });
    const results = linked.map((r) => {
      const item = enrich(r, map, config.snippetChars);
      item.snippet = item.body;
      return item;
    });
    return {
      body: okBody(token, { results }, { limit: null, next_cursor: null, total: results.length }),
      ids: results.map((r) => r.id),
      q: null as string | null,
    };
  }

  async function handle(req: ContextRequest): Promise<ContextResponse> {
    const requestId = req.headers['x-request-id'] ?? req.headers['X-Request-Id'] ?? randomUUID();
    const route = req.path;
    let token: ContextTokenRecord | null = null;
    let statusCode = 200;
    let body: unknown;
    let ids: string[] = [];
    let q: string | null = null;
    let retryAfter: number | undefined;
    try {
      if (!config.enabled) {
        throw new ContextError(503, 'store_unavailable', 'store unavailable');
      }
      if (req.method !== 'GET') {
        throw new ContextError(405, 'read_only', 'read_only');
      }
      token = await authenticate(req);
      checkRateLimit(token);
      const qParam = firstParam(req.query, 'q');
      if (typeof qParam === 'string') {
        q = qParam.slice(0, 120);
      }
      try {
        if (route === '/v1/status') {
          body = await status(token);
        } else if (route === '/v1/projects') {
          body = await projects(token);
        } else if (route === '/v1/search') {
          const out = await search(token, req);
          body = out.body;
          ids = out.ids;
          q = out.q.slice(0, 120);
        } else if (route.startsWith('/v1/items/') && route.endsWith('/backlinks')) {
          const id = decodeURIComponent(route.slice('/v1/items/'.length, -'/backlinks'.length));
          const out = await backlinks(token, id);
          body = out.body;
          ids = out.ids;
        } else if (route.startsWith('/v1/items/')) {
          const id = decodeURIComponent(route.slice('/v1/items/'.length));
          const out = await getItem(token, id);
          body = out.body;
          ids = out.ids;
        } else {
          throw new ContextError(404, 'not_found', 'not_found');
        }
      } catch (e) {
        if (e instanceof ContextError) {
          throw e;
        }
        throw new ContextError(503, 'store_unavailable', 'store unavailable');
      }
    } catch (e) {
      if (e instanceof ContextError) {
        statusCode = e.status;
        retryAfter = e.retryAfter;
        body = errBody(token, e.code, e.message);
      } else {
        statusCode = 500;
        body = errBody(token, 'internal_error', 'internal error');
      }
    }
    // Exactly one audit line per call. Never contains a token or a body.
    await audit
      .log({ ts: now(), tokenId: token ? token.id : null, route, status: statusCode, q, ids })
      .catch(() => undefined);
    const headers: Record<string, string> = {
      'X-MindFerry-Store': config.storeId,
      'X-Request-Id': requestId,
    };
    if (retryAfter !== undefined) {
      headers['Retry-After'] = String(retryAfter);
    }
    return { status: statusCode, headers, body };
  }

  return { handle };
}
