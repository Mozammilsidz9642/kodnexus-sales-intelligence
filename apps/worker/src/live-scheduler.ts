import { setTimeout as sleep } from 'node:timers/promises';
import { WORKER_KINDS, type WorkerKind } from '@kodnexus/shared';
import { StaleLease, WorkerDatabaseError, type Rpc } from './live-discovery.js';

export class WorkerConfigurationError extends Error {}
class WorkerPaused extends Error {}
class LostRun extends Error {}
type Outcome = 'idle' | 'completed' | 'deferred' | 'failed' | 'paused' | 'reconciled';
type Failure = 'worker_failed' | 'configuration_missing' | 'delivery_needs_review';
type Task = (rpc: Rpc) => Promise<Record<string, unknown>>;
type Diagnostic = { reason?: string; operation?: string; databaseCode?: string; httpStatus?: number };
type RunResult = Diagnostic & { state: string; failure?: Failure; reviewRequired?: number; details?: Record<string, unknown> };

function databaseDiagnostic(error: WorkerDatabaseError): Diagnostic {
  return { operation: error.operation, databaseCode: error.reason,
    ...(error.httpStatus === undefined ? {} : { httpStatus: error.httpStatus }) };
}

function classify(result: Record<string, unknown>): { outcome: Outcome; failure?: Failure } {
  if (result.state === 'reconciled') return {
    outcome: 'reconciled', ...(Number(result.recovered) > 0 ? { failure: 'delivery_needs_review' } : {}),
  };
  if (Number(result.needsReview) > 0) return { outcome: 'failed', failure: 'delivery_needs_review' };
  if (result.state === 'failed' || Number(result.failed) > 0) return { outcome: 'failed', failure: 'worker_failed' };
  if (result.workspacePaused === true || result.pauseReason || result.state === 'paused') return { outcome: 'paused' };
  if (result.state === 'queued' || result.state === 'stale_lease' || Number(result.deferred) > 0) return { outcome: 'deferred' };
  if (result.state === 'idle' || result.claimed === 0) return { outcome: 'idle' };
  return { outcome: 'completed' };
}

export async function executeWorkerRun(scope: string, task: WorkerKind, mode: 'scheduled' | 'manual', rpc: Rpc, run: Task): Promise<RunResult> {
  const context = { scope_id: scope, task };
  const claim = await rpc('claim_worker_run', { ...context, execution_mode: mode });
  if (claim.state !== 'claimed') return { state: String(claim.state) };
  if (typeof claim.token !== 'string') throw new Error('Invalid worker lease');
  const lease = { ...context, token: claim.token };
  const fenced: Rpc = async (name, args) => {
    let check: Record<string, unknown>;
    try { check = await rpc('renew_worker_run', lease); }
    catch (error) {
      if (error instanceof StaleLease) throw new LostRun();
      throw error;
    }
    if (check.allowed !== true) throw new WorkerPaused();
    return rpc(name, args);
  };
  let details: Record<string, unknown> | undefined;
  let status: ReturnType<typeof classify>;
  let taskError: unknown;
  let diagnostic: Diagnostic = {};
  try {
    // This bypasses the supplied runner altogether. No scheduled send path exists.
    if (task === 'delivery' && mode === 'scheduled') {
      if (claim.action !== 'reconcile') throw new Error('Unexpected scheduled delivery action');
      details = await fenced('reconcile_scheduled_delivery', { scope_id: scope });
    } else {
      details = await run(fenced);
    }
    status = classify(details);
    if (task === 'discovery' && typeof details.reason === 'string') diagnostic = {
      reason: details.reason,
      ...(typeof details.operation === 'string' ? { operation: details.operation } : {}),
      ...(typeof details.databaseCode === 'string' ? { databaseCode: details.databaseCode } : {}),
    };
  } catch (error) {
    if (error instanceof LostRun) return { state: 'interrupted' };
    status = error instanceof WorkerPaused ? { outcome: 'paused' } : {
      outcome: 'failed', failure: error instanceof WorkerConfigurationError ? 'configuration_missing' : 'worker_failed',
    };
    if (!(error instanceof WorkerPaused)) taskError = error;
    if (error instanceof WorkerDatabaseError) diagnostic = databaseDiagnostic(error);
  }
  try {
    await rpc('finish_worker_run', { ...lease, outcome: status.outcome, failure: status.failure ?? null });
  } catch (error) {
    if (error instanceof StaleLease) return { state: 'interrupted' };
    throw error;
  }
  if (mode === 'manual' && taskError) throw taskError;
  const reviewRequired = task === 'research' ? Number(details?.reviewRequired ?? 0) : 0;
  return { state: status.outcome, ...(status.failure ? { failure: status.failure } : {}), ...diagnostic,
    ...(Number.isSafeInteger(reviewRequired) && reviewRequired > 0 ? { reviewRequired } : {}),
    ...(mode === 'manual' && details ? { details } : {}) };
}

export async function runScheduler(scope: string, rpc: Rpc, runners: Record<Exclude<WorkerKind, 'delivery'>, Task>, options: {
  once: boolean; signal: AbortSignal; report: (state: Record<string, unknown>) => void;
}) {
  const { once, signal, report } = options;
  do {
    for (const task of WORKER_KINDS) {
      if (signal.aborted) break;
      try {
        const result = await executeWorkerRun(scope, task, 'scheduled', rpc,
          task === 'delivery' ? async () => { throw new Error('Scheduled dispatch is disabled'); } : runners[task]);
        if (once || !['waiting', 'busy', 'disabled', 'unavailable'].includes(result.state)) report({ task, ...result });
      } catch (error) {
        report({ task, state: 'database_unavailable', ...(error instanceof WorkerDatabaseError ? databaseDiagnostic(error) : {}) });
      }
    }
    if (once || signal.aborted) return;
    try { await sleep(30_000, undefined, { signal }); }
    catch (error) { if (!signal.aborted) throw error; }
  } while (!signal.aborted);
}
