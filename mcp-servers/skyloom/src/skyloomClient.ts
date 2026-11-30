/**
 * Thin HTTP client over the Skyloom web server's REST API.
 *
 * Every call logs in fresh (one login per tool call, one retry on 401) and
 * keeps the `sky_session` cookie only in memory. The client never receives a
 * provider key, never stores one, and never logs request bodies, cookies, or
 * passwords — errors are message-only, mirroring Skyloom's own logging.
 *
 * Endpoints (verified against skyloom-app/server/app.ts on the VPS):
 *   POST /api/login, GET /api/info, GET /api/providers, GET /api/history,
 *   GET /api/run/current, GET /api/events (SSE), POST /api/estimate,
 *   POST /api/run (202 / 400 / 409), POST /api/cancel.
 */
import { SkyloomBridgeError } from './types';
import type { BatchRequestInput, EstimateInput } from './types';

const MAX_RETRIES = 3;
const REQUEST_TIMEOUT_MS = 30_000;

export interface EstimateResult {
  ok: true;
  perItem: number;
  total: number;
  text: string;
}

export interface EstimateFailure {
  ok: false;
  error: string;
}

export interface ItemOutcome {
  idea: string;
  ok: boolean;
  error?: string;
  provider?: string;
  costMicro?: number;
  prompt?: string;
  mediaUrl?: string;
  file?: string;
  downloadError?: string;
}

export interface BatchOutcome {
  items: ItemOutcome[];
  spentMicro: number;
  cancelled: boolean;
  outputDir?: string;
}

export type CurrentState =
  | { state: 'idle' }
  | { state: 'running'; startedAt: number }
  | { state: 'done'; startedAt?: number; outcome: BatchOutcome }
  | { state: 'error'; startedAt?: number; error: string };

export interface HistoryItem {
  idea: string;
  ok: boolean;
  provider?: string;
  costMicro?: number;
  file?: string;
  error?: string;
}

export interface HistoryEntry {
  id: string;
  createdAt: string;
  count: number;
  okCount: number;
  spentMicro: number;
  cancelled: boolean;
  items: HistoryItem[];
}

export interface ProviderInfo {
  id: string;
  label: string;
  kind: string;
  model: string;
  preset?: string;
}

export type QueueEvent =
  | { type: 'start'; job: string; provider: string; attempt: number }
  | { type: 'retry'; job: string; provider: string; attempt: number; waitMs: number; error: string }
  | { type: 'fallback'; job: string; from: string; error: string }
  | { type: 'done'; job: string; provider: string; cost: number }
  | { type: 'failed'; job: string; error: string };

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function bridgeError(message: string, code: string, status?: number): SkyloomBridgeError {
  return new SkyloomBridgeError(code, message, status);
}

/** Best-effort in-memory progress from the Skyloom SSE stream. */
export class ProgressCache {
  private startedJobs = new Set<string>();
  private doneJobs = new Set<string>();
  private failedJobs = new Set<string>();
  private spentMicro = 0;
  private everStarted = false;
  private abort: AbortController | null = null;
  private runPromise: Promise<void> | null = null;

  /** Open GET /api/events and accumulate QueueEvents until stopped. */
  start(skyloomUrl: string, cookie: string, fetchImpl: typeof fetch = fetch): void {
    if (this.abort) {
      return;
    }
    this.everStarted = true;
    const abort = new AbortController();
    this.abort = abort;
    this.runPromise = (async () => {
      let res: Response;
      try {
        res = await fetchImpl(skyloomUrl + '/api/events', {
          headers: { Cookie: 'sky_session=' + cookie, 'x-requested-with': 'skyloom' },
          signal: abort.signal,
        });
      } catch {
        return;
      }
      if (!res.ok || !res.body) {
        return;
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) {
            break;
          }
          buffer += decoder.decode(value, { stream: true });
          let idx = buffer.indexOf('\n\n');
          while (idx !== -1) {
            const chunk = buffer.slice(0, idx);
            buffer = buffer.slice(idx + 2);
            for (const line of chunk.split('\n')) {
              if (line.startsWith('data: ')) {
                this.applyEvent(line.slice(6));
              }
            }
            idx = buffer.indexOf('\n\n');
          }
        }
      } catch {
        // Stream ended (abort, restart, network cut). The cache keeps what it saw.
      } finally {
        try {
          reader.releaseLock();
        } catch {
          // Already released.
        }
      }
    })();
  }

  stop(): void {
    if (this.abort) {
      this.abort.abort();
      this.abort = null;
    }
  }

  reset(): void {
    this.stop();
    this.startedJobs.clear();
    this.doneJobs.clear();
    this.failedJobs.clear();
    this.spentMicro = 0;
    this.everStarted = false;
  }

  private applyEvent(raw: string): void {
    let event: QueueEvent;
    try {
      event = JSON.parse(raw) as QueueEvent;
    } catch {
      return;
    }
    if (!event || typeof event.type !== 'string' || typeof event.job !== 'string') {
      return;
    }
    if (event.type === 'start') {
      this.startedJobs.add(event.job);
    } else if (event.type === 'done') {
      this.doneJobs.add(event.job);
      if (typeof event.cost === 'number') {
        this.spentMicro += event.cost;
      }
    } else if (event.type === 'failed') {
      this.failedJobs.add(event.job);
    }
  }

  snapshot(): {
    started: number;
    done: number;
    ok: number;
    failed: number;
    spentMicro: number;
  } | null {
    if (!this.everStarted) {
      return null;
    }
    return {
      started: this.startedJobs.size,
      done: this.doneJobs.size + this.failedJobs.size,
      ok: this.doneJobs.size,
      failed: this.failedJobs.size,
      spentMicro: this.spentMicro,
    };
  }
}

export interface SkyloomClientOptions {
  skyloomUrl: string;
  user: string;
  password: string;
  fetchImpl?: typeof fetch;
}

export class SkyloomClient {
  private readonly skyloomUrl: string;
  private readonly user: string;
  private readonly password: string;
  private readonly fetchImpl: typeof fetch;
  private cookie: string | null = null;

  constructor(options: SkyloomClientOptions) {
    this.skyloomUrl = options.skyloomUrl;
    this.user = options.user;
    this.password = options.password;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  private headers(): Record<string, string> {
    return {
      Cookie: 'sky_session=' + (this.cookie ?? ''),
      'x-requested-with': 'skyloom',
    };
  }

  private async fetchWithRetries(url: string, options: RequestInit): Promise<Response> {
    let attempt = 0;
    for (;;) {
      let res: Response;
      try {
        res = await this.fetchImpl(url, {
          ...options,
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
      } catch (err) {
        throw bridgeError(
          `Could not reach the Skyloom server: ${(err as Error).message}`,
          'SKYLOOM_UNREACHABLE',
        );
      }
      if (res.status === 429 && attempt < MAX_RETRIES) {
        const retryAfter = Math.min(Number(res.headers.get('Retry-After') || '60'), 60);
        await sleep(Math.max(1, retryAfter) * 1000);
        attempt += 1;
        continue;
      }
      if (res.status >= 500 && attempt < MAX_RETRIES) {
        await sleep(2000 * (attempt + 1));
        attempt += 1;
        continue;
      }
      if (res.status === 429) {
        throw bridgeError(
          'Skyloom login is rate-limited, try again later.',
          'SKYLOOM_RATE_LIMITED',
          429,
        );
      }
      return res;
    }
  }

  /** Log in; returns the session cookie value. One retry is the caller's job. */
  async login(): Promise<string> {
    let res: Response;
    try {
      res = await this.fetchWithRetries(this.skyloomUrl + '/api/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-requested-with': 'skyloom' },
        body: JSON.stringify({ user: this.user, password: this.password }),
      });
    } catch (err) {
      if (err instanceof SkyloomBridgeError) {
        throw err;
      }
      throw bridgeError('Could not reach the Skyloom server.', 'SKYLOOM_UNREACHABLE');
    }
    if (res.status === 401) {
      throw bridgeError('Skyloom login failed.', 'SKYLOOM_AUTH_FAILED', 401);
    }
    if (!res.ok) {
      throw bridgeError(`Skyloom login failed: ${res.status}.`, 'SKYLOOM_API_ERROR', res.status);
    }
    const setCookies =
      typeof res.headers.getSetCookie === 'function'
        ? res.headers.getSetCookie()
        : [res.headers.get('set-cookie')].filter(Boolean);
    const session = (setCookies || []).find((c) => String(c).startsWith('sky_session='));
    if (!session) {
      throw bridgeError('Skyloom login returned no session.', 'SKYLOOM_API_ERROR', res.status);
    }
    this.cookie = String(session).split(';')[0].split('=')[1];
    return this.cookie;
  }

  /** Ensure a session exists (log in when there is none). */
  async ensureLogin(): Promise<string> {
    if (!this.cookie) {
      await this.login();
    }
    return this.cookie as string;
  }

  /**
   * Run an authenticated call, re-logging in once on a 401 and retrying once.
   * POST /api/run is never retried (a retry could double-queue); callers that
   * need that guarantee pass `retryOnAuth: false`.
   */
  private async authed<T>(
    call: () => Promise<Response>,
    parse: (res: Response) => Promise<T>,
    retryOnAuth = true,
  ): Promise<T> {
    await this.ensureLogin();
    let res = await call();
    if (res.status === 401 && retryOnAuth) {
      this.cookie = null;
      await this.login();
      res = await call();
    }
    if (res.status === 401) {
      throw bridgeError('Skyloom session expired.', 'SKYLOOM_AUTH_FAILED', 401);
    }
    if (!res.ok) {
      throw bridgeError(`Skyloom request failed: ${res.status}.`, 'SKYLOOM_API_ERROR', res.status);
    }
    return parse(res);
  }

  private async readJson(res: Response): Promise<unknown> {
    return res.json().catch(() => null);
  }

  async info(): Promise<{ mode: string; secureKeys: boolean }> {
    const data = await this.authed(
      () => this.fetchWithRetries(this.skyloomUrl + '/api/info', { headers: this.headers() }),
      (res) => this.readJson(res),
    );
    if (!data || typeof data !== 'object') {
      throw bridgeError('Skyloom info returned an unexpected response.', 'SKYLOOM_API_ERROR');
    }
    return data as { mode: string; secureKeys: boolean };
  }

  async providers(): Promise<ProviderInfo[]> {
    const data = await this.authed(
      () => this.fetchWithRetries(this.skyloomUrl + '/api/providers', { headers: this.headers() }),
      (res) => this.readJson(res),
    );
    if (!Array.isArray(data)) {
      throw bridgeError('Skyloom providers returned an unexpected response.', 'SKYLOOM_API_ERROR');
    }
    return (data as Record<string, unknown>[]).map((p) => ({
      id: String(p.id ?? ''),
      label: String(p.label ?? ''),
      kind: String(p.kind ?? ''),
      model: String(p.model ?? ''),
      ...(typeof p.preset === 'string' && p.preset ? { preset: p.preset } : {}),
    }));
  }

  async estimate(input: EstimateInput): Promise<EstimateResult | EstimateFailure> {
    const body = {
      mode: input.mode,
      ideas: input.ideas,
      durationSec: input.durationSec,
      aspect: input.aspect,
      resolution: input.resolution,
      expandWithText: input.expandWithText,
      budgetUsd: 0,
      strategy: input.strategy,
    };
    const data = await this.authed(
      () =>
        this.fetchWithRetries(this.skyloomUrl + '/api/estimate', {
          method: 'POST',
          headers: { ...this.headers(), 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }),
      (res) => this.readJson(res),
    );
    if (!data || typeof data !== 'object') {
      throw bridgeError('Skyloom estimate returned an unexpected response.', 'SKYLOOM_API_ERROR');
    }
    const result = data as {
      ok?: unknown;
      perItem?: unknown;
      total?: unknown;
      text?: unknown;
      error?: unknown;
    };
    if (result.ok === true) {
      return {
        ok: true,
        perItem: Number(result.perItem ?? 0),
        total: Number(result.total ?? 0),
        text: String(result.text ?? ''),
      };
    }
    return { ok: false, error: String(result.error ?? 'Estimate failed.') };
  }

  /** Queue a batch. Returns 202 (queued), 409 (busy), or throws on 400. */
  async queueBatch(
    input: BatchRequestInput,
  ): Promise<
    { queued: true; startedAt: number } | { queued: false; busy: true; startedAt?: number }
  > {
    const body = {
      mode: input.mode,
      ideas: input.ideas,
      durationSec: input.durationSec,
      aspect: input.aspect,
      resolution: input.resolution,
      expandWithText: input.expandWithText,
      budgetUsd: input.budgetUsd,
      strategy: input.strategy,
    };
    await this.ensureLogin();
    let res: Response;
    try {
      res = await this.fetchImpl(this.skyloomUrl + '/api/run', {
        method: 'POST',
        headers: { ...this.headers(), 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (err) {
      throw bridgeError(
        `Could not reach the Skyloom server: ${(err as Error).message}`,
        'SKYLOOM_UNREACHABLE',
      );
    }
    if (res.status === 401) {
      // One re-login, then a single retry: the first attempt may have failed
      // on a stale cookie before the server saw the batch.
      this.cookie = null;
      await this.login();
      try {
        res = await this.fetchImpl(this.skyloomUrl + '/api/run', {
          method: 'POST',
          headers: { ...this.headers(), 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
      } catch (err) {
        throw bridgeError(
          `Could not reach the Skyloom server: ${(err as Error).message}`,
          'SKYLOOM_UNREACHABLE',
        );
      }
    }
    if (res.status === 202) {
      // Use the SERVER's startedAt for the provisional id: the bridge keys
      // progress lookups on it, and the VM and VPS clocks may differ.
      let startedAt = Date.now();
      try {
        const current = await this.current();
        if (current.state === 'running' && Number.isFinite(current.startedAt)) {
          startedAt = current.startedAt;
        }
      } catch {
        // The 202 already queued the batch; a local timestamp is the fallback.
      }
      return { queued: true, startedAt };
    }
    if (res.status === 409) {
      let startedAt: number | undefined;
      try {
        const current = await this.current();
        if (current.state === 'running') {
          startedAt = current.startedAt;
        }
      } catch {
        // The 409 already says a batch is running; the start time is a nicety.
      }
      return { queued: false, busy: true, startedAt };
    }
    if (res.status === 400) {
      const data = (await this.readJson(res)) as { error?: unknown } | null;
      throw bridgeError(
        String((data && data.error) || 'Skyloom rejected the batch.'),
        'SKYLOOM_VALIDATION',
        400,
      );
    }
    if (res.status === 401) {
      throw bridgeError('Skyloom session expired.', 'SKYLOOM_AUTH_FAILED', 401);
    }
    throw bridgeError(`Skyloom run failed: ${res.status}.`, 'SKYLOOM_API_ERROR', res.status);
  }

  async current(): Promise<CurrentState> {
    const data = await this.authed(
      () =>
        this.fetchWithRetries(this.skyloomUrl + '/api/run/current', { headers: this.headers() }),
      (res) => this.readJson(res),
    );
    if (!data || typeof data !== 'object') {
      throw bridgeError('Skyloom status returned an unexpected response.', 'SKYLOOM_API_ERROR');
    }
    const state = (data as { state?: unknown }).state;
    if (state === 'idle') {
      return { state: 'idle' };
    }
    if (state === 'running') {
      return {
        state: 'running',
        startedAt: Number((data as { startedAt?: unknown }).startedAt ?? Date.now()),
      };
    }
    if (state === 'done') {
      const outcome = (data as { outcome?: unknown }).outcome as BatchOutcome | undefined;
      if (!outcome || !Array.isArray(outcome.items)) {
        throw bridgeError('Skyloom status returned an unexpected response.', 'SKYLOOM_API_ERROR');
      }
      return {
        state: 'done',
        startedAt:
          typeof (data as { startedAt?: unknown }).startedAt === 'number'
            ? Number((data as { startedAt?: number }).startedAt)
            : undefined,
        outcome,
      };
    }
    if (state === 'error') {
      return {
        state: 'error',
        startedAt:
          typeof (data as { startedAt?: unknown }).startedAt === 'number'
            ? Number((data as { startedAt?: number }).startedAt)
            : undefined,
        error: String((data as { error?: unknown }).error ?? 'The batch failed.'),
      };
    }
    throw bridgeError('Skyloom status returned an unexpected response.', 'SKYLOOM_API_ERROR');
  }

  async history(): Promise<HistoryEntry[]> {
    const data = await this.authed(
      () => this.fetchWithRetries(this.skyloomUrl + '/api/history', { headers: this.headers() }),
      (res) => this.readJson(res),
    );
    if (!Array.isArray(data)) {
      throw bridgeError('Skyloom history returned an unexpected response.', 'SKYLOOM_API_ERROR');
    }
    return data as HistoryEntry[];
  }

  async cancel(): Promise<void> {
    await this.authed(
      () =>
        this.fetchWithRetries(this.skyloomUrl + '/api/cancel', {
          method: 'POST',
          headers: this.headers(),
        }),
      async () => undefined,
    );
  }
}
