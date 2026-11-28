// Audit log for the Context API. One entry per call, never containing a
// token or a note body: only token id, route, status, truncated query and
// the ids that were returned.
import type { AuditEntry, AuditStore } from './types';

export function auditDoc(e: AuditEntry): Record<string, unknown> {
  return {
    ts: e.ts,
    tokenId: e.tokenId,
    route: e.route,
    status: e.status,
    q: e.q,
    ids: e.ids,
  };
}

export function auditDocToEntry(doc: Record<string, any>): AuditEntry {
  return {
    ts: doc.ts ? new Date(doc.ts) : new Date(0),
    tokenId: typeof doc.tokenId === 'string' ? doc.tokenId : null,
    route: typeof doc.route === 'string' ? doc.route : '',
    status: typeof doc.status === 'number' ? doc.status : 0,
    q: typeof doc.q === 'string' ? doc.q : null,
    ids: Array.isArray(doc.ids) ? doc.ids.map(String) : [],
  };
}

/** Mongo-backed audit store over the `context_audit` collection. */
export class MongoAuditStore implements AuditStore {
  constructor(private readonly db: any) {}
  private col() {
    return this.db.collection('context_audit');
  }
  async log(entry: AuditEntry): Promise<void> {
    await this.col().insertOne(auditDoc(entry));
  }
  async count(): Promise<number> {
    return this.col().countDocuments();
  }
  async list(): Promise<AuditEntry[]> {
    const docs = await this.col().find({}).sort({ ts: 1 }).toArray();
    return docs.map(auditDocToEntry);
  }
}

/** In-memory audit store (tests / tooling only). */
export class MemoryAuditStore implements AuditStore {
  private entries: AuditEntry[] = [];
  async log(entry: AuditEntry): Promise<void> {
    this.entries.push(entry);
  }
  async count(): Promise<number> {
    return this.entries.length;
  }
  async list(): Promise<AuditEntry[]> {
    return [...this.entries];
  }
}
