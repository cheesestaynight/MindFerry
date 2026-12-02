import type {
  LibraryBookInput,
  LibraryBriefInput,
  LibraryBriefRecord,
  LibraryDocumentInput,
  LibraryDocumentRecord,
  LibraryFeedState,
  LibraryFolderRecord,
  LibraryHighlightRecord,
  LibraryMethods,
  LibraryProgressRecord,
  LibraryResourceRecord,
  LibrarySessionRecord,
  LibraryUnitRecord,
  LibraryViewRecord,
} from '@librechat/data-schemas';

/** In-memory stand-in for the data-schemas library methods, keyed by user so isolation is testable. */
export function createFakeLibraryMethods() {
  let counter = 0;
  const nextId = () => `id${++counter}`;
  const documents = new Map<string, LibraryDocumentRecord & { userId: string }>();
  const highlights = new Map<string, LibraryHighlightRecord & { userId: string }>();
  const progress = new Map<string, LibraryProgressRecord & { userId: string }>();
  const briefs = new Map<string, LibraryBriefRecord>();
  const units = new Map<string, LibraryUnitRecord & { userId: string }>();
  const resources = new Map<string, LibraryResourceRecord & { userId: string }>();
  const sources = new Map<string, Uint8Array>();
  const reviews = new Map<string, { reviewedAt: Date; muted: boolean }>();
  const inboxes = new Map<string, { tokenHash: string; createdAt: Date }>();
  const manualBooks = new Set<string>();
  const sessions = new Map<string, LibrarySessionRecord & { userId: string }>();
  const shares = new Map<
    string,
    { documentId: string; token: string; includeHighlights: boolean; createdAt: Date }
  >();
  const folders = new Map<string, LibraryFolderRecord & { userId: string }>();
  const views = new Map<string, LibraryViewRecord & { userId: string }>();
  const feeds = new Map<string, LibraryFeedState & { userId: string }>();

  const methods: LibraryMethods = {
    async saveLibraryDocument(userId, input: LibraryDocumentInput) {
      const existing = [...documents.values()].find(
        (d) => d.userId === userId && d.urlKey === input.urlKey,
      );
      const now = new Date();
      if (existing) {
        const contentChanged = existing.contentHash !== input.contentHash;
        const { location: _ignored, tags: _tags, ...content } = input;
        Object.assign(existing, content, { updatedAt: now });
        return { document: { ...existing }, created: false, contentChanged };
      }
      const document = {
        ...input,
        userId,
        id: nextId(),
        kind: input.kind ?? 'article',
        unitCount: input.unitCount ?? 0,
        toc: input.toc ?? [],
        location: input.location ?? 'inbox',
        tags: input.tags ?? [],
        hasSource: false,
        createdAt: now,
        updatedAt: now,
      } as LibraryDocumentRecord & { userId: string };
      documents.set(document.id, document);
      return { document: { ...document }, created: true, contentChanged: false };
    },
    async saveLibraryBook(userId, input: LibraryBookInput) {
      const { units: incoming, resources: images = [], ...rest } = input;
      const saved = await methods.saveLibraryDocument(userId, {
        ...rest,
        unitCount: incoming.length,
      });
      if (saved.created || saved.contentChanged) {
        for (const key of [...units.keys()]) {
          if (key.startsWith(`${saved.document.id}:`)) units.delete(key);
        }
        for (const key of [...resources.keys()]) {
          if (key.startsWith(`${saved.document.id}:`)) resources.delete(key);
        }
        for (const image of images) {
          resources.set(`${saved.document.id}:${image.path}`, {
            path: image.path,
            mediaType: image.mediaType,
            bytes: Buffer.from(image.bytes),
            userId,
          });
        }
        for (const unit of incoming) {
          units.set(`${saved.document.id}:${unit.index}`, {
            ...unit,
            userId,
            documentId: saved.document.id,
            contentHtml: unit.contentHtml ?? '',
          });
        }
      }
      return saved;
    },
    async setLibraryThumbnail(userId, documentId, image) {
      const document = documents.get(documentId);
      if (!document || document.userId !== userId) return false;
      resources.set(`${documentId}:__thumbnail__`, {
        path: '__thumbnail__',
        mediaType: image.mediaType,
        bytes: Buffer.from(image.bytes),
        userId,
      });
      document.thumbnailPath = '__thumbnail__';
      return true;
    },
    async getLibraryResource(userId, documentId, path) {
      const found = resources.get(`${documentId}:${path}`);
      return found && found.userId === userId
        ? { path: found.path, mediaType: found.mediaType, bytes: found.bytes }
        : null;
    },
    async listLibraryUnits(userId, documentId) {
      return [...units.values()]
        .filter((u) => u.userId === userId && u.documentId === documentId)
        .sort((a, b) => a.index - b.index)
        .map(({ index, kind, title, wordCount, contentHash }) => ({
          index,
          kind,
          title,
          wordCount,
          contentHash,
        }));
    },
    async getLibraryUnit(userId, documentId, index) {
      const unit = units.get(`${documentId}:${index}`);
      return unit && unit.userId === userId ? { ...unit } : null;
    },
    async listLibraryDocumentsByIds(userId, ids) {
      return ids
        .map((id) => documents.get(id))
        .filter(
          (d, i, all): d is NonNullable<typeof d> =>
            !!d && d.userId === userId && all.indexOf(d) === i,
        )
        .map(({ text: _text, contentHtml: _html, ...summary }) => ({ ...summary }));
    },
    async getLibraryDocument(userId, id) {
      const doc = documents.get(id);
      return doc && doc.userId === userId ? { ...doc } : null;
    },
    async getLibraryDocumentByUrlKey(userId, urlKey) {
      if (typeof urlKey !== 'string' || urlKey.length === 0) {
        return null;
      }
      const doc = [...documents.values()].find((d) => d.userId === userId && d.urlKey === urlKey);
      if (!doc) {
        return null;
      }
      const { text: _text, contentHtml: _html, ...summary } = doc;
      return { ...summary };
    },
    async listLibraryDocuments(userId, query) {
      return [...documents.values()]
        .filter(
          (d) =>
            d.userId === userId &&
            (!query.location || d.location === query.location) &&
            (!query.kind || d.kind === query.kind) &&
            (!query.tag || d.tags.includes(query.tag)) &&
            (!query.status ||
              (query.status === 'none' ? !d.readingStatus : d.readingStatus === query.status)) &&
            (!query.folder ||
              (query.folder === 'none' ? !d.folderId : d.folderId === query.folder)),
        )
        .slice(0, query.limit);
    },
    async countLibraryDocuments(userId) {
      return [...documents.values()].filter((d) => d.userId === userId).length;
    },
    async searchLibraryDocuments(userId, query, limit) {
      return [...documents.values()]
        .filter((d) => d.userId === userId && d.text.includes(query))
        .slice(0, limit);
    },
    async updateLibraryDocument(userId, id, patch) {
      const doc = documents.get(id);
      if (!doc || doc.userId !== userId) return null;
      const { folderId, ...rest } = patch;
      if (typeof folderId === 'string') {
        const folder = folders.get(folderId);
        if (!folder || folder.userId !== userId) return null;
        doc.folderId = folderId;
      } else if (folderId === null) {
        delete doc.folderId;
      }
      Object.assign(doc, rest);
      for (const field of ['byline', 'note', 'summary', 'readingStatus', 'rating'] as const) {
        if (field in patch && !doc[field]) delete doc[field];
      }
      return { ...doc };
    },
    async deleteLibraryDocument(userId, id) {
      const doc = documents.get(id);
      if (!doc || doc.userId !== userId) return false;
      documents.delete(id);
      return true;
    },
    async createLibraryHighlight(userId, input) {
      const doc = documents.get(input.documentId);
      if (!doc || doc.userId !== userId) return null;
      const now = new Date();
      const highlight = {
        id: nextId(),
        userId,
        documentId: input.documentId,
        anchor: input.anchor,
        color: input.color ?? 'yellow',
        note: input.note,
        tags: input.tags ?? [],
        unit: input.unit,
        contentHash: input.contentHash,
        orphaned: false,
        createdAt: now,
        updatedAt: now,
      } as LibraryHighlightRecord & { userId: string };
      highlights.set(highlight.id, highlight);
      return { ...highlight };
    },
    async listLibraryHighlights(userId, documentId) {
      return [...highlights.values()].filter(
        (h) => h.userId === userId && (!documentId || h.documentId === documentId),
      );
    },
    async updateLibraryHighlight(userId, id, patch) {
      const h = highlights.get(id);
      if (!h || h.userId !== userId) return null;
      const { note, ...rest } = patch;
      Object.assign(h, rest);
      if (note === null) delete h.note;
      else if (note !== undefined) h.note = note;
      return { ...h };
    },
    async deleteLibraryHighlight(userId, id) {
      const h = highlights.get(id);
      if (!h || h.userId !== userId) return false;
      highlights.delete(id);
      return true;
    },
    async rotateLibraryInbox(userId, tokenHash) {
      const createdAt = new Date();
      inboxes.set(userId, { tokenHash, createdAt });
      return { createdAt };
    },
    async getLibraryInbox(userId) {
      const inbox = inboxes.get(userId);
      return inbox ? { createdAt: inbox.createdAt } : null;
    },
    async deleteLibraryInbox(userId) {
      return inboxes.delete(userId);
    },
    async findLibraryInboxOwner(tokenHash) {
      for (const [userId, inbox] of inboxes) {
        if (inbox.tokenHash === tokenHash) return { userId };
      }
      return null;
    },
    async importLibraryManualBooks(userId, books) {
      let created = 0;
      for (const book of books) {
        const key = `${userId}:${book.externalId ?? nextId()}`;
        if (manualBooks.has(key)) continue;
        manualBooks.add(key);
        created++;
        const id = nextId();
        documents.set(id, {
          id,
          userId,
          kind: 'manual',
          title: book.title,
          ...(book.byline ? { byline: book.byline } : {}),
          ...(book.pages ? { pages: book.pages } : {}),
          ...(book.readingStatus ? { readingStatus: book.readingStatus } : {}),
          ...(book.rating ? { rating: book.rating } : {}),
          location: book.location ?? 'inbox',
          tags: book.tags ?? [],
          text: '',
          contentHtml: '',
        } as never);
      }
      return { created, existing: books.length - created };
    },
    async createLibraryManualBook(userId, book) {
      await this.importLibraryManualBooks(userId, [
        { ...book, externalId: book.externalId ?? nextId() },
      ]);
      const found = [...documents.values()]
        .filter((d) => d.userId === userId && d.kind === 'manual')
        .pop();
      return { ...found! } as never;
    },
    async saveLibrarySession(userId, documentId, sid, input, now = new Date()) {
      if (documents.get(documentId)?.userId !== userId) return null;
      const existing = sessions.get(`${userId}:${sid}`);
      if (existing && existing.documentId !== documentId) return null;
      const next = {
        id: sid,
        userId,
        documentId,
        kind: 'auto' as const,
        startedAt: existing?.startedAt ?? input.startedAt,
        endedAt: now,
        activeSeconds: Math.max(existing?.activeSeconds ?? 0, input.activeSeconds),
        words: Math.max(existing?.words ?? 0, input.words),
      };
      sessions.set(`${userId}:${sid}`, next);
      return { ...next };
    },
    async addLibraryManualSession(userId, documentId, input, now = new Date()) {
      if (documents.get(documentId)?.userId !== userId) return null;
      const startedAt = input.date ?? now;
      const next = {
        id: `manual-${sessions.size}`.padEnd(22, 'x'),
        userId,
        documentId,
        kind: 'manual' as const,
        startedAt,
        endedAt: new Date(startedAt.getTime() + input.minutes * 60_000),
        activeSeconds: input.minutes * 60,
        words: input.words ?? 0,
      };
      sessions.set(`${userId}:${next.id}`, next);
      return { ...next };
    },
    async getLibrarySessions(userId, documentId, limit) {
      const mine = [...sessions.values()]
        .filter((s) => s.userId === userId && s.documentId === documentId)
        .sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime());
      return {
        sessions: mine.slice(0, limit).map(({ userId: _owner, ...rest }) => rest),
        totals: {
          seconds: mine.reduce((sum, s) => sum + s.activeSeconds, 0),
          words: mine.reduce((sum, s) => sum + s.words, 0),
          sessions: mine.length,
        },
      };
    },
    async deleteLibrarySession(userId, documentId, sid) {
      const found = sessions.get(`${userId}:${sid}`);
      if (!found || found.documentId !== documentId) return false;
      return sessions.delete(`${userId}:${sid}`);
    },
    async getLibraryReadingStats(userId, options) {
      const mine = [...sessions.values()].filter((s) => s.userId === userId);
      return {
        days: [],
        totals: {
          seconds: mine.reduce((sum, s) => sum + s.activeSeconds, 0),
          words: mine.reduce((sum, s) => sum + s.words, 0),
          sessions: mine.length,
          documents: new Set(mine.map((s) => s.documentId)).size,
          finished: options.days,
        },
        longestSessionSeconds: Math.max(0, ...mine.map((s) => s.activeSeconds)),
      };
    },
    async getLibraryShare(userId, documentId) {
      const share = shares.get(`${userId}:${documentId}`);
      return share
        ? {
            token: share.token,
            includeHighlights: share.includeHighlights,
            createdAt: share.createdAt,
          }
        : null;
    },
    async upsertLibraryShare(userId, documentId, options) {
      if (documents.get(documentId)?.userId !== userId) return null;
      const key = `${userId}:${documentId}`;
      const share = shares.get(key) ?? {
        documentId,
        token: `tok${shares.size}`.padEnd(22, 'x'),
        includeHighlights: false,
        createdAt: new Date(),
      };
      share.includeHighlights = options.includeHighlights;
      shares.set(key, share);
      return {
        token: share.token,
        includeHighlights: share.includeHighlights,
        createdAt: share.createdAt,
      };
    },
    async deleteLibraryShare(userId, documentId) {
      return shares.delete(`${userId}:${documentId}`);
    },
    async findLibraryShareByToken(token) {
      for (const [key, share] of shares) {
        if (share.token === token) {
          return {
            userId: key.slice(0, key.indexOf(':')),
            documentId: share.documentId,
            includeHighlights: share.includeHighlights,
          };
        }
      }
      return null;
    },
    async listAdminLibraryDocuments(query) {
      /** The fake tracks no User rows, so every document reads as owned;
       * `orphan: true` matches nothing, `orphan: false` matches everything. */
      const rows = [...documents.values()]
        .filter((d) => (query.owner === undefined ? true : d.userId === query.owner))
        .filter((d) => (query.kind === undefined ? true : d.kind === query.kind))
        .filter((d) => {
          if (query.source === undefined) {
            return true;
          }
          if (query.source === 'web') {
            return d.source?.provider === undefined;
          }
          return d.source?.provider === query.source;
        })
        .filter(() => (query.orphan === undefined ? true : query.orphan === false))
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
      const total = rows.length;
      const page = rows.slice(query.offset ?? 0, (query.offset ?? 0) + query.limit);
      return {
        documents: page.map((d) => {
          const { userId, ...rest } = d;
          return { ...rest, ownerId: userId, ownerEmail: null, ownerName: null, orphaned: false };
        }),
        total,
      };
    },
    async getAdminLibraryDocument(id) {
      const doc = documents.get(id);
      if (!doc) return null;
      const { userId, ...rest } = doc;
      return { ...rest, ownerId: userId, ownerEmail: null, ownerName: null, orphaned: false };
    },
    async deleteAdminLibraryDocument(id) {
      const doc = documents.get(id);
      if (!doc) return null;
      documents.delete(id);
      for (const [key, h] of [...highlights.entries()]) {
        if (h.documentId === id) highlights.delete(key);
      }
      for (const key of [...progress.keys()]) {
        if (key.endsWith(`:${id}`)) progress.delete(key);
      }
      for (const key of [...units.keys()]) {
        if (key.startsWith(`${id}:`)) units.delete(key);
      }
      for (const key of [...resources.keys()]) {
        if (key.startsWith(`${id}:`)) resources.delete(key);
      }
      for (const key of [...sources.keys()]) {
        if (key.startsWith(`${id}:`)) sources.delete(key);
      }
      for (const key of [...shares.keys()]) {
        if (key.endsWith(`:${id}`)) shares.delete(key);
      }
      for (const key of [...sessions.keys()]) {
        if (sessions.get(key)?.documentId === id) sessions.delete(key);
      }
      return { ownerId: doc.userId, title: doc.title };
    },
    async listAdminLibraryBriefs(query) {
      const rows = [...briefs.values()]
        .filter((b) => (query.owner === undefined ? true : b.userId === query.owner))
        .filter((b) =>
          query.date === undefined ? true : b.createdAt.toISOString().slice(0, 10) === query.date,
        )
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
      const total = rows.length;
      const page = rows.slice(query.offset ?? 0, (query.offset ?? 0) + query.limit);
      return {
        briefs: page.map((b) => {
          const { markdown: _markdown, html: _html, ...rest } = b;
          return { ...rest, ownerEmail: null, ownerName: null };
        }),
        total,
      };
    },
    async getAdminLibraryBrief(id) {
      const record = briefs.get(id);
      return record ? { ...record, ownerEmail: null, ownerName: null } : null;
    },
    async listAdminLibraryShares(query) {
      const rows = [...shares.entries()]
        .map(([key, share]) => ({
          id: key,
          documentId: share.documentId,
          documentTitle: documents.get(share.documentId)?.title ?? null,
          ownerId: key.slice(0, key.indexOf(':')),
          ownerEmail: null,
          token: share.token,
          createdAt: share.createdAt,
        }))
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
      const total = rows.length;
      return { links: rows.slice(query.offset ?? 0, (query.offset ?? 0) + query.limit), total };
    },
    async deleteAdminLibraryShare(id) {
      const share = shares.get(id);
      if (!share) return null;
      shares.delete(id);
      return {
        ownerId: id.slice(0, id.indexOf(':')),
        documentId: share.documentId,
        documentTitle: documents.get(share.documentId)?.title ?? null,
      };
    },
    async listLibraryReviewHighlights(userId, since, limit) {
      const seen = (h: LibraryHighlightRecord & { userId: string }) =>
        (reviews.get(h.id)?.reviewedAt ?? new Date(0)).getTime();
      return [...highlights.values()]
        .filter(
          (h) =>
            h.userId === userId &&
            !h.orphaned &&
            !reviews.get(h.id)?.muted &&
            (reviews.get(h.id)?.reviewedAt ?? new Date(0)) < since,
        )
        .sort((a, b) => seen(a) - seen(b) || b.createdAt.getTime() - a.createdAt.getTime())
        .slice(0, Math.max(limit, 0))
        .map((h) => ({ ...h }));
    },
    async countLibraryReviewedSince(userId, since) {
      return [...highlights.values()].filter(
        (h) => h.userId === userId && (reviews.get(h.id)?.reviewedAt ?? new Date(0)) >= since,
      ).length;
    },
    async markLibraryHighlightReviewed(userId, id, options = {}) {
      const h = highlights.get(id);
      if (!h || h.userId !== userId) return false;
      reviews.set(id, {
        reviewedAt: new Date(),
        muted: options.mute === true || !!reviews.get(id)?.muted,
      });
      return true;
    },
    async reanchorLibraryHighlights(userId, documentId, results) {
      let modified = 0;
      for (const result of results) {
        const h = highlights.get(result.id);
        if (!h || h.userId !== userId || h.documentId !== documentId) continue;
        if (result.anchor) {
          h.anchor = result.anchor;
          h.orphaned = false;
          h.contentHash = result.contentHash;
        } else {
          h.orphaned = true;
        }
        modified++;
      }
      return modified;
    },
    async getLibraryProgress(userId, documentId) {
      const p = progress.get(`${userId}:${documentId}`);
      return p ? { ...p } : null;
    },
    async setLibraryProgress(userId, documentId, textOffset, contentHash, unitIndex) {
      const doc = documents.get(documentId);
      if (!doc || doc.userId !== userId) return null;
      const record = {
        userId,
        documentId,
        textOffset,
        contentHash,
        ...(unitIndex === undefined ? {} : { unitIndex }),
        updatedAt: new Date(),
      };
      progress.set(`${userId}:${documentId}`, record);
      return { ...record };
    },
    async createLibraryBrief(input: LibraryBriefInput) {
      const now = new Date();
      const record = {
        ...input,
        id: nextId(),
        status: 'running' as const,
        markdown: null,
        html: null,
        wordCount: 0,
        sourcesUsed: 0,
        costUsd: 0,
        inputTokens: 0,
        outputTokens: 0,
        error: null,
        createdAt: now,
        updatedAt: now,
      };
      briefs.set(record.id, record);
      return { ...record };
    },
    async updateLibraryBrief(
      userId: string,
      briefId: string,
      patch: Partial<{
        status: 'running' | 'ready' | 'failed';
        markdown: string | null;
        html: string | null;
        wordCount: number;
        sourcesUsed: number;
        costUsd: number;
        inputTokens: number;
        outputTokens: number;
        error: string | null;
      }>,
    ) {
      const record = briefs.get(briefId);
      if (!record || record.userId !== userId) return null;
      Object.assign(record, patch, { updatedAt: new Date() });
      return { ...record };
    },
    async listLibraryBriefs(userId: string, limit?: number) {
      const rows = [...briefs.values()]
        .filter((brief) => brief.userId === userId)
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
      return (limit === undefined ? rows : rows.slice(0, limit)).map((brief) => ({ ...brief }));
    },
    async getLibraryBrief(userId: string, briefId: string) {
      const record = briefs.get(briefId);
      return record && record.userId === userId ? { ...record } : null;
    },
    async deleteLibraryBrief(userId: string, briefId: string) {
      const record = briefs.get(briefId);
      if (!record || record.userId !== userId) return false;
      briefs.delete(briefId);
      return true;
    },
    async saveLibraryUnitText(userId, documentId, index, input, minChars) {
      const doc = documents.get(documentId);
      const unit = units.get(`${documentId}:${index}`);
      if (!doc || doc.userId !== userId || doc.kind !== 'pdf' || !unit)
        return { status: 'not_found' };
      if (unit.text.trim().length >= minChars) return { status: 'has_text' };
      Object.assign(unit, input);
      const all = [...units.values()].filter((u) => u.documentId === documentId);
      const chars = all.reduce((n, u) => n + u.text.trim().length, 0);
      doc.needsOcr = chars / all.length < 10;
      return { status: 'saved', needsOcr: doc.needsOcr, unit: { ...unit } };
    },
    async createLibraryFolder(userId, name, maxFolders) {
      const clean = name.trim().replace(/\s+/g, ' ');
      const mine = [...folders.values()].filter((f) => f.userId === userId);
      const existing = mine.find((f) => f.name.toLowerCase() === clean.toLowerCase());
      const count = (id: string) => [...documents.values()].filter((d) => d.folderId === id).length;
      if (existing)
        return { status: 'exists', folder: { ...existing, documentCount: count(existing.id) } };
      if (mine.length >= maxFolders) return { status: 'limit' };
      const folder = { id: nextId(), userId, name: clean, documentCount: 0, createdAt: new Date() };
      folders.set(folder.id, folder);
      return { status: 'created', folder: { ...folder } };
    },
    async listLibraryFolders(userId) {
      return [...folders.values()]
        .filter((f) => f.userId === userId)
        .map((f) => ({
          ...f,
          documentCount: [...documents.values()].filter((d) => d.folderId === f.id).length,
        }));
    },
    async renameLibraryFolder(userId, id, name) {
      const folder = folders.get(id);
      if (!folder || folder.userId !== userId) return { status: 'not_found' };
      const clean = name.trim().replace(/\s+/g, ' ');
      const clash = [...folders.values()].some(
        (f) => f.userId === userId && f.id !== id && f.name.toLowerCase() === clean.toLowerCase(),
      );
      if (clash) return { status: 'exists' };
      folder.name = clean;
      return { status: 'renamed', folder: { ...folder } };
    },
    async deleteLibraryFolder(userId, id) {
      const folder = folders.get(id);
      if (!folder || folder.userId !== userId) return false;
      folders.delete(id);
      for (const d of documents.values()) if (d.folderId === id) delete d.folderId;
      return true;
    },
    async createLibraryView(userId, name, filter, maxViews) {
      const clean = name.trim().replace(/\s+/g, ' ');
      const mine = [...views.values()].filter((v) => v.userId === userId);
      const existing = mine.find((v) => v.name.toLowerCase() === clean.toLowerCase());
      if (existing) return { status: 'exists', view: { ...existing } };
      if (mine.length >= maxViews) return { status: 'limit' };
      const view = { id: nextId(), userId, name: clean, filter, createdAt: new Date() };
      views.set(view.id, view);
      return { status: 'created', view: { ...view } };
    },
    async listLibraryViews(userId) {
      return [...views.values()].filter((v) => v.userId === userId).map((v) => ({ ...v }));
    },
    async renameLibraryView(userId, id, name) {
      const view = views.get(id);
      if (!view || view.userId !== userId) return { status: 'not_found' };
      const clean = name.trim().replace(/\s+/g, ' ');
      const clash = [...views.values()].some(
        (v) => v.userId === userId && v.id !== id && v.name.toLowerCase() === clean.toLowerCase(),
      );
      if (clash) return { status: 'exists' };
      view.name = clean;
      return { status: 'renamed', view: { ...view } };
    },
    async deleteLibraryView(userId, id) {
      const view = views.get(id);
      if (!view || view.userId !== userId) return false;
      views.delete(id);
      return true;
    },
    async saveLibrarySource(userId, documentId, bytes) {
      const doc = documents.get(documentId);
      if (!doc || doc.userId !== userId || doc.kind !== 'pdf' || bytes.byteLength === 0)
        return false;
      sources.set(documentId, bytes);
      doc.hasSource = true;
      return true;
    },
    async getLibrarySource(userId, documentId) {
      const doc = documents.get(documentId);
      const bytes = sources.get(documentId);
      return doc && doc.userId === userId && bytes ? Buffer.from(bytes) : null;
    },
    async deleteLibrarySource(userId, documentId) {
      const doc = documents.get(documentId);
      if (!doc || doc.userId !== userId || !sources.delete(documentId)) return false;
      doc.hasSource = false;
      return true;
    },
    async addLibraryFeed(userId, input, maxFeeds) {
      const mine = [...feeds.values()].filter((f) => f.userId === userId);
      const existing = mine.find((f) => f.feedUrl === input.feedUrl);
      if (existing) return { status: 'exists', feed: { ...existing } };
      if (mine.length >= maxFeeds) return { status: 'limit' };
      const feed = { ...input, userId, id: nextId(), seenKeys: [], createdAt: new Date() };
      feeds.set(feed.id, feed);
      return { status: 'added', feed: { ...feed } };
    },
    async listLibraryFeeds(userId) {
      return [...feeds.values()].filter((f) => f.userId === userId).map((f) => ({ ...f }));
    },
    async getLibraryFeed(userId, id) {
      const feed = feeds.get(id);
      return feed && feed.userId === userId ? { ...feed, seenKeys: [...feed.seenKeys] } : null;
    },
    async recordLibraryFeedRefresh(userId, id, refresh) {
      const feed = feeds.get(id);
      if (!feed || feed.userId !== userId) return false;
      if (refresh.title) feed.title = refresh.title;
      if (refresh.etag !== undefined) feed.etag = refresh.etag ?? undefined;
      if (refresh.lastModified !== undefined) feed.lastModified = refresh.lastModified ?? undefined;
      feed.seenKeys.push(...refresh.newKeys);
      feed.lastRefreshedAt = new Date();
      return true;
    },
    async deleteLibraryFeed(userId, id) {
      const feed = feeds.get(id);
      if (!feed || feed.userId !== userId) return false;
      feeds.delete(id);
      return true;
    },
    async deleteAllLibraryData() {
      return {
        documents: 0,
        highlights: 0,
        progress: 0,
        units: 0,
        resources: 0,
        sources: 0,
        folders: 0,
        feeds: 0,
        inboxes: 0,
        shares: 0,
        sessions: 0,
        views: 0,
      };
    },
  };
  return { methods, documents, highlights, progress, feeds, sources, folders, views, resources };
}
