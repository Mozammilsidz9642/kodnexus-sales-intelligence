import { expect, it, vi } from 'vitest';
import { DiscoveryError, fetchCompaniesHousePage } from '../src/companies-house.js';
import { createDiscoveryRpc, runLiveDiscovery } from '../src/live-discovery.js';
import type { fetchWebFirstPage } from '../src/web-first-discovery.js';

const claim = { state: 'running', jobId: 'job', leaseToken: 'lease', revision: 7, checkpoint: { offset: 25 },
  snapshot: { countries: ['United Kingdom'], industries: ['Software'],
    usableSources: [{ providerKey: 'companies_house', countries: ['United Kingdom'] }] } };
type Rpc = ReturnType<typeof createDiscoveryRpc>;

it('fetches the checkpoint offset only after reservation and persists its fenced page', async () => {
  const rpc = vi.fn<Rpc>()
    .mockResolvedValueOnce(claim)
    .mockResolvedValueOnce({ state: 'wait', waitMs: 900 })
    .mockResolvedValueOnce({ state: 'reserved', revision: 8 })
    .mockResolvedValueOnce({ state: 'completed' });
  const wait = vi.fn().mockResolvedValue(undefined);
  const fetchPage = vi.fn<typeof fetchCompaniesHousePage>().mockResolvedValue({ exhausted: true, scanned: 1,
    candidates: [{ externalId: '00000123', companyName: 'Fixture', websiteUrl: null, email: null,
      region: null, city: null, industry: 'SIC 62012', sicCodes: ['62012'] }] });
  await expect(runLiveDiscovery('workspace', 'key', { rpc, wait, fetchPage })).resolves.toEqual({ state: 'completed' });
  expect(wait).toHaveBeenCalledWith(900);
  expect(fetchPage).toHaveBeenCalledWith('key', 25, ['62012']);
  expect(fetchPage.mock.invocationCallOrder[0]).toBeGreaterThan(rpc.mock.invocationCallOrder[2]!);
  expect(rpc).toHaveBeenLastCalledWith('persist_discovery_page', expect.objectContaining({
    scope_id: 'workspace', target_job_id: 'job', token: 'lease', expected_revision: 8, scanned: 1, exhausted: true,
    candidates: [expect.objectContaining({ externalId: '00000123', normalizedDomain: null })],
  }));
});

it('makes zero provider requests when the queue is empty or the reservation pauses a job', async () => {
  const rpc = vi.fn<Rpc>().mockResolvedValueOnce({ state: 'idle' }).mockResolvedValueOnce(claim).mockResolvedValueOnce({ state: 'paused' });
  const fetchPage = vi.fn<typeof fetchCompaniesHousePage>();
  for (const state of ['idle', 'paused']) {
    await expect(runLiveDiscovery('workspace', 'key', { rpc, fetchPage })).resolves.toEqual({ state });
  }
  expect(fetchPage).not.toHaveBeenCalled();
});

it('reserves each Web-First provider before the corresponding call and saves with the search revision', async () => {
  const rpc = vi.fn<Rpc>().mockResolvedValueOnce({ ...claim, snapshot: { ...claim.snapshot, discoveryStrategy: 'web_first' } })
    .mockResolvedValueOnce({ state: 'reserved', revision: 8 })
    .mockResolvedValueOnce({ state: 'reserved' })
    .mockResolvedValueOnce({ state: 'completed' });
  const fetchPage = vi.fn<typeof fetchCompaniesHousePage>();
  const fetchProfile = vi.fn().mockResolvedValue(null);
  const fetchWebPage = vi.fn<typeof fetchWebFirstPage>().mockImplementation(async (_target, options) => {
    await options.registry('00000123', ['62012']);
    return { candidates: [], scanned: 1, exhausted: true };
  });
  await expect(runLiveDiscovery('workspace', 'registry-fixture', {
    rpc, tavilyKey: 'tavily-fixture', fetchWebPage, fetchProfile, fetchPage,
  })).resolves.toEqual({ state: 'completed' });
  expect(rpc.mock.calls.map(([name]) => name)).toEqual([
    'claim_discovery_work', 'reserve_web_first_search', 'reserve_web_first_registry_request', 'persist_discovery_page',
  ]);
  expect(fetchWebPage.mock.invocationCallOrder[0]).toBeGreaterThan(rpc.mock.invocationCallOrder[1]!);
  expect(fetchProfile.mock.invocationCallOrder[0]).toBeGreaterThan(rpc.mock.invocationCallOrder[2]!);
  expect(rpc.mock.lastCall?.[1]).toMatchObject({ expected_revision: 8, scanned: 1, exhausted: true });
  expect(fetchPage).not.toHaveBeenCalled();
});

it('records a rate-limit retry using a credential fingerprint and the current revision', async () => {
  const rpc = vi.fn<Rpc>().mockResolvedValueOnce(claim).mockResolvedValueOnce({ state: 'reserved', revision: 8 })
    .mockResolvedValueOnce({ state: 'queued' });
  const fetchPage = vi.fn<typeof fetchCompaniesHousePage>().mockRejectedValue(new DiscoveryError('provider_rate_limited', 120));
  await expect(runLiveDiscovery('workspace', 'fixture-secret', { rpc, fetchPage }))
    .resolves.toEqual({ state: 'queued', reason: 'provider_rate_limited' });
  expect(rpc).toHaveBeenLastCalledWith('fail_discovery_attempt', expect.objectContaining({
    expected_revision: 8, credential_hash: expect.stringMatching(/^[a-f0-9]{64}$/),
    reason_code: 'provider_rate_limited', retry_seconds: 120, rate_limited: true,
  }));
  expect(JSON.stringify(rpc.mock.calls)).not.toContain('fixture-secret');
});

it('uses server-side RPC auth and stops after a stale lease', async () => {
  const request = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(claim))
    .mockResolvedValueOnce(Response.json({ code: '40001' }, { status: 409 }));
  const rpc = createDiscoveryRpc('https://project.example.test', 'sb_secret_fixture', request);
  await expect(runLiveDiscovery('workspace', 'key', { rpc })).resolves.toEqual({ state: 'stale_lease' });
  const [url, init] = request.mock.calls[0]!;
  expect(String(url)).toBe('https://project.example.test/rest/v1/rpc/claim_discovery_work');
  expect(init).toMatchObject({ headers: { apikey: 'sb_secret_fixture' }, body: '{"scope_id":"workspace"}' });
  expect(new Headers(init?.headers).has('Authorization')).toBe(false);
  expect(request).toHaveBeenCalledTimes(2);
});
