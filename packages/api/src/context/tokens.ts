// Context API tokens: mfctx_<32 random bytes, base64url>. Only the
// SHA-256 hash is ever stored. Lookup is uncached: every call reads the
// collection, so revocation takes effect immediately.
import { randomBytes, createHash, randomUUID } from 'node:crypto';
import type { ContextKind, ContextTokenRecord, TokenScopes, TokenStore } from './types';

export const CONTEXT_TOKEN_PREFIX = 'mfctx_';

export function hashContextToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

export function generateContextToken(): string {
  return CONTEXT_TOKEN_PREFIX + randomBytes(32).toString('base64url');
}

export function normalizeScopes(scopes: Partial<TokenScopes> | undefined): TokenScopes {
  const projects = Array.isArray(scopes?.projects)
    ? [...new Set(scopes.projects.map((p) => String(p).toLowerCase()))]
    : [];
  const trust = Array.isArray(scopes?.trust) ? [...new Set(scopes.trust)] : [];
  const kinds: ContextKind[] = Array.isArray(scopes?.kinds)
    ? [...new Set(scopes.kinds)]
    : ['note', 'thread'];
  return { projects, trust, kinds };
}

export interface MintResult {
  token: string;
  record: ContextTokenRecord;
}

export async function mintContextToken(
  store: TokenStore,
  opts: {
    name: string;
    ownerId: string;
    scopes: TokenScopes;
    expiresAt?: Date | null;
  },
): Promise<MintResult> {
  const token = generateContextToken();
  const record: ContextTokenRecord = {
    id: randomUUID(),
    name: opts.name,
    ownerId: opts.ownerId,
    tokenHash: hashContextToken(token),
    scopes: normalizeScopes(opts.scopes),
    createdAt: new Date(),
    expiresAt: opts.expiresAt ?? null,
    revokedAt: null,
    lastUsedAt: null,
  };
  await store.create(record);
  return { token, record };
}

export function tokenRecordToDoc(r: ContextTokenRecord): Record<string, unknown> {
  return {
    id: r.id,
    name: r.name,
    ownerId: r.ownerId,
    tokenHash: r.tokenHash,
    scopes: r.scopes,
    createdAt: r.createdAt,
    expiresAt: r.expiresAt,
    revokedAt: r.revokedAt,
    lastUsedAt: r.lastUsedAt,
  };
}

export function tokenDocToRecord(doc: Record<string, any>): ContextTokenRecord | null {
  if (!doc || typeof doc.tokenHash !== 'string' || typeof doc.ownerId !== 'string') {
    return null;
  }
  return {
    id: String(doc.id ?? doc._id ?? ''),
    name: typeof doc.name === 'string' ? doc.name : '',
    ownerId: doc.ownerId,
    tokenHash: doc.tokenHash,
    scopes: normalizeScopes(doc.scopes),
    createdAt: doc.createdAt ? new Date(doc.createdAt) : new Date(0),
    expiresAt: doc.expiresAt ? new Date(doc.expiresAt) : null,
    revokedAt: doc.revokedAt ? new Date(doc.revokedAt) : null,
    lastUsedAt: doc.lastUsedAt ? new Date(doc.lastUsedAt) : null,
  };
}

/** Mongo-backed token store over the `context_tokens` collection. */
export class MongoTokenStore implements TokenStore {
  constructor(private readonly db: any) {}
  private col() {
    return this.db.collection('context_tokens');
  }
  async findByHash(tokenHash: string): Promise<ContextTokenRecord | null> {
    const doc = await this.col().findOne({ tokenHash });
    return doc ? tokenDocToRecord(doc) : null;
  }
  async create(record: ContextTokenRecord): Promise<ContextTokenRecord> {
    await this.col().insertOne(tokenRecordToDoc(record));
    return record;
  }
  async revoke(id: string): Promise<boolean> {
    const res = await this.col().updateOne(
      { id, revokedAt: null },
      { $set: { revokedAt: new Date() } },
    );
    return res.modifiedCount > 0;
  }
  async touchLastUsed(id: string, at: Date): Promise<void> {
    await this.col().updateOne({ id }, { $set: { lastUsedAt: at } });
  }
  async count(): Promise<number> {
    return this.col().countDocuments();
  }
}

/** In-memory token store (tests / tooling only). */
export class MemoryTokenStore implements TokenStore {
  private byHash = new Map<string, ContextTokenRecord>();
  private byId = new Map<string, ContextTokenRecord>();
  async findByHash(tokenHash: string): Promise<ContextTokenRecord | null> {
    return this.byHash.get(tokenHash) ?? null;
  }
  async create(record: ContextTokenRecord): Promise<ContextTokenRecord> {
    this.byHash.set(record.tokenHash, record);
    this.byId.set(record.id, record);
    return record;
  }
  async revoke(id: string): Promise<boolean> {
    const r = this.byId.get(id);
    if (!r || r.revokedAt) {
      return false;
    }
    r.revokedAt = new Date();
    return true;
  }
  async touchLastUsed(id: string, at: Date): Promise<void> {
    const r = this.byId.get(id);
    if (r) {
      r.lastUsedAt = at;
    }
  }
  async count(): Promise<number> {
    return this.byId.size;
  }
}
