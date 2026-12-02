const fs = require('node:fs');
const path = require('node:path');
const multer = require('multer');
const express = require('express');
const {
  createLibraryService,
  createLibraryIngest,
  getLibraryIsolation,
  getLibraryKeepPdfOriginals,
  getLibraryAutoTag,
  getLibraryReviewPerDay,
  getLibraryChatMaxChars,
  createLibraryHandlers,
  createLibraryTextGenerator,
  createLibraryInboxAuth,
  createLibraryShareAuth,
  librarySharedLimiter,
  libraryInboxLimiter,
  createRequireApiKeyAuth,
  restoreTenantContextFromReq,
  libraryBrowseLimiter,
  librarySaveLimiter,
  librarySummaryLimiter,
  libraryBriefLimiter,
  LIBRARY_MAX_UPLOAD_BYTES,
} = require('@librechat/api');
const { configMiddleware, requireJwtAuth } = require('~/server/middleware');
const { requirePro, requireLibraryCap } = require('@librechat/api');
const { importHubConversation } = require('~/server/utils/import/hub');
const { resolveSkyloomMediaPath } = require('~/server/services/skyloom');
const db = require('~/models');

const router = express.Router();

/**
 * The reading library: save an article by URL (or from HTML a client already holds), read it,
 * highlight it, and resume where you left off. Every route is a normal signed-in session, runs
 * `configMiddleware` first so the handler can read `contextHub.library.enabled`, and is scoped to
 * the caller in the service layer. Saving by URL makes the server fetch a third-party page, so it
 * has its own, much stricter rate limit than the read routes.
 */
/**
 * Untrusted pages, files and feeds are parsed in a restricted child process (see
 * `contextHub.library.isolation`). The parsers for one set of isolation settings are built once and
 * reused, so concurrency limits hold across requests; a change of settings builds a new set.
 */
const serviceBySettings = new Map();

function serviceFor(req) {
  const isolation = getLibraryIsolation(req.config);
  const keepPdfOriginals = getLibraryKeepPdfOriginals(req.config);
  const autoTag = getLibraryAutoTag(req.config);
  const reviewPerDay = getLibraryReviewPerDay(req.config);
  const chatMaxChars = getLibraryChatMaxChars(req.config);
  const key = JSON.stringify({ isolation, keepPdfOriginals, autoTag, reviewPerDay, chatMaxChars });
  let service = serviceBySettings.get(key);
  if (!service) {
    service = createLibraryService({
      methods: db,
      ingest: createLibraryIngest(isolation),
      keepPdfOriginals,
      autoTag,
      reviewPerDay,
      chatMaxChars,
    });
    serviceBySettings.set(key, service);
  }
  return service;
}

const handlers = createLibraryHandlers({
  service: serviceFor,
  importConversation: importHubConversation,
  generateText: createLibraryTextGenerator({ db }),
});

/**
 * The browser extension has no session: like the hub's MCP endpoint it authenticates with an Agent
 * API key (Settings → API Keys). A key can save pages for its owner and nothing else here.
 */
const apiKeyMiddleware = createRequireApiKeyAuth({
  validateAgentApiKey: db.validateAgentApiKey,
  findUser: db.findUser,
  isPrincipalActive: db.isAgentTriggerPrincipalActive,
});

const browse = [requireJwtAuth, configMiddleware, libraryBrowseLimiter];
const save = [requireJwtAuth, configMiddleware, librarySaveLimiter];

/**
 * A PDF or EPUB, held in memory only long enough to parse it: the file itself is not kept (unless
 * `contextHub.library.keepPdfOriginals` is on, for PDFs), just the text and chapters taken from it. The type is decided from the bytes, never from the file name or
 * the declared MIME type, so there is no file filter here.
 */
const uploadSingle = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: LIBRARY_MAX_UPLOAD_BYTES, files: 1 },
}).single('file');

function handleUpload(req, res, next) {
  uploadSingle(req, res, (err) => {
    if (err && err.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({
        error: {
          message: 'File exceeds the maximum allowed size',
          type: 'too_large',
          code: 'too_large',
        },
      });
    }
    if (err) {
      return res.status(400).json({
        error: {
          message: 'Could not read the upload',
          type: 'invalid_request',
          code: 'invalid_request',
        },
      });
    }
    next();
  });
}

/** A Goodreads export or a Kindle clippings file is plain text: it is read as the text it is, never as a file type. */
const textSingle = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1 },
}).single('file');

function handleTextUpload(req, res, next) {
  textSingle(req, res, (err) => {
    if (err && err.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({
        error: {
          message: 'File exceeds the maximum allowed size',
          type: 'too_large',
          code: 'too_large',
        },
      });
    }
    if (err) {
      return res.status(400).json({
        error: {
          message: 'Could not read the upload',
          type: 'invalid_request',
          code: 'invalid_request',
        },
      });
    }
    next();
  });
}

/**
 * A Skyloom clip stored on disk: streams the file with Range support (mirroring
 * Skyloom's own serveMedia) so the Library reader can play it. The document
 * must be the caller's own video, and the stored mediaPath must resolve inside
 * the video directory — the file name and type are never taken from the request.
 */
const SKYLOOM_MEDIA_TYPES = {
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
};

async function getLibraryMedia(req, res) {
  const userId = String(req.user._id || req.user.id);
  let document;
  try {
    document = await db.getLibraryDocument(userId, req.params.id);
  } catch {
    document = null;
  }
  if (!document || document.kind !== 'video' || !document.source || !document.source.mediaPath) {
    return res.status(404).json({
      error: { message: 'Video not found', type: 'not_found', code: 'not_found' },
    });
  }
  const filePath = resolveSkyloomMediaPath(userId, document.source.mediaPath);
  if (!filePath) {
    return res.status(404).json({
      error: { message: 'Video not found', type: 'not_found', code: 'not_found' },
    });
  }
  let size;
  try {
    size = (await fs.promises.stat(filePath)).size;
  } catch {
    return res.status(404).json({
      error: { message: 'Video not found', type: 'not_found', code: 'not_found' },
    });
  }
  const type =
    SKYLOOM_MEDIA_TYPES[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
  let start = 0;
  let end = size - 1;
  let status = 200;
  const range = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range || ''));
  if (range && (range[1] || range[2])) {
    if (range[1]) {
      start = Number(range[1]);
      if (range[2]) end = Math.min(end, Number(range[2]));
    } else {
      start = Math.max(0, size - Number(range[2]));
    }
    if (start > end || start >= size) {
      res.writeHead(416, { 'content-range': `bytes */${size}` });
      return res.end();
    }
    status = 206;
  }
  res.writeHead(status, {
    'content-type': type,
    'accept-ranges': 'bytes',
    'content-length': String(end - start + 1),
    'content-disposition': `inline; filename="${path.basename(filePath)}"`,
    'x-content-type-options': 'nosniff',
    'cache-control': 'private, max-age=3600',
    ...(status === 206 ? { 'content-range': `bytes ${start}-${end}/${size}` } : {}),
  });
  if (req.method === 'HEAD') {
    return res.end();
  }
  fs.createReadStream(filePath, { start, end })
    .on('error', () => res.destroy())
    .pipe(res);
}

router.post('/documents', ...save, requireLibraryCap, handlers.save);
router.post(
  '/clip',
  apiKeyMiddleware,
  configMiddleware,
  restoreTenantContextFromReq,
  librarySaveLimiter,
  handlers.save,
);

/**
 * Newsletters arrive from an email service, not from the person: the secret in the address is the
 * credential. JSON and URL-encoded bodies are read by the app already; a multipart body (what some
 * services send) is read here, after the secret has checked out, and its attachments are ignored.
 */
const inboxLookup = createLibraryService({ methods: db });
const inboxAuth = createLibraryInboxAuth({
  findOwner: (token) => inboxLookup.findInboxOwner(token),
  findUser: db.findUser,
});

const emailParts = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 1024 * 1024, files: 5, fields: 100, fieldSize: 3 * 1024 * 1024 },
}).any();

function readEmailParts(req, res, next) {
  if (!req.is('multipart/form-data')) {
    return next();
  }
  emailParts(req, res, (err) => {
    if (err) {
      return res.status(400).json({
        error: {
          message: 'Could not read the message',
          type: 'invalid_request',
          code: 'invalid_request',
        },
      });
    }
    next();
  });
}

/**
 * A public link needs no account: the secret in it is the credential, and it opens one document,
 * read-only. The request acts as the owner so config and tenant resolve as for them.
 */
const shareAuth = createLibraryShareAuth({
  findShare: (token) => inboxLookup.findShare(token),
  findUser: db.findUser,
});
const shared = [librarySharedLimiter, shareAuth, configMiddleware, restoreTenantContextFromReq];
router.get('/shared/:token', ...shared, handlers.getShared);
router.get('/shared/:token/units/:index', ...shared, handlers.getSharedUnit);
router.get('/shared/:token/resources', ...shared, handlers.getSharedResource);

router.post(
  '/inbox/:token',
  libraryInboxLimiter,
  inboxAuth,
  readEmailParts,
  configMiddleware,
  restoreTenantContextFromReq,
  librarySaveLimiter,
  handlers.receiveEmail,
);
router.get('/inbox', ...browse, handlers.getInbox);
router.post('/inbox', ...browse, requirePro('newsletter'), handlers.rotateInbox);
router.delete('/inbox', ...browse, handlers.deleteInbox);
router.post(
  '/uploads',
  requireJwtAuth,
  configMiddleware,
  librarySaveLimiter,
  requireLibraryCap,
  handleUpload,
  handlers.upload,
);
router.post('/books', ...save, requireLibraryCap, handlers.addBook);
router.post(
  '/import/goodreads',
  requireJwtAuth,
  configMiddleware,
  librarySaveLimiter,
  requireLibraryCap,
  handleTextUpload,
  handlers.importGoodreads,
);
router.post(
  '/import/kindle',
  requireJwtAuth,
  configMiddleware,
  librarySaveLimiter,
  requireLibraryCap,
  handleTextUpload,
  handlers.importKindle,
);
router.post('/feeds/preview', ...save, handlers.previewFeed);
router.get('/export', ...browse, requirePro('export'), handlers.exportHighlights);
router.get('/review', ...browse, handlers.dailyReview);
router.post('/review/:id', ...browse, handlers.reviewHighlight);
router.get('/stats', ...browse, handlers.readingStats);
router.get('/documents/:id/sessions', ...browse, handlers.getSessions);
router.post('/documents/:id/sessions', ...browse, handlers.addSession);
router.put('/documents/:id/sessions/:sid', ...browse, handlers.saveSession);
router.delete('/documents/:id/sessions/:sid', ...browse, handlers.deleteSession);
router.get('/documents/:id/share', ...browse, handlers.getShare);
router.put('/documents/:id/share', ...browse, handlers.setShare);
router.delete('/documents/:id/share', ...browse, handlers.deleteShare);
router.post('/documents/:id/chat', ...browse, handlers.chat);
router.post('/documents/:id/summary', ...save, librarySummaryLimiter, handlers.summarize);
router.post('/ask', ...browse, requirePro('askLibrary'), handlers.ask);
router.post('/briefs', ...save, libraryBriefLimiter, handlers.brief);
router.get('/briefs', ...browse, handlers.listBriefs);
router.get('/briefs/:id', ...browse, handlers.getBrief);
router.delete('/briefs/:id', ...browse, handlers.deleteBrief);
router.get('/count', ...browse, handlers.count);
router.get('/folders', ...browse, handlers.listFolders);
router.post('/folders', ...browse, handlers.createFolder);
router.patch('/folders/:id', ...browse, handlers.renameFolder);
router.delete('/folders/:id', ...browse, handlers.deleteFolder);
router.get('/views', ...browse, handlers.listViews);
router.post('/views', ...browse, handlers.createView);
router.patch('/views/:id', ...browse, handlers.renameView);
router.delete('/views/:id', ...browse, handlers.deleteView);
router.post('/feeds', ...save, handlers.followFeed);
router.get('/feeds', ...browse, handlers.listFeeds);
router.post('/feeds/:id/refresh', ...save, handlers.refreshFeed);
router.delete('/feeds/:id', ...browse, handlers.unfollowFeed);
router.get('/documents', ...browse, handlers.list);
router.get('/documents/:id', ...browse, handlers.get);
router.patch('/documents/:id', ...browse, handlers.patch);
router.delete('/documents/:id', ...browse, handlers.remove);
router.get('/documents/:id/units/:index', ...browse, handlers.getUnit);
router.put('/documents/:id/units/:index/text', ...browse, handlers.saveUnitText);
router.get('/documents/:id/resources', ...browse, handlers.getResource);
router.get('/documents/:id/source', ...browse, handlers.getSource);
router.get('/documents/:id/media', ...browse, getLibraryMedia);
router.delete('/documents/:id/source', ...browse, handlers.removeSource);
router.put('/documents/:id/progress', ...browse, handlers.setProgress);

router.post('/highlights', ...browse, handlers.createHighlight);
router.patch('/highlights/:id', ...browse, handlers.patchHighlight);
router.delete('/highlights/:id', ...browse, handlers.removeHighlight);

module.exports = router;
