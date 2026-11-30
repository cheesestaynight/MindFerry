import { SkyloomClient } from '../src/skyloomClient';

function mockResponse(status: number, body: unknown, headers: Record<string, string> = {}) {
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: {
      get: (name: string) => headers[name.toLowerCase()] ?? null,
      getSetCookie: () => (headers['set-cookie'] ? [headers['set-cookie']] : []),
    },
    json: async () => body,
  } as unknown as Response;
}

const loginHeaders = { 'set-cookie': 'sky_session=test-cookie; HttpOnly; Path=/; Max-Age=604800' };

function makeFetch(routes: Record<string, unknown[]>) {
  const calls: { url: string; method: string; body?: string }[] = [];
  const fetchImpl = (async (url: string, options: RequestInit = {}) => {
    const path = new URL(url).pathname;
    calls.push({ url, method: options.method ?? 'GET', body: options.body as string | undefined });
    const queue = routes[path];
    if (!queue || queue.length === 0) {
      return mockResponse(404, { error: 'not found' });
    }
    return queue.shift() as Response;
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}

const baseInput = {
  ideas: ['a cat cafe at sunset', 'a lighthouse at dawn'],
  durationSec: 5,
  aspect: '9:16' as const,
  resolution: '720p' as const,
  mode: 'video' as const,
  expandWithText: false,
  strategy: 'cheapest' as const,
};

describe('SkyloomClient', () => {
  test('login returns the session cookie and estimate returns micro-USD totals', async () => {
    const { fetchImpl } = makeFetch({
      '/api/login': [mockResponse(200, { ok: true }, loginHeaders)],
      '/api/estimate': [
        mockResponse(200, {
          ok: true,
          perItem: 420000,
          total: 840000,
          text: '2 video × $0.42 ≈ $0.84',
        }),
      ],
    });
    const client = new SkyloomClient({
      skyloomUrl: 'https://skyloom.test',
      user: 'admin',
      password: 'pw',
      fetchImpl,
    });
    const estimate = await client.estimate(baseInput);
    expect(estimate).toEqual({
      ok: true,
      perItem: 420000,
      total: 840000,
      text: '2 video × $0.42 ≈ $0.84',
    });
  });

  test('estimate surfaces the server error message', async () => {
    const { fetchImpl } = makeFetch({
      '/api/login': [mockResponse(200, { ok: true }, loginHeaders)],
      '/api/estimate': [mockResponse(200, { ok: false, error: 'No provider for this request.' })],
    });
    const client = new SkyloomClient({
      skyloomUrl: 'https://skyloom.test',
      user: 'admin',
      password: 'pw',
      fetchImpl,
    });
    await expect(client.estimate(baseInput)).resolves.toEqual({
      ok: false,
      error: 'No provider for this request.',
    });
  });

  test('queueBatch returns 202 + server startedAt, and never retries the POST', async () => {
    const startedAt = 1796000000000;
    const { fetchImpl, calls } = makeFetch({
      '/api/login': [mockResponse(200, { ok: true }, loginHeaders)],
      '/api/run': [mockResponse(202, { ok: true })],
      '/api/run/current': [mockResponse(200, { state: 'running', startedAt })],
    });
    const client = new SkyloomClient({
      skyloomUrl: 'https://skyloom.test',
      user: 'admin',
      password: 'pw',
      fetchImpl,
    });
    const result = await client.queueBatch({ ...baseInput, budgetUsd: 5 });
    expect(result).toEqual({ queued: true, startedAt });
    expect(calls.filter((c) => c.url.endsWith('/api/run')).length).toBe(1);
  });

  test('queueBatch maps a 409 to busy with the running batch start time', async () => {
    const startedAt = 1796000000000;
    const { fetchImpl } = makeFetch({
      '/api/login': [mockResponse(200, { ok: true }, loginHeaders)],
      '/api/run': [mockResponse(409, { error: 'Đang có một lô chạy.' })],
      '/api/run/current': [mockResponse(200, { state: 'running', startedAt })],
    });
    const client = new SkyloomClient({
      skyloomUrl: 'https://skyloom.test',
      user: 'admin',
      password: 'pw',
      fetchImpl,
    });
    const result = await client.queueBatch({ ...baseInput, budgetUsd: 5 });
    expect(result).toEqual({ queued: false, busy: true, startedAt });
  });

  test('queueBatch throws the server validation message on 400', async () => {
    const { fetchImpl } = makeFetch({
      '/api/login': [mockResponse(200, { ok: true }, loginHeaders)],
      '/api/run': [mockResponse(400, { error: 'Tối đa 500 ý tưởng mỗi lô.' })],
    });
    const client = new SkyloomClient({
      skyloomUrl: 'https://skyloom.test',
      user: 'admin',
      password: 'pw',
      fetchImpl,
    });
    await expect(client.queueBatch({ ...baseInput, budgetUsd: 5 })).rejects.toMatchObject({
      code: 'SKYLOOM_VALIDATION',
    });
  });

  test('a 401 mid-call re-logs in once and retries (except the run POST path is single-retry)', async () => {
    const { fetchImpl, calls } = makeFetch({
      '/api/login': [
        mockResponse(200, { ok: true }, loginHeaders),
        mockResponse(200, { ok: true }, loginHeaders),
      ],
      '/api/history': [mockResponse(401, { error: 'Chưa đăng nhập.' }), mockResponse(200, [])],
    });
    const client = new SkyloomClient({
      skyloomUrl: 'https://skyloom.test',
      user: 'admin',
      password: 'pw',
      fetchImpl,
    });
    const history = await client.history();
    expect(history).toEqual([]);
    expect(calls.filter((c) => c.url.endsWith('/api/login')).length).toBe(2);
  });

  test('providers() strips everything but id/label/kind/model/preset', async () => {
    const { fetchImpl } = makeFetch({
      '/api/login': [mockResponse(200, { ok: true }, loginHeaders)],
      '/api/providers': [
        mockResponse(200, [
          {
            id: 'kling',
            label: 'Kling v3',
            kind: 'fal-video',
            model: 'fal-ai/kling-video/v2.1',
            apiKey: 'secret-should-never-appear',
            usdPerSecond: 0.084,
          },
        ]),
      ],
    });
    const client = new SkyloomClient({
      skyloomUrl: 'https://skyloom.test',
      user: 'admin',
      password: 'pw',
      fetchImpl,
    });
    const providers = await client.providers();
    expect(providers).toEqual([
      { id: 'kling', label: 'Kling v3', kind: 'fal-video', model: 'fal-ai/kling-video/v2.1' },
    ]);
    expect(JSON.stringify(providers)).not.toContain('secret-should-never-appear');
  });
});
