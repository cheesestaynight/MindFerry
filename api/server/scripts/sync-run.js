'use strict';
// Shared SyncRun + audit bookkeeping for the host-cron sync scripts
// (raindrop-sync.js, skyloom-sync.js).
//
// Best-effort by design: bookkeeping must never fail the sync itself. The
// claim is the one exception — it throws on a database error (fatal, the
// script exits 1) and returns null when another run holds the lock (a clean
// skip, exit 0). Completion + audit writes log and continue on failure.
//
// `methods` is the data-schemas method set (`createMethods(mongoose)`);
// `log` is a console-like `{ log, error }` so tests can capture lines.
const SYNC_PARTIAL_FAILURE = 'sync-partial-failure';

/** Claims a cron run, or returns null (with a skip line) when one is running. */
async function tryClaimCronRun(methods, source, log) {
  const { claimed, run } = await methods.claimSyncRun(source, 'cron');
  if (!claimed) {
    log.log(
      `[${source}-sync] skip: sync already running (run ${run.id} started ${run.startedAt.toISOString()})`,
    );
    return null;
  }
  log.log(`[${source}-sync] run ${run.id} claimed`);
  return run;
}

/** Writes a sync audit entry; logs and continues when the write fails. */
async function writeSyncAuditBestEffort(methods, source, action, outcome, metadata, log) {
  try {
    await methods.recordAuditEntry({
      action,
      outcome,
      actor: { type: 'schedule', name: `${source}-sync cron` },
      target: { type: 'sync_source', id: source, name: source },
      metadata,
    });
  } catch (err) {
    log.error(`[${source}-sync] audit ${action} failed (run ${metadata.runId}): ${err.message}`);
  }
}

/**
 * Finishes a claimed cron run and writes its completion audit entry. Never
 * throws. `docsSynced` is new + updated Library docs across the synced
 * users; any user failure marks the whole run `failed` with the fixed code
 * `sync-partial-failure`.
 */
async function finishCronSyncRun(methods, source, run, { docsSynced, failedUsers }, log) {
  const failed = failedUsers > 0;
  try {
    await methods.completeSyncRun(run.id, {
      status: failed ? 'failed' : 'success',
      docsSynced,
      error: failed ? SYNC_PARTIAL_FAILURE : null,
    });
  } catch (err) {
    log.error(`[${source}-sync] SyncRun completion failed (run ${run.id}): ${err.message}`);
  }
  await writeSyncAuditBestEffort(
    methods,
    source,
    failed ? 'sync.failed' : 'sync.completed',
    failed ? 'failure' : 'success',
    { source, trigger: 'cron', docsSynced, runId: run.id },
    log,
  );
  return { status: failed ? 'failed' : 'success' };
}

module.exports = {
  tryClaimCronRun,
  writeSyncAuditBestEffort,
  finishCronSyncRun,
};
