import { discoveryCountryName } from '@kodnexus/shared';

export const companiesHousePageSize = 25;
const searchEndpoint = 'https://api.company-information.service.gov.uk/advanced-search/companies';
const sicBySector: Readonly<Record<string, readonly string[]>> = {
  software: ['62012'], 'software development': ['62012'], 'software publishing': ['58290'],
  'information technology': ['62012', '62020', '62090'], 'it consulting': ['62020'],
  accounting: ['69201', '69202'], bookkeeping: ['69202'], marketing: ['73110'], advertising: ['73110'],
  'management consulting': ['70229'], engineering: ['71121', '71129'], architecture: ['71111'],
};

export type DiscoveryFailure = 'provider_rate_limited' | 'provider_unavailable' | 'provider_rejected'
  | 'invalid_provider_response' | 'unsupported_icp' | 'worker_error';

export class DiscoveryError extends Error {
  constructor(readonly reason: DiscoveryFailure, readonly retrySeconds: number | null = null) {
    super(reason);
  }
}

export type CompanyCandidate = {
  externalId: string;
  companyName: string;
  websiteUrl: string | null;
  email: null;
  region: string | null;
  city: string | null;
  industry: string | null;
  sicCodes: string[];
  registered_office_street?: string;
  registered_office_postcode?: string;
};

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new DiscoveryError('invalid_provider_response');
  return value as Record<string, unknown>;
}

function list(value: unknown): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || !value.every((item): item is string => typeof item === 'string')) {
    throw new DiscoveryError('unsupported_icp');
  }
  return value;
}

export function companiesHouseIndustryCodes(term: string): readonly string[] | undefined {
  const normalized = term.trim().toLowerCase();
  return /^[0-9]{5}$/.test(normalized) ? [normalized] : Object.hasOwn(sicBySector, normalized) ? sicBySector[normalized] : undefined;
}

export function companiesHouseSicCodes(snapshot: Record<string, unknown>): string[] {
  const countries = list(snapshot.countries).map(discoveryCountryName);
  if (!countries.includes('United Kingdom') || countries.includes('India') || !Array.isArray(snapshot.usableSources)) {
    throw new DiscoveryError('unsupported_icp');
  }
  const eligible = snapshot.usableSources.some((value: unknown) => {
    const source = object(value);
    return typeof source.providerKey === 'string' && source.providerKey.replace(/-/g, '_') === 'companies_house'
      && list(source.countries).map(discoveryCountryName).includes('United Kingdom');
  });
  if (!eligible) throw new DiscoveryError('unsupported_icp');
  if (snapshot.companySize || snapshot.companyType || list(snapshot.designations).length || list(snapshot.signals).length) {
    throw new DiscoveryError('unsupported_icp');
  }

  const groups = [list(snapshot.industries), list(snapshot.subIndustries), list(snapshot.keywords)].filter((group) => group.length);
  const choices = groups.map((group) => new Set(group.flatMap((term) => {
    const codes = companiesHouseIndustryCodes(term);
    if (!codes) throw new DiscoveryError('unsupported_icp');
    return codes;
  })));
  const first = choices[0];
  if (!first) return [];
  const codes = [...first].filter((code) => choices.every((group) => group.has(code))).sort();
  if (!codes.length || codes.length > 12) throw new DiscoveryError('unsupported_icp');
  return codes;
}

export function retryAfterSeconds(header: string | null, now = Date.now()): number {
  if (!header) return 300;
  const seconds = /^\d+$/.test(header) ? Number(header) : Math.ceil((Date.parse(header) - now) / 1000);
  return Number.isFinite(seconds) ? Math.min(2_147_483_647, Math.max(1, seconds)) : 300;
}

async function readPage(response: Response): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) throw new DiscoveryError('invalid_provider_response');
  const decoder = new TextDecoder();
  let content = '';
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 512_000) throw new DiscoveryError('invalid_provider_response');
      content += decoder.decode(value, { stream: true });
    }
    try {
      return JSON.parse(content + decoder.decode()) as unknown;
    } catch {
      throw new DiscoveryError('invalid_provider_response');
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function text(value: unknown): string | null {
  return typeof value === 'string' ? value.trim() || null : null;
}

export async function fetchCompaniesHouseOfficers(apiKey: string, companyNumber: string, fetcher = fetch) {
  if (!apiKey.trim() || !/^[A-Z0-9]{1,16}$/.test(companyNumber)) throw new DiscoveryError('worker_error');
  const url = new URL(`/company/${companyNumber}/officers?items_per_page=25`, searchEndpoint);
  const response = await fetcher(url, { headers: { Accept: 'application/json',
    Authorization: `Basic ${Buffer.from(`${apiKey}:`).toString('base64')}` },
  signal: AbortSignal.timeout(10_000), redirect: 'error' });
  if (!response.ok) {
    void response.body?.cancel().catch(() => {});
    if (response.status === 429) throw new DiscoveryError('provider_rate_limited', retryAfterSeconds(response.headers.get('Retry-After')));
    return [];
  }
  const data = object(await readPage(response));
  if (!Array.isArray(data.items) || data.items.length > 25) throw new DiscoveryError('invalid_provider_response');
  return data.items.flatMap((value: unknown) => {
    const officer = object(value);
    const name = text(officer.name)?.replace(/\s+/g, ' ');
    return name && name.length <= 120 && officer.officer_role === 'director' && !officer.resigned_on
      ? [{ name, officer_role: 'director' as const }] : [];
  });
}

export const ukCompanyNumber = /^(?:[0-9]{8}|[A-Z]{2}[0-9]{6})$/;

export async function fetchCompaniesHouseProfile(apiKey: string, number: string, sicCodes: readonly string[], fetcher = fetch) {
  if (!apiKey.trim() || !ukCompanyNumber.test(number)) throw new DiscoveryError('worker_error');
  const url = new URL('/company/' + number, searchEndpoint);
  let row: Record<string, unknown>;
  try {
    const response = await fetcher(url, { headers: { Accept: 'application/json',
      Authorization: 'Basic ' + Buffer.from(apiKey + ':').toString('base64') },
    signal: AbortSignal.timeout(6_000), redirect: 'error' });
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      if (response.status === 404) return null;
      if (response.status === 429) throw new DiscoveryError('provider_rate_limited', retryAfterSeconds(response.headers.get('Retry-After')));
      if (response.status === 408 || response.status >= 500) throw new DiscoveryError('provider_unavailable', 15);
      throw new DiscoveryError('provider_rejected');
    }
    row = object(await readPage(response));
  } catch (error) {
    if (error instanceof DiscoveryError) throw error;
    throw new DiscoveryError('provider_unavailable', 15);
  }
  if (row.company_number !== number || row.company_status !== 'active' ||
    !['england-wales', 'england', 'wales', 'scotland', 'northern-ireland', 'united-kingdom'].includes(String(row.jurisdiction)) ||
    ['oversea-company', 'registered-overseas-entity', 'uk-establishment'].includes(String(row.type))) return null;
  return activeCandidate(row, sicCodes);
}

function activeCandidate(row: Record<string, unknown>, sicCodes: readonly string[]): CompanyCandidate | null {
  const externalId = text(row.company_number)?.toUpperCase();
  const companyName = text(row.company_name);
  if (!externalId || !/^[A-Z0-9]{1,16}$/.test(externalId) || !companyName) throw new DiscoveryError('invalid_provider_response');
  if (row.company_status !== 'active') return null;
  if (row.company_type === 'oversea-company' || row.company_type === 'registered-overseas-entity' || row.company_type === 'uk-establishment') return null;
  const codes = Array.isArray(row.sic_codes) ? row.sic_codes.filter((code): code is string => typeof code === 'string' && /^[0-9]{5}$/.test(code)) : [];
  if (sicCodes.length && !codes.some((code) => sicCodes.includes(code))) return null;
  const address = row.registered_office_address ? object(row.registered_office_address) : {};
  const country = text(address.country)?.toLowerCase();
  if (country && !['united kingdom', 'uk', 'great britain', 'england', 'scotland', 'wales', 'northern ireland', 'not specified'].includes(country)) return null;
  const street = text(address.address_line_1)?.normalize('NFKC').replace(/\s+/g, ' ').trim();
  const postcode = text(address.postal_code)?.normalize('NFKC').toUpperCase().replace(/\s/g, '');
  return { externalId, companyName, websiteUrl: null, email: null, region: text(address.region),
    city: text(address.locality), industry: codes[0] ? `SIC ${codes[0]}` : null, sicCodes: codes,
    ...(street && street.length <= 160 && { registered_office_street: street }),
    ...(postcode && /^(?:GIR0AA|[A-Z]{1,2}\d[A-Z\d]?\d[A-Z]{2})$/.test(postcode) && {
      registered_office_postcode: postcode.replace(/(.{3})$/, ' $1'),
    }),
  };
}

export async function fetchCompaniesHousePage(apiKey: string, offset: number, sicCodes: readonly string[], fetcher = fetch) {
  if (!apiKey.trim() || !Number.isSafeInteger(offset) || offset < 0 || offset > 50) throw new DiscoveryError('worker_error');
  const url = new URL(searchEndpoint);
  url.searchParams.set('company_status', 'active');
  url.searchParams.set('size', String(companiesHousePageSize));
  url.searchParams.set('start_index', String(offset));
  if (sicCodes.length) url.searchParams.set('sic_codes', sicCodes.join(','));
  let data: Record<string, unknown>;
  try {
    const response = await fetcher(url, { headers: { Accept: 'application/json',
      Authorization: `Basic ${Buffer.from(`${apiKey}:`).toString('base64')}` },
    signal: AbortSignal.timeout(15_000), redirect: 'error' });
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      if (response.status === 404) return { candidates: [], scanned: 0, exhausted: true };
      if (response.status === 429) throw new DiscoveryError('provider_rate_limited', retryAfterSeconds(response.headers.get('Retry-After')));
      if (response.status === 408 || response.status >= 500) throw new DiscoveryError('provider_unavailable', 15);
      throw new DiscoveryError('provider_rejected');
    }
    data = object(await readPage(response));
  } catch (error) {
    if (error instanceof DiscoveryError) throw error;
    throw new DiscoveryError('provider_unavailable', 15);
  }
  const hits = typeof data.hits === 'string' && /^\d+$/.test(data.hits) ? Number(data.hits) : data.hits;
  if (hits === 0 && data.items === undefined) return { candidates: [], scanned: 0, exhausted: true };
  if (!Array.isArray(data.items) || data.items.length > companiesHousePageSize) throw new DiscoveryError('invalid_provider_response');
  const candidates: CompanyCandidate[] = [];
  for (const result of data.items) {
    const candidate = activeCandidate(object(result), sicCodes);
    if (candidate) candidates.push(candidate);
  }
  const scanned = data.items.length;
  return { candidates, scanned, exhausted: scanned < companiesHousePageSize ||
    (typeof hits === 'number' && Number.isSafeInteger(hits) && offset + scanned >= hits) };
}
