/**
 * The seven Skyloom tools. Each handler returns a plain JSON-able object in
 * the discriminated shape `{ ok: true; ... } | { ok: false; error }`; the MCP
 * layer only stringifies it. No handler ever returns a key, password, or
 * cookie, and no handler logs a request body.
 *
 * Naming note (design correction): LibreChat namespaces MCP tools with the
 * delimiter `_mcp_` (Constants.mcp_delimiter), NOT `___` as the design doc
 * guessed. The server registers the raw names below; the model sees
 * `queue_batch_mcp_skyloom`, etc.
 *
 * Batch identity note (design correction): the Skyloom web API exposes NO run
 * id while a batch is running (`GET /api/run/current` carries only
 * `startedAt`; the real run id appears in the done outcome's `outputDir`).
 * The bridge therefore issues a provisional id, `running-<startedAtMs>`, at
 * queue time; `check_batch_status` resolves it to the real id once done.
 */
import { normalizeSkyloomUrl } from './connection';
import { ProgressCache, SkyloomClient } from './skyloomClient';
import type { SkyloomClientOptions } from './skyloomClient';
import { SpendLedger } from './budget';
import { SkyloomBridgeError, errorResult, formatMicro, usdToMicro } from './types';
import type { KnownBatch, SkyloomConnectionDoc } from './types';
import { validateEstimateInput, validateQueueInput } from './validate';

export interface BridgeDeps {
  ledger: SpendLedger;
  progress: ProgressCache;
  knownBatches: Map<string, KnownBatch>;
  loadConnection: () => Promise<SkyloomConnectionDoc>;
  decryptPassword: (connection: SkyloomConnectionDoc) => Promise<string>;
  makeClient: (options: SkyloomClientOptions) => SkyloomClient;
  /** Test-only override of the Skyloom URL from the connection document. */
  skyloomUrlOverride?: string;
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

function provisionalId(startedAt: number): string {
  return `running-${startedAt}`;
}

function sanitizeError(err: unknown): { ok: false; error: { code: string; message: string } } {
  if (err instanceof SkyloomBridgeError) {
    return errorResult(err.code, err.message);
  }
  console.error('[skyloom-mcp] unexpected error: ' + (err as Error).message);
  return errorResult('SKYLOOM_INTERNAL', 'The Skyloom bridge failed unexpectedly. Try again.');
}

export interface ToolHandlers {
  estimateCost: (input: unknown) => Promise<Record<string, unknown>>;
  queueBatch: (input: unknown) => Promise<Record<string, unknown>>;
  checkBatchStatus: (input: unknown) => Promise<Record<string, unknown>>;
  getBatchDetail: (input: unknown) => Promise<Record<string, unknown>>;
  listHistory: (input: unknown) => Promise<Record<string, unknown>>;
  listProviders: (input: unknown) => Promise<Record<string, unknown>>;
  cancelBatch: (input: unknown) => Promise<Record<string, unknown>>;
}

export function createToolHandlers(deps: BridgeDeps): ToolHandlers {
  const sleep = deps.sleep ?? defaultSleep;

  async function getClient(): Promise<{ connection: SkyloomConnectionDoc; client: SkyloomClient }> {
    const connection = await deps.loadConnection();
    const password = await deps.decryptPassword(connection);
    const skyloomUrl = normalizeSkyloomUrl(deps.skyloomUrlOverride ?? connection.skyloomUrl);
    const client = deps.makeClient({
      skyloomUrl,
      user: connection.skyloomUser || 'admin',
      password,
    });
    return { connection, client };
  }

  async function estimateCost(input: unknown): Promise<Record<string, unknown>> {
    try {
      const validated = validateEstimateInput(input);
      if (!validated.ok) {
        return validated;
      }
      const { client } = await getClient();
      const result = await client.estimate(validated.estimate);
      if (!result.ok) {
        return errorResult('SKYLOOM_ESTIMATE_FAILED', result.error);
      }
      return {
        ok: true,
        perItemMicro: result.perItem,
        totalMicro: result.total,
        text: result.text,
      };
    } catch (err) {
      return sanitizeError(err);
    }
  }

  async function queueBatch(input: unknown): Promise<Record<string, unknown>> {
    try {
      const validated = validateQueueInput(input);
      if (!validated.ok) {
        return validated;
      }
      const { batch, confirmEstimateUsd } = validated;
      const { connection, client } = await getClient();
      const userId = connection.userId;

      // Fresh re-estimate inside the call: kill stale-price submits.
      const fresh = await client.estimate(batch);
      if (!fresh.ok) {
        return errorResult('SKYLOOM_ESTIMATE_FAILED', fresh.error);
      }
      const confirmMicro = usdToMicro(confirmEstimateUsd);
      if (fresh.total === 0) {
        if (confirmMicro !== 0) {
          return errorResult(
            'SKYLOOM_ESTIMATE_MISMATCH',
            `The fresh estimate is $0 but the confirmation was ${formatMicro(confirmMicro)}. Re-estimate first.`,
          );
        }
      } else if (Math.abs(confirmMicro - fresh.total) / fresh.total > 0.1) {
        return errorResult(
          'SKYLOOM_ESTIMATE_MISMATCH',
          `The price moved since the estimate was shown (fresh total ${formatMicro(fresh.total)}, ` +
            `confirmed ${formatMicro(confirmMicro)}). Re-estimate first.`,
        );
      }

      const caps = await deps.ledger.checkCaps(userId, fresh.total);
      if (!caps.ok) {
        return caps;
      }
      const budgetMicro = usdToMicro(batch.budgetUsd);
      if (budgetMicro > caps.remainingDailyMicro) {
        return errorResult(
          'SKYLOOM_CAP_EXCEEDED',
          `The batch cap of ${formatMicro(budgetMicro)} is more than the ` +
            `${formatMicro(caps.remainingDailyMicro)} left today.`,
        );
      }

      const queued = await client.queueBatch(batch);
      if (!queued.queued) {
        const startedAt = queued.startedAt;
        return {
          ok: true,
          state: 'busy',
          currentBatch: {
            batchId: startedAt ? provisionalId(startedAt) : null,
            startedAt: startedAt ? new Date(startedAt).toISOString() : null,
          },
        };
      }
      const startedAt = queued.startedAt;
      const id = provisionalId(startedAt);
      deps.knownBatches.set(id, {
        provisionalId: id,
        startedAt,
        totalIdeas: batch.ideas.length,
        estimateMicro: fresh.total,
        budgetUsd: batch.budgetUsd,
      });
      // Best-effort progress stream; a failed stream never fails the queue.
      void (async () => {
        try {
          const cookie = await client.ensureLogin();
          deps.progress.reset();
          deps.progress.start(
            normalizeSkyloomUrl(deps.skyloomUrlOverride ?? connection.skyloomUrl),
            cookie,
          );
        } catch {
          // No SSE cache; status falls back to /api/run/current.
        }
      })();
      return {
        ok: true,
        batchId: id,
        state: 'running',
        startedAt: new Date(startedAt).toISOString(),
        estimate: { perItemMicro: fresh.perItem, totalMicro: fresh.total, text: fresh.text },
        budgetUsd: batch.budgetUsd,
      };
    } catch (err) {
      return sanitizeError(err);
    }
  }

  async function checkBatchStatus(input: unknown): Promise<Record<string, unknown>> {
    try {
      const batchId =
        input &&
        typeof input === 'object' &&
        typeof (input as { batchId?: unknown }).batchId === 'string'
          ? ((input as { batchId: string }).batchId as string)
          : undefined;
      const { connection, client } = await getClient();
      const userId = connection.userId;

      // A real (finished) run id goes straight to history.
      if (batchId && !batchId.startsWith('running-')) {
        const entries = await client.history();
        const entry = entries.find((e) => e.id === batchId);
        if (!entry) {
          return errorResult(
            'SKYLOOM_BATCH_NOT_FOUND',
            `No finished batch ${batchId} exists in Skyloom history.`,
          );
        }
        await deps.ledger.recordSpend(userId, entry.id, entry.spentMicro);
        return {
          ok: true,
          batchId: entry.id,
          state: entry.cancelled ? 'cancelled' : 'done',
          createdAt: entry.createdAt,
          progress: {
            started: entry.count,
            done: entry.count,
            ok: entry.okCount,
            failed: entry.count - entry.okCount,
            spentMicro: entry.spentMicro,
            total: entry.count,
          },
          spentMicro: entry.spentMicro,
          cancelled: entry.cancelled,
        };
      }

      const current = await client.current();
      if (current.state === 'idle') {
        return { ok: true, batchId: null, state: 'idle' };
      }
      if (current.state === 'error') {
        deps.progress.stop();
        return { ok: true, batchId: null, state: 'error', error: current.error };
      }
      if (current.state === 'running') {
        const startedAt = current.startedAt;
        const id = provisionalId(startedAt);
        const known = deps.knownBatches.get(id);
        const snapshot = deps.progress.snapshot();
        return {
          ok: true,
          batchId: id,
          state: 'running',
          startedAt: new Date(startedAt).toISOString(),
          progress: snapshot ? { ...snapshot, total: known ? known.totalIdeas : null } : null,
          ...(snapshot
            ? {}
            : {
                progressNote:
                  'Live progress is not available for this batch in this session; the batch is still running.',
              }),
        };
      }
      // Done: the outcome carries the real run id and the full item list.
      const outcome = current.outcome;
      const batchIdOut = outcome.outputDir ?? `done-${current.startedAt ?? Date.now()}`;
      const okCount = outcome.items.filter((item) => item.ok).length;
      await deps.ledger.recordSpend(userId, batchIdOut, outcome.spentMicro);
      deps.progress.stop();
      if (current.startedAt) {
        deps.knownBatches.delete(provisionalId(current.startedAt));
      }
      return {
        ok: true,
        batchId: batchIdOut,
        state: outcome.cancelled ? 'cancelled' : 'done',
        startedAt: current.startedAt ? new Date(current.startedAt).toISOString() : null,
        progress: {
          started: outcome.items.length,
          done: outcome.items.length,
          ok: okCount,
          failed: outcome.items.length - okCount,
          spentMicro: outcome.spentMicro,
          total: outcome.items.length,
        },
        spentMicro: outcome.spentMicro,
        cancelled: outcome.cancelled,
      };
    } catch (err) {
      return sanitizeError(err);
    }
  }

  async function getBatchDetail(input: unknown): Promise<Record<string, unknown>> {
    try {
      const batchId =
        input && typeof input === 'object' ? (input as { batchId?: unknown }).batchId : undefined;
      const offsetRaw =
        input && typeof input === 'object' ? (input as { offset?: unknown }).offset : undefined;
      const limitRaw =
        input && typeof input === 'object' ? (input as { limit?: unknown }).limit : undefined;
      if (typeof batchId !== 'string' || !batchId) {
        return errorResult('SKYLOOM_VALIDATION', 'batchId is required.');
      }
      if (batchId.startsWith('running-')) {
        return errorResult(
          'SKYLOOM_BATCH_RUNNING',
          'This batch is still running; use check_batch_status for live progress.',
        );
      }
      const offset =
        typeof offsetRaw === 'number' && Number.isFinite(offsetRaw) && offsetRaw > 0
          ? Math.floor(offsetRaw)
          : 0;
      const limit =
        typeof limitRaw === 'number' && Number.isFinite(limitRaw)
          ? Math.min(100, Math.max(1, Math.floor(limitRaw)))
          : 20;
      const { connection, client } = await getClient();
      const skyloomUrl = normalizeSkyloomUrl(deps.skyloomUrlOverride ?? connection.skyloomUrl);
      const entries = await client.history();
      const entry = entries.find((e) => e.id === batchId);
      if (!entry) {
        return errorResult(
          'SKYLOOM_BATCH_NOT_FOUND',
          `No finished batch ${batchId} exists in Skyloom history.`,
        );
      }
      await deps.ledger.recordSpend(connection.userId, entry.id, entry.spentMicro);
      const items = entry.items.slice(offset, offset + limit).map((item) => ({
        idea: item.idea,
        ok: item.ok,
        ...(item.provider ? { provider: item.provider } : {}),
        ...(typeof item.costMicro === 'number' ? { costMicro: item.costMicro } : {}),
        ...(item.file
          ? { file: item.file, mediaUrl: `${skyloomUrl}/media/${entry.id}/${item.file}` }
          : {}),
        ...(item.error ? { error: item.error } : {}),
      }));
      return {
        ok: true,
        batchId: entry.id,
        createdAt: entry.createdAt,
        count: entry.count,
        okCount: entry.okCount,
        spentMicro: entry.spentMicro,
        cancelled: entry.cancelled,
        offset,
        limit,
        total: entry.items.length,
        items,
      };
    } catch (err) {
      return sanitizeError(err);
    }
  }

  async function listHistory(input: unknown): Promise<Record<string, unknown>> {
    try {
      const limitRaw =
        input && typeof input === 'object' ? (input as { limit?: unknown }).limit : undefined;
      const limit =
        typeof limitRaw === 'number' && Number.isFinite(limitRaw)
          ? Math.min(100, Math.max(1, Math.floor(limitRaw)))
          : 10;
      const { client } = await getClient();
      const entries = await client.history();
      return {
        ok: true,
        runs: entries.slice(0, limit).map((entry) => ({
          id: entry.id,
          createdAt: entry.createdAt,
          count: entry.count,
          okCount: entry.okCount,
          spentMicro: entry.spentMicro,
          cancelled: entry.cancelled,
        })),
      };
    } catch (err) {
      return sanitizeError(err);
    }
  }

  async function listProviders(): Promise<Record<string, unknown>> {
    try {
      const { client } = await getClient();
      const providers = await client.providers();
      return { ok: true, providers };
    } catch (err) {
      return sanitizeError(err);
    }
  }

  async function cancelBatch(input: unknown): Promise<Record<string, unknown>> {
    try {
      const batchId =
        input &&
        typeof input === 'object' &&
        typeof (input as { batchId?: unknown }).batchId === 'string'
          ? ((input as { batchId: string }).batchId as string)
          : undefined;
      const { connection, client } = await getClient();
      const current = await client.current();
      if (current.state === 'idle') {
        return { ok: true, cancelled: false, message: 'No batch is running.' };
      }
      if (current.state === 'error') {
        return { ok: true, cancelled: false, state: 'error', error: current.error };
      }
      if (current.state === 'done') {
        const outcome = current.outcome;
        const okCount = outcome.items.filter((item) => item.ok).length;
        const batchIdOut = outcome.outputDir ?? `done-${current.startedAt ?? Date.now()}`;
        await deps.ledger.recordSpend(connection.userId, batchIdOut, outcome.spentMicro);
        return {
          ok: true,
          cancelled: outcome.cancelled,
          batchId: batchIdOut,
          finishedItems: okCount,
          spentMicro: outcome.spentMicro,
        };
      }
      // Running: only the running batch can be cancelled.
      if (batchId && batchId !== provisionalId(current.startedAt)) {
        return errorResult(
          'SKYLOOM_BATCH_NOT_FOUND',
          'Only the running batch can be cancelled; that batch id is not the running one.',
        );
      }
      await client.cancel();
      // The cancel is accepted immediately; the batch winds down in the
      // background. Poll briefly for the final outcome.
      let settled = await client.current();
      for (let i = 0; settled.state === 'running' && i < 15; i += 1) {
        await sleep(1000);
        settled = await client.current();
      }
      deps.progress.stop();
      if (settled.state === 'running') {
        return {
          ok: true,
          cancelled: true,
          state: 'running',
          note: 'Cancel requested; the batch is still winding down.',
        };
      }
      if (settled.state === 'error') {
        return { ok: true, cancelled: true, state: 'error', error: settled.error };
      }
      if (settled.state === 'idle') {
        return { ok: true, cancelled: true, finishedItems: 0, spentMicro: 0 };
      }
      const outcome = settled.outcome;
      const okCount = outcome.items.filter((item) => item.ok).length;
      const batchIdOut = outcome.outputDir ?? `done-${settled.startedAt ?? Date.now()}`;
      await deps.ledger.recordSpend(connection.userId, batchIdOut, outcome.spentMicro);
      return {
        ok: true,
        cancelled: true,
        batchId: batchIdOut,
        finishedItems: okCount,
        spentMicro: outcome.spentMicro,
      };
    } catch (err) {
      return sanitizeError(err);
    }
  }

  return {
    estimateCost,
    queueBatch,
    checkBatchStatus,
    getBatchDetail,
    listHistory,
    listProviders,
    cancelBatch,
  };
}
