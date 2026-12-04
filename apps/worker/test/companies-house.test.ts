import { describe, expect, it, vi } from 'vitest';
import { companiesHouseSicCodes, fetchCompaniesHouseOfficers, fetchCompaniesHousePage, retryAfterSeconds } from '../src/companies-house.js';

const snapshot = {
  countries: ['United Kingdom', 'France'],
  usableSources: [{ providerKey: 'companies_house', countries: ['United Kingdom'] }],
};
const company = {
  company_number: '00000123', company_name: 'Registry fixture', company_status: 'active', sic_codes: ['62012'],
  registered_office_address: { country: 'England', locality: 'Test locality', address_line_1: ' 12   Fixture Road ',
    postal_code: 'cf101aa' },
};

describe('Companies House UK discovery', () => {
  it('intersects supported filters and rejects configurations that would broaden discovery', () => {
    expect(companiesHouseSicCodes({ ...snapshot, industries: ['Information Technology'], keywords: ['62012'] })).toEqual(['62012']);
    for (const filters of [{ countries: ['India', 'UK'] }, { countries: ['France'] }, { usableSources: [] },
      { keywords: ['unsupported'] }, { industries: ['Software'], keywords: ['Accounting'] }, { companySize: 'Large' }]) {
      expect(() => companiesHouseSicCodes({ ...snapshot, ...filters })).toThrow('unsupported_icp');
    }
  });

  it('uses the official paginated search and preserves IDs and absent contact fields', async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ hits: '5', items: [
      company,
      { ...company, company_number: '00000124', company_status: 'dissolved' },
      { ...company, company_number: '00000125', registered_office_address: { country: 'India' } },
      { ...company, company_number: '00000126', sic_codes: ['69201'] },
      { ...company, company_number: '00000127', company_type: 'registered-overseas-entity' },
    ] }));
    const page = await fetchCompaniesHousePage('fixture', 25, ['62012'], request);
    const [url, init] = request.mock.calls[0]!;
    expect(String(url)).toBe('https://api.company-information.service.gov.uk/advanced-search/companies?company_status=active&size=25&start_index=25&sic_codes=62012');
    expect(new Headers(init?.headers).get('Authorization')).toBe(`Basic ${Buffer.from('fixture:').toString('base64')}`);
    expect(init).toMatchObject({ redirect: 'error', signal: expect.any(AbortSignal) });
    expect(page).toMatchObject({ scanned: 5, exhausted: true, candidates: [
      { externalId: '00000123', companyName: 'Registry fixture', websiteUrl: null, email: null, city: 'Test locality',
        registered_office_street: '12 Fixture Road', registered_office_postcode: 'CF10 1AA' },
    ] });
  });

  it('handles an empty search and the documented total on a full page', async () => {
    const request = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(Response.json({ hits: '50', items: Array.from({ length: 25 }, () => company) }));
    await expect(fetchCompaniesHousePage('fixture', 0, [], request)).resolves.toEqual({ scanned: 0, candidates: [], exhausted: true });
    await expect(fetchCompaniesHousePage('fixture', 25, [], request)).resolves.toMatchObject({ scanned: 25, exhausted: true });
  });

  it('reads a bounded officers page and retains only active director names', async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ items: [
      { name: '  EXAMPLE,   Jane  ', officer_role: 'director', address: { address_line_1: 'Excluded data' } },
      { name: 'FORMER, Pat', officer_role: 'director', resigned_on: '2020-01-01' },
      { name: 'SECRETARY, Sam', officer_role: 'secretary' },
    ] }));
    await expect(fetchCompaniesHouseOfficers('fixture', '00000123', request)).resolves.toEqual([
      { name: 'EXAMPLE, Jane', officer_role: 'director' },
    ]);
    expect(String(request.mock.calls[0]?.[0]))
      .toBe('https://api.company-information.service.gov.uk/company/00000123/officers?items_per_page=25');
    await expect(fetchCompaniesHouseOfficers('fixture', '../other', request)).rejects.toThrow('worker_error');
    expect(request).toHaveBeenCalledOnce();
  });

  it('reports the officer endpoint Retry-After as a discovery backoff', async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, {
      status: 429, headers: { 'Retry-After': '45' },
    }));
    await expect(fetchCompaniesHouseOfficers('fixture', '00000123', request))
      .rejects.toMatchObject({ reason: 'provider_rate_limited', retrySeconds: 45 });
  });

  it('handles rate-limit, transient, malformed, and oversized responses', async () => {
    const request = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'Retry-After': '120' } }))
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockRejectedValueOnce(new DOMException('timed out', 'TimeoutError'))
      .mockResolvedValueOnce(new Response('malformed'))
      .mockResolvedValueOnce(new Response(' '.repeat(512_001)));
    for (const [reason, retrySeconds] of [['provider_rate_limited', 120], ['provider_unavailable', 15],
      ['provider_unavailable', 15], ['invalid_provider_response', null], ['invalid_provider_response', null]]) {
      await expect(fetchCompaniesHousePage('fixture', 0, [], request)).rejects.toMatchObject({ reason, retrySeconds });
    }
    expect(retryAfterSeconds('Wed, 21 Oct 2015 07:28:00 GMT', Date.UTC(2015, 9, 21, 7, 27, 30))).toBe(30);
    expect(retryAfterSeconds(null)).toBe(300);
  });
});
