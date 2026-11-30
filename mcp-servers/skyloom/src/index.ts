#!/usr/bin/env node
/**
 * Skyloom MCP bridge — stdio server spawned by LibreChat inside the MindFerry
 * backend container.
 *
 * Environment (all set before spawn; the stdio transport's default
 * environment only inherits HOME/PATH/etc., so the `env` block in
 * librechat.yaml must carry these via `{{VAR}}` substitution):
 *   MONGO_URI (required), CREDS_KEY + CREDS_IV (required, decryptV2 reads
 *   them at import time), SKYLOOM_DAILY_CAP_USD (default 10),
 *   SKYLOOM_MONTHLY_CAP_USD (default 50), SKYLOOM_URL (test-only override),
 *   SKYLOOM_USER_ID (optional: pin one connection when several exist).
 *
 * Logging goes to stderr only — stdout is the MCP transport. Nothing
 * secret (passwords, cookies, keys, request bodies) is ever logged.
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { ProgressCache, SkyloomClient } from './skyloomClient';
import { SpendLedger, parseCapsFromEnv } from './budget';
import {
  connectMongo,
  decryptConnectionPassword,
  disconnectMongo,
  loadSkyloomConnection,
} from './connection';
import { createToolHandlers } from './tools';
import type { KnownBatch } from './types';

const logError = (message: string): void => {
  console.error(`[skyloom-mcp] ${message}`);
};

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing required environment variable ${name}.`);
  }
  return value;
}

async function main(): Promise<void> {
  const mongoUri = requiredEnv('MONGO_URI');
  // CREDS_KEY/CREDS_IV are read by @librechat/data-schemas at import time;
  // fail fast with a clear message instead of a cryptic decrypt failure.
  requiredEnv('CREDS_KEY');
  requiredEnv('CREDS_IV');
  const caps = parseCapsFromEnv(process.env);
  const skyloomUrlOverride = process.env.SKYLOOM_URL || undefined;
  const userIdHint = process.env.SKYLOOM_USER_ID || undefined;

  await connectMongo(mongoUri);

  const ledger = new SpendLedger(caps);
  const progress = new ProgressCache();
  const knownBatches = new Map<string, KnownBatch>();
  const handlers = createToolHandlers({
    ledger,
    progress,
    knownBatches,
    loadConnection: () => loadSkyloomConnection(userIdHint),
    decryptPassword: decryptConnectionPassword,
    makeClient: (options) => new SkyloomClient(options),
    skyloomUrlOverride,
  });

  const server = new McpServer({ name: 'skyloom', version: '1.0.0' });

  const batchShape = {
    ideas: z.array(z.string()).min(1).max(100),
    durationSec: z.number().int().min(1).max(120),
    aspect: z.enum(['9:16', '16:9', '1:1']).default('9:16'),
    resolution: z.enum(['720p', '1080p']).default('720p'),
    mode: z.enum(['video', 'image']).default('video'),
    expandWithText: z.boolean().default(false),
    strategy: z.enum(['priority', 'cheapest']).default('cheapest'),
  };

  server.tool(
    'estimate_cost',
    'Estimate the cost of a Skyloom video/image batch before queueing it. No money moves.',
    batchShape,
    async (input) => ({
      content: [
        { type: 'text', text: JSON.stringify(await handlers.estimateCost(input), null, 2) },
      ],
    }),
  );

  server.tool(
    'queue_batch',
    'Queue a Skyloom video/image batch. Requires budgetUsd (the hard cap) and confirmEstimateUsd (the total the estimate just showed). Returns the provisional batch id, or busy when another batch is running.',
    {
      ...batchShape,
      budgetUsd: z.number().positive().max(100000),
      confirmEstimateUsd: z.number().min(0),
    },
    async (input) => ({
      content: [{ type: 'text', text: JSON.stringify(await handlers.queueBatch(input), null, 2) }],
    }),
  );

  server.tool(
    'check_batch_status',
    'Check a batch: the running batch (omit batchId, or pass its provisional running-<startedAt> id) or a finished batch by its run id.',
    { batchId: z.string().optional() },
    async (input) => ({
      content: [
        { type: 'text', text: JSON.stringify(await handlers.checkBatchStatus(input), null, 2) },
      ],
    }),
  );

  server.tool(
    'get_batch_detail',
    'Full per-item detail of a finished batch: idea, provider, cost, file, error. batchId is the run id from list_history or check_batch_status.',
    {
      batchId: z.string(),
      offset: z.number().int().min(0).default(0),
      limit: z.number().int().min(1).max(100).default(20),
    },
    async (input) => ({
      content: [
        { type: 'text', text: JSON.stringify(await handlers.getBatchDetail(input), null, 2) },
      ],
    }),
  );

  server.tool(
    'list_history',
    'Past Skyloom batches, newest first: run id, counts, spend, cancelled.',
    { limit: z.number().int().min(1).max(100).default(10) },
    async (input) => ({
      content: [{ type: 'text', text: JSON.stringify(await handlers.listHistory(input), null, 2) }],
    }),
  );

  server.tool(
    'list_providers',
    'Skyloom providers (id, label, kind, model). No keys are ever returned.',
    {},
    async () => ({
      content: [{ type: 'text', text: JSON.stringify(await handlers.listProviders({}), null, 2) }],
    }),
  );

  server.tool(
    'cancel_batch',
    'Cancel the running batch. Finished clips are kept and their spend is reported.',
    { batchId: z.string().optional() },
    async (input) => ({
      content: [{ type: 'text', text: JSON.stringify(await handlers.cancelBatch(input), null, 2) }],
    }),
  );

  const transport = new StdioServerTransport();
  let shuttingDown = false;
  const shutdown = async (): Promise<void> => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    progress.stop();
    try {
      await server.close();
    } catch {
      // Already closed.
    }
    await disconnectMongo();
  };
  process.on('SIGINT', () => void shutdown().then(() => process.exit(0)));
  process.on('SIGTERM', () => void shutdown().then(() => process.exit(0)));

  await server.connect(transport);
}

main().catch((err: Error) => {
  logError('failed to start: ' + err.message);
  process.exit(1);
});
