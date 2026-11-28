// Express wiring for the Unified Context API. The router is created by a
// factory that receives every dependency; the route file in api/server
// only re-exports the result of that factory.
import { Router } from 'express';
import { createHubNoteReader, type HubMethodsSubset } from './reader';
import { createContextService, type ContextRequest } from './service';
import { MongoAuditStore } from './audit';
import { MongoTokenStore } from './tokens';
import { resolveContextConfig, type ContextConfig } from './types';

/* eslint-disable @typescript-eslint/no-explicit-any */

export interface ContextRouterDeps {
  /** data-schemas hub methods (the `db` object in api/server). */
  methods: HubMethodsSubset;
  /** Mongo database handle (mongoose.connection.db in api/server). */
  db: any;
  /** Resolves the `context` section of librechat.yaml. */
  getConfig: () => Promise<Partial<ContextConfig> | undefined>;
}

export function createContextApiRouter(deps: ContextRouterDeps): Router {
  const router = Router();
  router.use(async (req: any, res: any) => {
    const rawConfig = await deps.getConfig().catch(() => undefined);
    const config = resolveContextConfig(rawConfig);
    const dbHandle = typeof deps.db === 'function' ? deps.db() : deps.db;
    const service = createContextService({
      reader: createHubNoteReader(deps.methods),
      config,
      tokens: new MongoTokenStore(dbHandle),
      audit: new MongoAuditStore(dbHandle),
    });
    const contextReq: ContextRequest = {
      method: req.method,
      path: req.path,
      query: req.query as Record<string, string | string[] | undefined>,
      headers: req.headers as Record<string, string | undefined>,
    };
    const out = await service.handle(contextReq);
    for (const [k, v] of Object.entries(out.headers)) {
      res.setHeader(k, v);
    }
    res.status(out.status).json(out.body);
  });
  return router;
}
