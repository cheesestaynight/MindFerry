import { logger, isValidObjectIdString } from '@librechat/data-schemas';
import type {
  AdminLibraryBriefDetail,
  AdminLibraryBriefListPage,
  AdminLibraryBriefListQuery,
  AdminLibraryDocumentDeleteInfo,
  AdminLibraryDocumentDetail,
  AdminLibraryDocumentListPage,
  AdminLibraryDocumentListQuery,
  AdminLibraryShareDeleteInfo,
  AdminLibraryShareListPage,
  AdminPublicLink,
  AuditAction,
  IAuditLog,
  LibraryKindValue,
  RecordAuditEntryInput,
  RecordAuditEntryOptions,
  StripeEventItem,
} from '@librechat/data-schemas';
import type { Response } from 'express';
import type { ServerRequest } from '~/types/http';
import { parsePagination } from './pagination';
import { buildAuditContext } from './context';

/** Contract cap for the document list and the Stripe-event list. */
const MAX_ADMIN_LIMIT = 100;

const VALID_KINDS = new Set<string>(['article', 'pdf', 'epub', 'manual', 'video']);
const VALID_SOURCES = new Set<string>(['web', 'raindrop', 'skyloom', 'notion', 'vault']);

const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * A real UTC calendar day: `new Date('2026-02-31')` silently normalizes to
 * March 3, so the literal day is checked against the month's length.
 */
function isValidCalendarDate(raw: string): boolean {
  if (!DATE_ONLY_RE.test(raw)) {
    return false;
  }
  const [year, month, day] = raw.split('-').map(Number);
  if (month < 1 || month > 12 || day < 1) {
    return false;
  }
  return day <= new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export interface AdminLibraryDeps {
  listAdminLibraryDocuments: (
    query: AdminLibraryDocumentListQuery,
  ) => Promise<AdminLibraryDocumentListPage>;
  getAdminLibraryDocument: (id: string) => Promise<AdminLibraryDocumentDetail | null>;
  deleteAdminLibraryDocument: (id: string) => Promise<AdminLibraryDocumentDeleteInfo | null>;
  listAdminLibraryBriefs: (query: AdminLibraryBriefListQuery) => Promise<AdminLibraryBriefListPage>;
  getAdminLibraryBrief: (id: string) => Promise<AdminLibraryBriefDetail | null>;
  listAdminLibraryShares: (query: {
    limit: number;
    offset?: number;
  }) => Promise<AdminLibraryShareListPage>;
  deleteAdminLibraryShare: (id: string) => Promise<AdminLibraryShareDeleteInfo | null>;
  listStripeEvents: (limit?: number) => Promise<StripeEventItem[]>;
  /**
   * Fail-closed audit writer: the mutations below return 500 `audit-failed`
   * when it throws or resolves to `null`, because the response promises an
   * `auditId`. The record itself is already written by then (a delete cannot
   * be rolled back), so the failure is logged with that context.
   */
  recordAuditEntry: (
    input: RecordAuditEntryInput,
    options?: RecordAuditEntryOptions,
  ) => Promise<IAuditLog | null>;
}

interface CallerContext {
  userId: string;
  actorName: string;
  role: string;
  tenantId?: string;
}

function resolveCaller(req: ServerRequest): CallerContext | null {
  const user = req.user;
  if (!user) {
    return null;
  }
  const userId = user._id?.toString() ?? user.id;
  if (!userId || !user.role) {
    return null;
  }
  /** JWT-loaded `req.user` already carries name/username/email, so the actor
   * display name is available without a database round-trip. */
  const actorName = user.name || user.username || user.email || userId;
  return { userId, actorName, role: user.role, tenantId: user.tenantId };
}

function pickQueryString(raw: unknown): string | undefined {
  return typeof raw === 'string' && raw !== '' ? raw : undefined;
}

/**
 * The address anyone can open to read a shared document — the same
 * `/share/library/<token>` the product's Share dialog builds, rooted at the
 * app host serving this request. Without a Host header only the path is
 * known, so the path is returned and the dashboard prefixes its app origin.
 */
function buildPublicLinkUrl(req: ServerRequest, token: string): string | null {
  const path = `/share/library/${token}`;
  const host = req.headers?.host;
  if (typeof host !== 'string' || host === '') {
    return path;
  }
  const protocol = typeof req.protocol === 'string' && req.protocol !== '' ? req.protocol : 'https';
  return `${protocol}://${host}${path}`;
}

export function createAdminLibraryHandlers(deps: AdminLibraryDeps): {
  listDocuments: (req: ServerRequest, res: Response) => Promise<Response>;
  getDocument: (req: ServerRequest, res: Response) => Promise<Response>;
  deleteDocument: (req: ServerRequest, res: Response) => Promise<Response>;
  listBriefs: (req: ServerRequest, res: Response) => Promise<Response>;
  getBrief: (req: ServerRequest, res: Response) => Promise<Response>;
  listPublicLinks: (req: ServerRequest, res: Response) => Promise<Response>;
  revokePublicLink: (req: ServerRequest, res: Response) => Promise<Response>;
  listStripeEvents: (req: ServerRequest, res: Response) => Promise<Response>;
} {
  const {
    listAdminLibraryDocuments,
    getAdminLibraryDocument,
    deleteAdminLibraryDocument,
    listAdminLibraryBriefs,
    getAdminLibraryBrief,
    listAdminLibraryShares,
    deleteAdminLibraryShare,
    listStripeEvents: listStripeEventsQuery,
    recordAuditEntry,
  } = deps;

  async function listDocumentsHandler(req: ServerRequest, res: Response) {
    try {
      const { limit, offset } = parsePagination(req.query);
      const cappedLimit = Math.min(limit, MAX_ADMIN_LIMIT);
      const kind = pickQueryString(req.query.kind);
      if (kind !== undefined && !VALID_KINDS.has(kind)) {
        return res.status(400).json({ error: 'invalid-kind' });
      }
      const source = pickQueryString(req.query.source);
      if (source !== undefined && !VALID_SOURCES.has(source)) {
        return res.status(400).json({ error: 'invalid-source' });
      }
      const orphanRaw = pickQueryString(req.query.orphan);
      let orphan: boolean | undefined;
      if (orphanRaw !== undefined) {
        if (orphanRaw === 'true') {
          orphan = true;
        } else if (orphanRaw === 'false') {
          orphan = false;
        } else {
          return res.status(400).json({ error: 'invalid-orphan' });
        }
      }
      const owner = pickQueryString(req.query.owner);
      if (owner !== undefined && !isValidObjectIdString(owner)) {
        return res.status(400).json({ error: 'invalid-owner' });
      }
      const page = await listAdminLibraryDocuments({
        ...(owner !== undefined ? { owner } : {}),
        ...(kind !== undefined ? { kind: kind as LibraryKindValue } : {}),
        ...(source !== undefined
          ? { source: source as AdminLibraryDocumentListQuery['source'] }
          : {}),
        ...(orphan !== undefined ? { orphan } : {}),
        limit: cappedLimit,
        offset,
      });
      return res
        .status(200)
        .json({ documents: page.documents, total: page.total, limit: cappedLimit, offset });
    } catch (error) {
      logger.error('[adminLibrary] listDocuments error:', error);
      return res.status(500).json({ error: 'Failed to list library documents' });
    }
  }

  async function getDocumentHandler(req: ServerRequest, res: Response) {
    try {
      const { id } = req.params as { id: string };
      const doc = await getAdminLibraryDocument(id);
      if (!doc) {
        return res.status(404).json({ error: 'doc-not-found' });
      }
      return res.status(200).json(doc);
    } catch (error) {
      logger.error('[adminLibrary] getDocument error:', error);
      return res.status(500).json({ error: 'Failed to fetch library document' });
    }
  }

  async function writeAudit(
    req: ServerRequest,
    caller: CallerContext,
    action: AuditAction,
    target: { type: string; id?: string; name?: string },
    metadata: Record<string, string | number | boolean | null>,
  ): Promise<string | null> {
    const input: RecordAuditEntryInput = {
      action,
      outcome: 'success',
      severity: 'info',
      actor: { type: 'user', id: caller.userId, name: caller.actorName },
      target,
      metadata,
      context: buildAuditContext(req),
      tenantId: caller.tenantId,
    };
    const audit = await recordAuditEntry(input, { failClosed: true });
    if (!audit) {
      return null;
    }
    return audit._id.toString();
  }

  async function deleteDocumentHandler(req: ServerRequest, res: Response) {
    try {
      const caller = resolveCaller(req);
      if (!caller) {
        return res.status(401).json({ error: 'Authentication required' });
      }
      const { id } = req.params as { id: string };
      const deleted = await deleteAdminLibraryDocument(id);
      if (!deleted) {
        return res.status(404).json({ error: 'doc-not-found' });
      }
      let auditId: string | null = null;
      try {
        auditId = await writeAudit(
          req,
          caller,
          'library.document_deleted',
          { type: 'library_document', id, name: deleted.title },
          { ownerId: deleted.ownerId, source: 'admin' },
        );
      } catch (error) {
        logger.error(
          '[adminLibrary] document delete audit failed (document already deleted):',
          id,
          error,
        );
      }
      if (!auditId) {
        return res.status(500).json({ error: 'audit-failed' });
      }
      return res.status(200).json({ id, deleted: true, auditId });
    } catch (error) {
      logger.error('[adminLibrary] deleteDocument error:', error);
      return res.status(500).json({ error: 'Failed to delete library document' });
    }
  }

  async function listBriefsHandler(req: ServerRequest, res: Response) {
    try {
      const { limit, offset } = parsePagination(req.query);
      const owner = pickQueryString(req.query.owner);
      if (owner !== undefined && !isValidObjectIdString(owner)) {
        return res.status(400).json({ error: 'invalid-owner' });
      }
      const date = pickQueryString(req.query.date);
      if (date !== undefined && !isValidCalendarDate(date)) {
        return res.status(400).json({ error: 'invalid-date' });
      }
      const page = await listAdminLibraryBriefs({
        ...(owner !== undefined ? { owner } : {}),
        ...(date !== undefined ? { date } : {}),
        limit,
        offset,
      });
      return res.status(200).json({ briefs: page.briefs, total: page.total, limit, offset });
    } catch (error) {
      logger.error('[adminLibrary] listBriefs error:', error);
      return res.status(500).json({ error: 'Failed to list library briefs' });
    }
  }

  async function getBriefHandler(req: ServerRequest, res: Response) {
    try {
      const { id } = req.params as { id: string };
      const brief = await getAdminLibraryBrief(id);
      if (!brief) {
        return res.status(404).json({ error: 'brief-not-found' });
      }
      return res.status(200).json(brief);
    } catch (error) {
      logger.error('[adminLibrary] getBrief error:', error);
      return res.status(500).json({ error: 'Failed to fetch library brief' });
    }
  }

  async function listPublicLinksHandler(req: ServerRequest, res: Response) {
    try {
      const { limit, offset } = parsePagination(req.query);
      const page = await listAdminLibraryShares({ limit, offset });
      const links: AdminPublicLink[] = page.links.map((row) => ({
        id: row.id,
        documentId: row.documentId,
        documentTitle: row.documentTitle,
        ownerId: row.ownerId,
        ownerEmail: row.ownerEmail,
        url: buildPublicLinkUrl(req, row.token),
        createdAt: row.createdAt,
      }));
      return res.status(200).json({ links, total: page.total, limit, offset });
    } catch (error) {
      logger.error('[adminLibrary] listPublicLinks error:', error);
      return res.status(500).json({ error: 'Failed to list public links' });
    }
  }

  async function revokePublicLinkHandler(req: ServerRequest, res: Response) {
    try {
      const caller = resolveCaller(req);
      if (!caller) {
        return res.status(401).json({ error: 'Authentication required' });
      }
      const { id } = req.params as { id: string };
      const revoked = await deleteAdminLibraryShare(id);
      if (!revoked) {
        return res.status(404).json({ error: 'link-not-found' });
      }
      let auditId: string | null = null;
      try {
        auditId = await writeAudit(
          req,
          caller,
          'library.public_link_revoked',
          {
            type: 'library_share',
            id,
            name: revoked.documentTitle ?? revoked.documentId,
          },
          { documentId: revoked.documentId, ownerId: revoked.ownerId, source: 'admin' },
        );
      } catch (error) {
        logger.error(
          '[adminLibrary] public link revoke audit failed (link already revoked):',
          id,
          error,
        );
      }
      if (!auditId) {
        return res.status(500).json({ error: 'audit-failed' });
      }
      return res.status(200).json({ id, revoked: true, auditId });
    } catch (error) {
      logger.error('[adminLibrary] revokePublicLink error:', error);
      return res.status(500).json({ error: 'Failed to revoke public link' });
    }
  }

  async function listStripeEventsHandler(req: ServerRequest, res: Response) {
    try {
      const { limit } = parsePagination(req.query);
      const cappedLimit = Math.min(limit, MAX_ADMIN_LIMIT);
      const events = await listStripeEventsQuery(cappedLimit);
      return res.status(200).json({ events, limit: cappedLimit });
    } catch (error) {
      logger.error('[adminLibrary] listStripeEvents error:', error);
      return res.status(500).json({ error: 'Failed to list Stripe events' });
    }
  }

  return {
    listDocuments: listDocumentsHandler,
    getDocument: getDocumentHandler,
    deleteDocument: deleteDocumentHandler,
    listBriefs: listBriefsHandler,
    getBrief: getBriefHandler,
    listPublicLinks: listPublicLinksHandler,
    revokePublicLink: revokePublicLinkHandler,
    listStripeEvents: listStripeEventsHandler,
  };
}
