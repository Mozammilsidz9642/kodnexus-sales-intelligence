import { expect, it, vi } from 'vitest';
import { fetchCompaniesHouseProfile } from '../src/companies-house.js';
import { collectResearchEvidence } from '../src/web-researcher.js';
import { fetchWebFirstPage, webFirstTarget } from '../src/web-first-discovery.js';

const snapshot = { countries: ['United Kingdom'], industries: ['Software'], webFirstLocality: 'Cardiff',
  usableSources: [{ providerKey: 'companies_house', countries: ['United Kingdom'] }] };
const target = webFirstTarget(snapshot);
const active = { company_number: '00000123', company_name: 'Fixture Software Ltd', company_status: 'active',
  jurisdiction: 'england-wales', type: 'ltd', sic_codes: ['62012'],
  registered_office_address: { country: 'Wales', locality: 'Cardiff', postal_code: 'CF10 1AA' } };
const options = {
  apiKey: 'tavily-fixture',
  collect: (subject: Parameters<typeof collectResearchEvidence>[0], dependencies: Parameters<typeof collectResearchEvidence>[1]) =>
    collectResearchEvidence(subject, { ...dependencies, resolve: async () => [{ address: '93.184.216.34', family: 4 }],
      read: async (url) => url.pathname === '/legal'
        ? '<p>Fixture Software Limited</p><footer>Registered in England and Wales No. 00000123</footer>' : null }),
  onSearchBackoff: async (_seconds: number): Promise<never> => { throw new Error('Unexpected Tavily backoff'); },
};

it('builds one bounded UK query from a supported, scoped ICP', () => {
  expect(target).toEqual({ sicCodes: ['62012'], locality: 'Cardiff', query: '"Software" "Cardiff" company OR agency UK' });
  expect(() => webFirstTarget({ ...snapshot, countries: ['United Kingdom', 'India'] })).toThrow('unsupported_icp');
  expect(() => webFirstTarget({ ...snapshot, industries: [] })).toThrow('unsupported_icp');
});

it('filters directory/social/job/marketplace URLs and verifies an exact Companies House profile', async () => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(active));
  const registry = vi.fn((number, codes) => fetchCompaniesHouseProfile('registry-fixture', number, codes, fetcher));
  const search = vi.fn(async () => ({ urls: [
    'https://linkedin.com/company/fixture', 'https://clutch.co/profile/example', 'https://www.indeed.com/fixture',
    'https://upwork.com/fixture', 'https://software-fixture.com/legal',
  ] }));
  const collect = vi.fn(options.collect);
  const result = await fetchWebFirstPage(target, { ...options, search, registry, collect });
  expect(result).toMatchObject({ scanned: 1, exhausted: true, candidates: [{
    externalId: '00000123', websiteUrl: 'https://software-fixture.com', normalizedDomain: 'software-fixture.com',
    websiteSourceUrl: 'https://software-fixture.com/legal', email: null,
  }] });
  expect(search).toHaveBeenCalledExactlyOnceWith('tavily-fixture', target.query, fetch);
  expect(registry).toHaveBeenCalledExactlyOnceWith('00000123', ['62012']);
  expect(String(fetcher.mock.calls[0]?.[0])).toBe('https://api.company-information.service.gov.uk/company/00000123');
  expect(collect).toHaveBeenCalledTimes(2);
});

it('revisits Web-First registration proof when the lead enters ordinary research', async () => {
  await expect(options.collect({
    websiteUrl: 'https://software-fixture.com', companyName: active.company_name,
    registry: [{ external_id: active.company_number, metadata_json: { webFirstProofUrl: 'https://software-fixture.com/legal' } }],
  }, {})).resolves.toMatchObject({ verifiedWebsite: 'https://software-fixture.com' });
});

it.each([
  ['dissolved', { ...active, company_status: 'dissolved' }],
  ['wrong registry number', { ...active, company_number: '00000124' }],
  ['non-UK jurisdiction', { ...active, jurisdiction: 'jersey' }],
  ['wrong SIC', { ...active, sic_codes: ['69201'] }],
  ['wrong locality', { ...active, registered_office_address: { locality: 'London' } }],
  ['unregistered', null],
] as const)('discards %s profiles', async (_name, profile) => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(profile ? Response.json(profile) : new Response(null, { status: 404 }));
  await expect(fetchWebFirstPage(target, { ...options, search: async () => ({ urls: ['https://software-fixture.com/legal'] }),
    registry: (number, codes) => fetchCompaniesHouseProfile('registry-fixture', number, codes, fetcher),
  })).resolves.toMatchObject({ candidates: [] });
});

it('skips conflicting numbers on one domain before spending a registry request', async () => {
  const registry = vi.fn();
  await expect(fetchWebFirstPage(target, { ...options, registry, search: async () => ({
    urls: ['https://software-fixture.com/legal', 'https://www.software-fixture.com/legal'],
  }), collect: async ({ websiteUrl }) => ({ sources: [], coverage: 'website_only', registrationEvidence: [{
    number: websiteUrl?.includes('www.') ? '00000124' : '00000123', source: websiteUrl + '/legal',
  }] }) })).resolves.toMatchObject({ candidates: [] });
  expect(registry).not.toHaveBeenCalled();
});

it('rejects a site that publishes the number but omits the registered company name', async () => {
  const registry = (number: string, codes: readonly string[]) => fetchCompaniesHouseProfile('registry-fixture', number, codes,
    async () => Response.json(active));
  await expect(fetchWebFirstPage(target, { ...options, registry, search: async () => ({ urls: ['https://software-fixture.com'] }),
    collect: (subject, dependencies) => collectResearchEvidence(subject, { ...dependencies,
      resolve: async () => [{ address: '93.184.216.34', family: 4 }],
      read: async (url) => url.pathname === '/' ? '<p>Unrelated Site</p><footer>CRN 00000123</footer>' : null }),
  })).resolves.toMatchObject({ candidates: [] });
});
