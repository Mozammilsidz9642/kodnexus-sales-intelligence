import { createHash } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { companiesHouseSicCodes, DiscoveryError, fetchCompaniesHousePage, fetchCompaniesHouseProfile } from './companies-house.js';
import { normalizeDomain } from './dedup.js';
import { fetchWebFirstPage, webFirstTarget } from './web-first-discovery.js';

export type Rpc = (name: string, args: Record<string, unknown>) => Promise<Record<string, unknown>>;

export class WorkerDatabaseError extends Error {
  constructor(readonly operation: string, readonly reason: string, readonly httpStatus?: number) {
    super(`Supabase RPC ${operation} failed (${reason})`);
  }
}

const rpcRetryDelays = [400, 1_200];

function isTransientRpcError(error: unknown): boolean {
  if (!(error instanceof WorkerDatabaseError)) return false;
  if (error.reason === 'request_failed') return error.httpStatus === undefined;
  return (error.httpStatus === 502 || error.httpStatus === 503 || error.httpStatus === 504) &&
    (error.reason === 'http_error' || /^PGRST00[0-3]$|^08[0-9A-Z]{3}$|^57P03$/.test(error.reason));
}

export function createDiscoveryRpc(projectUrl: string, serviceKey: string, fetcher = fetch): Rpc {
  const origin = new URL(projectUrl);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname);
  if (origin.username || origin.password || (origin.protocol !== 'https:' && !(local && origin.protocol === 'http:'))) {
    throw new Error('Invalid Supabase project URL');
  }
  if (!serviceKey.startsWith('sb_secret_') && !serviceKey.startsWith('eyJ')) {
    throw new Error('A Supabase server key is required');
  }
  const request: Rpc = async (name, args) => {
    let response: Response;
    try {
      response = await fetcher(new URL(`/rest/v1/rpc/${name}`, origin), { method: 'POST',
        headers: { apikey: serviceKey, 'Content-Type': 'application/json',
          ...(serviceKey.startsWith('eyJ') ? { Authorization: `Bearer ${serviceKey}` } : {}) },
        body: JSON.stringify(args), signal: AbortSignal.timeout(25_000), redirect: 'error' });
    } catch {
      throw new WorkerDatabaseError(name, 'request_failed');
    }
    let data: unknown;
    try {
      data = await response.json();
    } catch (error) {
      if (response.ok && !(error instanceof SyntaxError)) throw new WorkerDatabaseError(name, 'request_failed');
    }
    if (!response.ok) {
      const code = data && typeof data === 'object' && 'code' in data && typeof data.code === 'string'
        && /^(?:[0-9A-Z]{5}|PGRST[0-9]{3})$/.test(data.code) ? data.code : undefined;
      if (code === '40001') throw new StaleLease();
      throw new WorkerDatabaseError(name, code ?? 'http_error', response.status);
    }
    // PostgREST returns a JSON scalar for the boolean lease-completion RPC.
    if (name === 'finish_worker_run' && data === true) return { finished: true };
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      throw new WorkerDatabaseError(name, 'invalid_response');
    }
    return data as Record<string, unknown>;
  };

  return async (name, args) => {
    // A timeout can hide a committed write. Only replay lease renewal and heartbeat.
    if (name === 'renew_worker_run' || name === 'record_scheduler_heartbeat') {
      for (const delay of rpcRetryDelays) {
        try {
          return await request(name, args);
        } catch (error) {
          if (!isTransientRpcError(error)) throw error;
          await sleep(delay);
        }
      }
    }
    return request(name, args);
  };
}

export class StaleLease extends Error {}

class DiscoveryReleased extends Error {
  constructor(readonly result: Record<string, unknown>) { super('Discovery lease released'); }
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid discovery database response');
  return value as Record<string, unknown>;
}

function count(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new Error('Invalid discovery counter');
  return value;
}

export async function runLiveDiscovery(workspaceId: string, apiKey: string, dependencies: {
  rpc: Rpc; fetchPage?: typeof fetchCompaniesHousePage; wait?: (ms: number) => Promise<unknown>;
  tavilyKey?: string; fetchWebPage?: typeof fetchWebFirstPage; fetchProfile?: typeof fetchCompaniesHouseProfile;
}) {
  const { rpc, fetchPage = fetchCompaniesHousePage, wait = sleep, tavilyKey,
    fetchWebPage = fetchWebFirstPage, fetchProfile = fetchCompaniesHouseProfile } = dependencies;
  const claim = await rpc('claim_discovery_work', { scope_id: workspaceId });
  if (claim.state === 'failed') return { ...claim, reason: 'retry_budget_exhausted' };
  if (claim.state !== 'running') return claim;
  if (typeof claim.jobId !== 'string' || typeof claim.leaseToken !== 'string') throw new Error('Invalid discovery lease');
  const lease = { scope_id: workspaceId, target_job_id: claim.jobId, token: claim.leaseToken, expected_revision: count(claim.revision) };
  const credentialHash = createHash('sha256').update(apiKey).digest('hex');
  let checkpoint = record(claim.checkpoint);
  async function reserveRegistry(operation: 'reserve_discovery_request' | 'reserve_web_first_registry_request') {
    let reservation = await rpc(operation, { ...lease, credential_hash: credentialHash });
    for (let retry = 0; reservation.state === 'wait' && retry < 5; retry++) {
      const delay = count(reservation.waitMs);
      if (delay > 2_000) throw new Error('Invalid discovery pacing delay');
      await wait(delay);
      reservation = await rpc(operation, { ...lease, credential_hash: credentialHash });
    }
    if (reservation.state === 'wait') throw new DiscoveryError('provider_unavailable', 15);
    return reservation;
  }
  try {
    const snapshot = record(claim.snapshot);
    if (snapshot.discoveryStrategy === 'web_first') {
      if (!tavilyKey) throw new DiscoveryError('provider_rejected');
      const target = webFirstTarget(snapshot);
      const reservation = await rpc('reserve_web_first_search', lease);
      if (reservation.state !== 'reserved') return reservation;
      lease.expected_revision = count(reservation.revision);
      const page = await fetchWebPage(target, {
        apiKey: tavilyKey,
        registry: async (number, codes) => {
          const permission = await reserveRegistry('reserve_web_first_registry_request');
          if (permission.state !== 'reserved') throw new DiscoveryReleased(permission);
          return fetchProfile(apiKey, number, codes);
        },
        onSearchBackoff: async (seconds) => {
          throw new DiscoveryReleased(await rpc('reserve_web_first_search', { ...lease, retry_seconds: seconds }));
        },
      });
      return await rpc('persist_discovery_page', { ...lease, ...page });
    }
    const sicCodes = companiesHouseSicCodes(snapshot);
    for (let page = 0; page < 3; page++) {
      const reservation = await reserveRegistry('reserve_discovery_request');
      if (reservation.state !== 'reserved') return reservation;
      lease.expected_revision = count(reservation.revision);
      const result = await fetchPage(apiKey, count(checkpoint.offset ?? 0), sicCodes);
      const candidates = result.candidates.map((candidate) => ({ ...candidate, normalizedDomain: normalizeDomain(candidate.websiteUrl) }));
      const saved = await rpc('persist_discovery_page', { ...lease, candidates, scanned: result.scanned, exhausted: result.exhausted });
      if (saved.state !== 'running') return saved;
      lease.expected_revision = count(saved.revision);
      checkpoint = record(saved.checkpoint);
    }
    throw new Error('Unexpected page limit response');
  } catch (error) {
    if (error instanceof DiscoveryReleased) return error.result;
    if (error instanceof StaleLease) return { state: 'stale_lease' };
    const failure = error instanceof DiscoveryError ? error : new DiscoveryError('worker_error', 15);
    try {
      const result = await rpc('fail_discovery_attempt', { ...lease, credential_hash: credentialHash, reason_code: failure.reason,
        retry_seconds: failure.retrySeconds, rate_limited: failure.reason === 'provider_rate_limited' });
      return { ...result, reason: failure.reason,
        ...(error instanceof WorkerDatabaseError ? { operation: error.operation, databaseCode: error.reason } : {}) };
    } catch (recordError) {
      if (recordError instanceof StaleLease) return { state: 'stale_lease' };
      throw recordError;
    }
  }
}
