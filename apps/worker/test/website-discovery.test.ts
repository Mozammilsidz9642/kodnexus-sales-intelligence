import { expect, it, vi } from 'vitest';
import type { Rpc } from '../src/live-discovery.js';
import { discoverOfficialWebsite } from '../src/website-discovery.js';
import type { EvidenceReport, ResearchSubject } from '../src/web-researcher.js';

const subject = { companyName: 'Fixture Analytics Limited', registry: [{ external_id: '00000123' }] };
const lease = { scope_id: 'workspace', target_job_id: 'job', token: 'lease' };
const verified = (verifiedWebsite: string): EvidenceReport => ({ coverage: 'website_and_registry', sources: [], verifiedWebsite });
const unverified: EvidenceReport = { coverage: 'registry_only', sources: [] };

it('reserves a basic search, excludes directory results and keeps only a verified site', async () => {
  const rpc = vi.fn<Rpc>().mockResolvedValueOnce({ state: 'miss' }).mockResolvedValueOnce({ state: 'reserved' })
    .mockResolvedValueOnce({ state: 'saved' });
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ results: [
    { url: 'https://uk.linkedin.com/company/fixture' }, { url: 'https://find-and-update.company-information.service.gov.uk/company/00000123' },
    { url: 'https://wrong.com/a', title: 'Official site', content: 'Company number 00000123' },
    { url: 'http://unsecured.com' }, { url: 'https://actual.com/contact' },
  ] }));
  const collect = vi.fn(async ({ websiteUrl }: ResearchSubject) =>
    websiteUrl === 'https://actual.com' ? verified(websiteUrl) : unverified);
  await expect(discoverOfficialWebsite(subject, lease, { rpc, apiKey: 'fixture', fetcher, collect }))
    .resolves.toEqual(verified('https://actual.com'));
  expect(collect.mock.calls.map(([input]) => input.websiteUrl)).toEqual(['https://wrong.com', 'https://actual.com']);
  expect(fetcher).toHaveBeenCalledWith('https://api.tavily.com/search', expect.objectContaining({
    method: 'POST', redirect: 'error', headers: expect.objectContaining({ Authorization: 'Bearer fixture' }),
    body: expect.stringContaining('"search_depth":"basic"'),
  }));
  expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body))).toMatchObject({ max_results: 5, auto_parameters: false });
  expect(fetcher.mock.invocationCallOrder[0]).toBeGreaterThan(rpc.mock.invocationCallOrder[1]!);
  expect(rpc).toHaveBeenLastCalledWith('research_website_lookup', {
    ...lease, operation: 'save', website: 'https://actual.com', searched: true,
  });
  expect(JSON.stringify(rpc.mock.calls)).not.toContain('Bearer');
});

it('honors a Tavily 429 and verifies bounded UK fallback domains', async () => {
  const rpc = vi.fn<Rpc>().mockResolvedValueOnce({ state: 'miss' }).mockResolvedValueOnce({ state: 'reserved' })
    .mockResolvedValueOnce({ state: 'deferred' }).mockResolvedValueOnce({ state: 'saved' });
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 429, headers: { 'Retry-After': '40' } }));
  const collect = vi.fn().mockResolvedValue(unverified);
  await expect(discoverOfficialWebsite(subject, lease, { rpc, apiKey: 'fixture', fetcher, collect })).resolves.toBeUndefined();
  expect(rpc.mock.calls[2]?.[1]).toEqual({ ...lease, operation: 'backoff', retry_seconds: 40 });
  expect(collect.mock.calls.map(([input]) => input.websiteUrl)).toEqual(
    ['co.uk', 'com', 'uk', 'io'].map((suffix) => `https://fixtureanalytics.${suffix}`),
  );
  expect(rpc.mock.calls[3]?.[1]).toEqual({ ...lease, operation: 'save', website: null, searched: false });
});

it.each(['hit', 'negative'] as const)('respects a %s cache result without spending search credits', async (state) => {
  const rpc = vi.fn<Rpc>().mockResolvedValue({ state, website: state === 'hit' ? 'https://actual.com' : null });
  const fetcher = vi.fn<typeof fetch>();
  const collect = vi.fn().mockResolvedValue(verified('https://actual.com'));
  await expect(discoverOfficialWebsite(subject, lease, { rpc, apiKey: 'fixture', fetcher, collect }))
    .resolves.toEqual(state === 'hit' ? verified('https://actual.com') : undefined);
  expect(rpc).toHaveBeenCalledExactlyOnceWith('research_website_lookup', { ...lease, operation: 'read' });
  expect(fetcher).not.toHaveBeenCalled();
  expect(collect).toHaveBeenCalledTimes(state === 'hit' ? 1 : 0);
});

it.each(['no key', 'budget deferred', 'no verified search result'])('falls back after %s', async (mode) => {
  const rpc = vi.fn<Rpc>().mockResolvedValueOnce({ state: 'miss' })
    .mockResolvedValueOnce({ state: mode === 'no verified search result' ? 'reserved' : 'deferred' })
    .mockResolvedValue({ state: 'saved' });
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ results: [{ url: 'https://unrelated.com' }] }));
  const collect = vi.fn(async ({ websiteUrl }: ResearchSubject) =>
    websiteUrl === 'https://fixtureanalytics.co.uk' ? verified(websiteUrl) : unverified);
  await expect(discoverOfficialWebsite(subject, lease, {
    rpc, apiKey: mode === 'no key' ? undefined : 'fixture', fetcher, collect,
  })).resolves.toEqual(verified('https://fixtureanalytics.co.uk'));
  expect(fetcher).toHaveBeenCalledTimes(mode === 'no verified search result' ? 1 : 0);
  expect(rpc.mock.calls.at(-1)?.[1]).toMatchObject({ operation: 'save', website: 'https://fixtureanalytics.co.uk' });
});
