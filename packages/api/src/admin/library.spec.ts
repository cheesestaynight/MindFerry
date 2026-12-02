import { Types } from 'mongoose';
import type { IAuditLog } from '@librechat/data-schemas';
import type { Response } from 'express';
import type { ServerRequest } from '~/types/http';
import type { AdminLibraryDeps } from './library';
import { createAdminLibraryHandlers } from './library';

jest.mock('@librechat/data-schemas', () => ({
  ...jest.requireActual('@librechat/data-schemas'),
  logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));

const ownerId = new Types.ObjectId().toString();
const docId = new Types.ObjectId().toString();
const briefId = new Types.ObjectId().toString();
const shareId = new Types.ObjectId().toString();
const auditId = new Types.ObjectId();

function mockAuditEntry(): IAuditLog {
  return { _id: auditId } as IAuditLog;
}

function mockDoc(overrides: Record<string, unknown> = {}) {
  return {
    id: docId,
    urlKey: 'k1',
    normalizedUrl: 'https://example.test/post',
    kind: 'article',
    title: 'Spaced repetition for engineers',
    contentHash: 'a'.repeat(64),
    wordCount: 5,
    readingMinutes: 1,
    unitCount: 0,
    toc: [],
    hasSource: false,
    location: 'inbox',
    tags: [],
    fetchedAt: new Date('2024-01-01T00:00:00Z'),
    createdAt: new Date('2024-01-01T00:00:00Z'),
    updatedAt: new Date('2024-01-01T00:00:00Z'),
    ownerId,
    ownerEmail: 'owner@example.com',
    ownerName: 'Owner',
    orphaned: false,
    ...overrides,
  };
}

function mockBrief(overrides: Record<string, unknown> = {}) {
  return {
    id: briefId,
    userId: ownerId,
    question: 'What does this say about memory?',
    language: 'en',
    documentIds: [docId],
    status: 'ready',
    wordCount: 120,
    sourcesUsed: 2,
    costUsd: 0.01,
    inputTokens: 100,
    outputTokens: 50,
    error: null,
    createdAt: new Date('2024-01-02T00:00:00Z'),
    updatedAt: new Date('2024-01-02T00:00:00Z'),
    ownerEmail: 'owner@example.com',
    ownerName: 'Owner',
    ...overrides,
  };
}

function mockShareRow(overrides: Record<string, unknown> = {}) {
  return {
    id: shareId,
    documentId: docId,
    documentTitle: 'Spaced repetition for engineers',
    ownerId,
    ownerEmail: 'owner@example.com',
    token: 'test-token-1234567890',
    createdAt: new Date('2024-01-03T00:00:00Z'),
    ...overrides,
  };
}

function mockStripeEvent(overrides: Record<string, unknown> = {}) {
  return {
    id: new Types.ObjectId().toString(),
    eventId: 'evt_123',
    type: 'checkout.session.completed',
    processedAt: new Date('2024-01-04T00:00:00Z'),
    createdAt: new Date('2024-01-04T00:00:00Z'),
    ...overrides,
  };
}

function createReqRes(
  overrides: {
    params?: Record<string, string>;
    query?: Record<string, string | string[]>;
    user?: { _id?: Types.ObjectId; id?: string; role?: string; tenantId?: string } | null;
    headers?: Record<string, string | string[] | undefined>;
    protocol?: string;
  } = {},
) {
  const req = {
    params: overrides.params ?? {},
    query: overrides.query ?? {},
    body: {},
    headers: overrides.headers ?? { host: 'mindferry.boetha.com' },
    protocol: overrides.protocol ?? 'https',
    user:
      overrides.user === null
        ? undefined
        : (overrides.user ?? {
            _id: new Types.ObjectId(),
            role: 'ADMIN',
            name: 'Admin',
            email: 'admin@example.com',
          }),
  } as unknown as ServerRequest;

  const json = jest.fn();
  const status = jest.fn().mockReturnValue({ json });
  const res = { status, json } as unknown as Response;

  return { req, res, status, json };
}

function createDeps(overrides: Partial<AdminLibraryDeps> = {}): AdminLibraryDeps {
  return {
    listAdminLibraryDocuments: jest.fn().mockResolvedValue({ documents: [], total: 0 }),
    getAdminLibraryDocument: jest.fn().mockResolvedValue(null),
    deleteAdminLibraryDocument: jest.fn().mockResolvedValue(null),
    listAdminLibraryBriefs: jest.fn().mockResolvedValue({ briefs: [], total: 0 }),
    getAdminLibraryBrief: jest.fn().mockResolvedValue(null),
    listAdminLibraryShares: jest.fn().mockResolvedValue({ links: [], total: 0 }),
    deleteAdminLibraryShare: jest.fn().mockResolvedValue(null),
    listStripeEvents: jest.fn().mockResolvedValue([]),
    recordAuditEntry: jest.fn().mockResolvedValue(mockAuditEntry()),
    ...overrides,
  };
}

describe('createAdminLibraryHandlers', () => {
  describe('listDocuments', () => {
    it('returns documents with total, limit and offset', async () => {
      const deps = createDeps({
        listAdminLibraryDocuments: jest
          .fn()
          .mockResolvedValue({ documents: [mockDoc()], total: 1 }),
      });
      const handlers = createAdminLibraryHandlers(deps);
      const { req, res, status, json } = createReqRes();

      await handlers.listDocuments(req, res);

      expect(status).toHaveBeenCalledWith(200);
      const response = json.mock.calls[0][0];
      expect(response.total).toBe(1);
      expect(response.limit).toBe(50);
      expect(response.offset).toBe(0);
      expect(response.documents[0]).toMatchObject({
        id: docId,
        ownerId,
        ownerEmail: 'owner@example.com',
        orphaned: false,
      });
    });

    it('passes owner, kind, source and orphan filters through', async () => {
      const listAdminLibraryDocuments = jest
        .fn()
        .mockResolvedValue({ documents: [], total: 0 });
      const deps = createDeps({ listAdminLibraryDocuments });
      const handlers = createAdminLibraryHandlers(deps);
      const { req, res } = createReqRes({
        query: { owner: ownerId, kind: 'pdf', source: 'raindrop', orphan: 'true' },
      });

      await handlers.listDocuments(req, res);

      expect(listAdminLibraryDocuments).toHaveBeenCalledWith({
        owner: ownerId,
        kind: 'pdf',
        source: 'raindrop',
        orphan: true,
        limit: 50,
        offset: 0,
      });
    });

    it('caps limit at 100', async () => {
      const listAdminLibraryDocuments = jest
        .fn()
        .mockResolvedValue({ documents: [], total: 0 });
      const deps = createDeps({ listAdminLibraryDocuments });
      const handlers = createAdminLibraryHandlers(deps);
      const { req, res } = createReqRes({ query: { limit: '500' } });

      await handlers.listDocuments(req, res);

      expect(listAdminLibraryDocuments).toHaveBeenCalledWith(
        expect.objectContaining({ limit: 100 }),
      );
    });

    it('rejects an unknown kind', async () => {
      const deps = createDeps();
      const handlers = createAdminLibraryHandlers(deps);
      const { req, res, status, json } = createReqRes({ query: { kind: 'tweet' } });

      await handlers.listDocuments(req, res);

      expect(status).toHaveBeenCalledWith(400);
      expect(json).toHaveBeenCalledWith({ error: 'invalid-kind' });
    });

    it('rejects an unknown source', async () => {
      const deps = createDeps();
      const handlers = createAdminLibraryHandlers(deps);
      const { req, res, status, json } = createReqRes({ query: { source: 'pocket' } });

      await handlers.listDocuments(req, res);

      expect(status).toHaveBeenCalledWith(400);
      expect(json).toHaveBeenCalledWith({ error: 'invalid-source' });
    });

    it('rejects a non-boolean orphan filter', async () => {
      const deps = createDeps();
      const handlers = createAdminLibraryHandlers(deps);
      const { req, res, status, json } = createReqRes({ query: { orphan: 'maybe' } });

      await handlers.listDocuments(req, res);

      expect(status).toHaveBeenCalledWith(400);
      expect(json).toHaveBeenCalledWith({ error: 'invalid-orphan' });
    });

    it('rejects a malformed owner id', async () => {
      const deps = createDeps();
      const handlers = createAdminLibraryHandlers(deps);
      const { req, res, status, json } = createReqRes({ query: { owner: 'not-an-id' } });

      await handlers.listDocuments(req, res);

      expect(status).toHaveBeenCalledWith(400);
      expect(json).toHaveBeenCalledWith({ error: 'invalid-owner' });
    });
  });

  describe('getDocument', () => {
    it('returns the full document with body and owner', async () => {
      const doc = { ...mockDoc(), contentHtml: '<p>Body</p>', text: 'Body' };
      const deps = createDeps({
        getAdminLibraryDocument: jest.fn().mockResolvedValue(doc),
      });
      const handlers = createAdminLibraryHandlers(deps);
      const { req, res, status, json } = createReqRes({ params: { id: docId } });

      await handlers.getDocument(req, res);

      expect(status).toHaveBeenCalledWith(200);
      expect(json.mock.calls[0][0]).toMatchObject({
        id: docId,
        contentHtml: '<p>Body</p>',
        text: 'Body',
        ownerEmail: 'owner@example.com',
      });
    });

    it('returns 404 doc-not-found when missing', async () => {
      const deps = createDeps();
      const handlers = createAdminLibraryHandlers(deps);
      const { req, res, status, json } = createReqRes({ params: { id: docId } });

      await handlers.getDocument(req, res);

      expect(status).toHaveBeenCalledWith(404);
      expect(json).toHaveBeenCalledWith({ error: 'doc-not-found' });
    });
  });

  describe('deleteDocument', () => {
    it('deletes, audits, and returns the audit id', async () => {
      const recordAuditEntry = jest.fn().mockResolvedValue(mockAuditEntry());
      const deleteAdminLibraryDocument = jest
        .fn()
        .mockResolvedValue({ ownerId, title: 'Spaced repetition for engineers' });
      const deps = createDeps({ recordAuditEntry, deleteAdminLibraryDocument });
      const handlers = createAdminLibraryHandlers(deps);
      const { req, res, status, json } = createReqRes({ params: { id: docId } });

      await handlers.deleteDocument(req, res);

      expect(deleteAdminLibraryDocument).toHaveBeenCalledWith(docId);
      expect(recordAuditEntry).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'library.document_deleted',
          target: {
            type: 'library_document',
            id: docId,
            name: 'Spaced repetition for engineers',
          },
          metadata: { ownerId, source: 'admin' },
        }),
        { failClosed: true },
      );
      expect(status).toHaveBeenCalledWith(200);
      expect(json).toHaveBeenCalledWith({
        id: docId,
        deleted: true,
        auditId: auditId.toString(),
      });
    });

    it('returns 404 doc-not-found without auditing when missing', async () => {
      const recordAuditEntry = jest.fn();
      const deps = createDeps({ recordAuditEntry });
      const handlers = createAdminLibraryHandlers(deps);
      const { req, res, status, json } = createReqRes({ params: { id: docId } });

      await handlers.deleteDocument(req, res);

      expect(status).toHaveBeenCalledWith(404);
      expect(json).toHaveBeenCalledWith({ error: 'doc-not-found' });
      expect(recordAuditEntry).not.toHaveBeenCalled();
    });

    it('returns 500 audit-failed when the audit write resolves to null', async () => {
      const deleteAdminLibraryDocument = jest
        .fn()
        .mockResolvedValue({ ownerId, title: 'Title' });
      const deps = createDeps({
        deleteAdminLibraryDocument,
        recordAuditEntry: jest.fn().mockResolvedValue(null),
      });
      const handlers = createAdminLibraryHandlers(deps);
      const { req, res, status, json } = createReqRes({ params: { id: docId } });

      await handlers.deleteDocument(req, res);

      expect(status).toHaveBeenCalledWith(500);
      expect(json).toHaveBeenCalledWith({ error: 'audit-failed' });
    });

    it('returns 500 audit-failed when the audit write throws', async () => {
      const deleteAdminLibraryDocument = jest
        .fn()
        .mockResolvedValue({ ownerId, title: 'Title' });
      const deps = createDeps({
        deleteAdminLibraryDocument,
        recordAuditEntry: jest.fn().mockRejectedValue(new Error('audit down')),
      });
      const handlers = createAdminLibraryHandlers(deps);
      const { req, res, status, json } = createReqRes({ params: { id: docId } });

      await handlers.deleteDocument(req, res);

      expect(status).toHaveBeenCalledWith(500);
      expect(json).toHaveBeenCalledWith({ error: 'audit-failed' });
    });

    it('returns 401 without a caller', async () => {
      const deps = createDeps();
      const handlers = createAdminLibraryHandlers(deps);
      const { req, res, status, json } = createReqRes({ params: { id: docId }, user: null });

      await handlers.deleteDocument(req, res);

      expect(status).toHaveBeenCalledWith(401);
      expect(json).toHaveBeenCalledWith({ error: 'Authentication required' });
    });
  });

  describe('listBriefs', () => {
    it('returns briefs without markdown or html', async () => {
      const deps = createDeps({
        listAdminLibraryBriefs: jest
          .fn()
          .mockResolvedValue({ briefs: [mockBrief()], total: 1 }),
      });
      const handlers = createAdminLibraryHandlers(deps);
      const { req, res, status, json } = createReqRes();

      await handlers.listBriefs(req, res);

      expect(status).toHaveBeenCalledWith(200);
      const response = json.mock.calls[0][0];
      expect(response.briefs).toHaveLength(1);
      expect(response.briefs[0]).not.toHaveProperty('markdown');
      expect(response.briefs[0]).not.toHaveProperty('html');
      expect(response.briefs[0]).toMatchObject({
        id: briefId,
        ownerEmail: 'owner@example.com',
        status: 'ready',
      });
    });

    it('passes owner and date filters through', async () => {
      const listAdminLibraryBriefs = jest.fn().mockResolvedValue({ briefs: [], total: 0 });
      const deps = createDeps({ listAdminLibraryBriefs });
      const handlers = createAdminLibraryHandlers(deps);
      const { req, res } = createReqRes({ query: { owner: ownerId, date: '2024-01-02' } });

      await handlers.listBriefs(req, res);

      expect(listAdminLibraryBriefs).toHaveBeenCalledWith({
        owner: ownerId,
        date: '2024-01-02',
        limit: 50,
        offset: 0,
      });
    });

    it('rejects an impossible calendar date', async () => {
      const deps = createDeps();
      const handlers = createAdminLibraryHandlers(deps);
      const { req, res, status, json } = createReqRes({ query: { date: '2026-02-31' } });

      await handlers.listBriefs(req, res);

      expect(status).toHaveBeenCalledWith(400);
      expect(json).toHaveBeenCalledWith({ error: 'invalid-date' });
    });

    it('rejects a malformed owner id', async () => {
      const deps = createDeps();
      const handlers = createAdminLibraryHandlers(deps);
      const { req, res, status, json } = createReqRes({ query: { owner: 'nope' } });

      await handlers.listBriefs(req, res);

      expect(status).toHaveBeenCalledWith(400);
      expect(json).toHaveBeenCalledWith({ error: 'invalid-owner' });
    });
  });

  describe('getBrief', () => {
    it('returns the full brief including markdown and html', async () => {
      const brief = { ...mockBrief(), markdown: '# Brief', html: '<h1>Brief</h1>' };
      const deps = createDeps({
        getAdminLibraryBrief: jest.fn().mockResolvedValue(brief),
      });
      const handlers = createAdminLibraryHandlers(deps);
      const { req, res, status, json } = createReqRes({ params: { id: briefId } });

      await handlers.getBrief(req, res);

      expect(status).toHaveBeenCalledWith(200);
      expect(json.mock.calls[0][0]).toMatchObject({
        id: briefId,
        markdown: '# Brief',
        html: '<h1>Brief</h1>',
      });
    });

    it('returns 404 brief-not-found when missing', async () => {
      const deps = createDeps();
      const handlers = createAdminLibraryHandlers(deps);
      const { req, res, status, json } = createReqRes({ params: { id: briefId } });

      await handlers.getBrief(req, res);

      expect(status).toHaveBeenCalledWith(404);
      expect(json).toHaveBeenCalledWith({ error: 'brief-not-found' });
    });
  });

  describe('listPublicLinks', () => {
    it('returns links with an absolute public url and no token', async () => {
      const deps = createDeps({
        listAdminLibraryShares: jest
          .fn()
          .mockResolvedValue({ links: [mockShareRow()], total: 1 }),
      });
      const handlers = createAdminLibraryHandlers(deps);
      const { req, res, status, json } = createReqRes();

      await handlers.listPublicLinks(req, res);

      expect(status).toHaveBeenCalledWith(200);
      const response = json.mock.calls[0][0];
      expect(response.total).toBe(1);
      expect(response.links[0]).toEqual({
        id: shareId,
        documentId: docId,
        documentTitle: 'Spaced repetition for engineers',
        ownerId,
        ownerEmail: 'owner@example.com',
        url: 'https://mindferry.boetha.com/share/library/test-token-1234567890',
        createdAt: new Date('2024-01-03T00:00:00Z'),
      });
      expect(response.links[0]).not.toHaveProperty('token');
    });

    it('falls back to the bare path when there is no Host header', async () => {
      const deps = createDeps({
        listAdminLibraryShares: jest
          .fn()
          .mockResolvedValue({ links: [mockShareRow()], total: 1 }),
      });
      const handlers = createAdminLibraryHandlers(deps);
      const { req, res, json } = createReqRes({ headers: {} });

      await handlers.listPublicLinks(req, res);

      expect(json.mock.calls[0][0].links[0].url).toBe('/share/library/test-token-1234567890');
    });
  });

  describe('revokePublicLink', () => {
    it('revokes, audits, and returns the audit id', async () => {
      const recordAuditEntry = jest.fn().mockResolvedValue(mockAuditEntry());
      const deleteAdminLibraryShare = jest.fn().mockResolvedValue({
        ownerId,
        documentId: docId,
        documentTitle: 'Spaced repetition for engineers',
      });
      const deps = createDeps({ recordAuditEntry, deleteAdminLibraryShare });
      const handlers = createAdminLibraryHandlers(deps);
      const { req, res, status, json } = createReqRes({ params: { id: shareId } });

      await handlers.revokePublicLink(req, res);

      expect(deleteAdminLibraryShare).toHaveBeenCalledWith(shareId);
      expect(recordAuditEntry).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'library.public_link_revoked',
          target: {
            type: 'library_share',
            id: shareId,
            name: 'Spaced repetition for engineers',
          },
          metadata: { documentId: docId, ownerId, source: 'admin' },
        }),
        { failClosed: true },
      );
      expect(status).toHaveBeenCalledWith(200);
      expect(json).toHaveBeenCalledWith({
        id: shareId,
        revoked: true,
        auditId: auditId.toString(),
      });
    });

    it('returns 404 link-not-found without auditing when missing', async () => {
      const recordAuditEntry = jest.fn();
      const deps = createDeps({ recordAuditEntry });
      const handlers = createAdminLibraryHandlers(deps);
      const { req, res, status, json } = createReqRes({ params: { id: shareId } });

      await handlers.revokePublicLink(req, res);

      expect(status).toHaveBeenCalledWith(404);
      expect(json).toHaveBeenCalledWith({ error: 'link-not-found' });
      expect(recordAuditEntry).not.toHaveBeenCalled();
    });
  });

  describe('listStripeEvents', () => {
    it('returns events with the capped limit', async () => {
      const deps = createDeps({
        listStripeEvents: jest.fn().mockResolvedValue([mockStripeEvent()]),
      });
      const handlers = createAdminLibraryHandlers(deps);
      const { req, res, status, json } = createReqRes({ query: { limit: '500' } });

      await handlers.listStripeEvents(req, res);

      expect(deps.listStripeEvents).toHaveBeenCalledWith(100);
      expect(status).toHaveBeenCalledWith(200);
      const response = json.mock.calls[0][0];
      expect(response.limit).toBe(100);
      expect(response.events[0]).toMatchObject({
        eventId: 'evt_123',
        type: 'checkout.session.completed',
      });
      expect(response).not.toHaveProperty('total');
    });

    it('defaults to limit 50', async () => {
      const listStripeEvents = jest.fn().mockResolvedValue([]);
      const deps = createDeps({ listStripeEvents });
      const handlers = createAdminLibraryHandlers(deps);
      const { req, res, json } = createReqRes();

      await handlers.listStripeEvents(req, res);

      expect(listStripeEvents).toHaveBeenCalledWith(50);
      expect(json.mock.calls[0][0]).toEqual({ events: [], limit: 50 });
    });
  });
});
