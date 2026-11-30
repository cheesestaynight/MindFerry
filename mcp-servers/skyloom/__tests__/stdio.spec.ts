import http from 'node:http';
import path from 'node:path';
import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { encryptV2 } from '@librechat/data-schemas';
import { getSkyloomConnectionModel } from '../src/connection';

let mongod: MongoMemoryServer;
let stub: http.Server;
let stubUrl: string;
const startedAt = 1796000000000;

const historyEntry = {
  id: '2026-11-30T03-00-00-000Z',
  createdAt: '2026-11-30T03:00:00.000Z',
  count: 2,
  okCount: 2,
  spentMicro: 840000,
  cancelled: false,
  items: [
    {
      idea: 'a cat cafe at sunset',
      ok: true,
      provider: 'demo-video',
      costMicro: 420000,
      file: 'videos/001.mp4',
    },
    {
      idea: 'a lighthouse at dawn',
      ok: true,
      provider: 'demo-video',
      costMicro: 420000,
      file: 'videos/002.mp4',
    },
  ],
};

function sendJson(res: http.ServerResponse, status: number, body: unknown, cookie = false) {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (cookie) {
    headers['set-cookie'] = 'sky_session=stub-cookie; HttpOnly; Path=/; Max-Age=604800';
  }
  res.writeHead(status, headers);
  res.end(JSON.stringify(body));
}

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  const uri = mongod.getUri();
  await mongoose.connect(uri);

  // Seed the shared SkyloomConnection document (same shape Phase 2a writes).
  const passwordEnc = await encryptV2('stub-password');
  const model = getSkyloomConnectionModel();
  await (model as unknown as { create: (doc: unknown) => Promise<unknown> }).create({
    userId: new mongoose.Types.ObjectId(),
    skyloomUrl: 'http://placeholder.invalid',
    skyloomUser: 'admin',
    passwordEnc,
  });

  stub = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://stub');
    if (req.method === 'POST' && url.pathname === '/api/login') {
      return sendJson(res, 200, { ok: true }, true);
    }
    if (req.method === 'POST' && url.pathname === '/api/estimate') {
      return sendJson(res, 200, {
        ok: true,
        perItem: 420000,
        total: 840000,
        text: '2 video × $0.42 ≈ $0.84',
      });
    }
    if (req.method === 'POST' && url.pathname === '/api/run') {
      return sendJson(res, 202, { ok: true });
    }
    if (req.method === 'GET' && url.pathname === '/api/run/current') {
      return sendJson(res, 200, { state: 'running', startedAt });
    }
    if (req.method === 'GET' && url.pathname === '/api/history') {
      return sendJson(res, 200, [historyEntry]);
    }
    if (req.method === 'GET' && url.pathname === '/api/providers') {
      return sendJson(res, 200, [
        {
          id: 'demo-video',
          label: 'Demo video',
          kind: 'fal-video',
          model: 'demo',
          usdPerSecond: 0.084,
        },
      ]);
    }
    if (req.method === 'GET' && url.pathname === '/api/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
      res.end();
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/cancel') {
      return sendJson(res, 200, { ok: true });
    }
    return sendJson(res, 404, { error: 'not found' });
  });
  await new Promise<void>((resolve) => {
    stub.listen(0, '127.0.0.1', () => {
      const address = stub.address() as { port: number };
      stubUrl = `http://127.0.0.1:${address.port}`;
      resolve();
    });
  });
}, 120000);

afterAll(async () => {
  await mongoose.disconnect();
  await mongod.stop();
  stub.close();
});

async function connectClient() {
  const transport = new StdioClientTransport({
    command: 'node',
    args: [path.join(__dirname, '..', 'dist', 'index.js')],
    env: {
      ...process.env,
      MONGO_URI: mongod.getUri(),
      SKYLOOM_URL: stubUrl,
      SKYLOOM_DAILY_CAP_USD: '10',
      SKYLOOM_MONTHLY_CAP_USD: '50',
    } as Record<string, string>,
    stderr: 'pipe',
  });
  const client = new Client({ name: 'skyloom-smoke-test', version: '1.0.0' }, { capabilities: {} });
  await client.connect(transport);
  return { client, transport };
}

describe('stdio smoke test (real MCP SDK against the built dist)', () => {
  test('lists 7 tools and runs estimate + providers + history', async () => {
    const { client } = await connectClient();
    try {
      const tools = await client.listTools();
      const names = tools.tools.map((t) => t.name).sort();
      expect(names).toEqual([
        'cancel_batch',
        'check_batch_status',
        'estimate_cost',
        'get_batch_detail',
        'list_history',
        'list_providers',
        'queue_batch',
      ]);

      const call = async (name: string, args: Record<string, unknown>) => {
        const result = await client.callTool({ name, arguments: args });
        const text = (result.content as { text: string }[])[0].text;
        return JSON.parse(text) as Record<string, unknown>;
      };

      const estimate = await call('estimate_cost', {
        ideas: ['a cat cafe at sunset', 'a lighthouse at dawn'],
        durationSec: 5,
      });
      expect(estimate).toEqual({
        ok: true,
        perItemMicro: 420000,
        totalMicro: 840000,
        text: '2 video × $0.42 ≈ $0.84',
      });

      const providers = await call('list_providers', {});
      expect((providers.providers as { id: string }[])[0].id).toBe('demo-video');
      expect(JSON.stringify(providers)).not.toContain('stub-password');
      expect(JSON.stringify(providers)).not.toContain('stub-cookie');

      const history = await call('list_history', { limit: 5 });
      expect(((history.runs as unknown[]) ?? []).length).toBe(1);
    } finally {
      await client.close();
    }
  }, 120000);

  test('queue_batch returns the server provisional id and status shows running', async () => {
    const { client } = await connectClient();
    try {
      const call = async (name: string, args: Record<string, unknown>) => {
        const result = await client.callTool({ name, arguments: args });
        const text = (result.content as { text: string }[])[0].text;
        return JSON.parse(text) as Record<string, unknown>;
      };
      const queued = await call('queue_batch', {
        ideas: ['a cat cafe at sunset', 'a lighthouse at dawn'],
        durationSec: 5,
        budgetUsd: 5,
        confirmEstimateUsd: 0.84,
      });
      expect(queued.ok).toBe(true);
      expect(queued.state).toBe('running');
      expect(queued.batchId).toBe(`running-${startedAt}`);

      const status = await call('check_batch_status', {});
      expect(status.state).toBe('running');
      expect(status.batchId).toBe(`running-${startedAt}`);
    } finally {
      await client.close();
    }
  }, 120000);
});
