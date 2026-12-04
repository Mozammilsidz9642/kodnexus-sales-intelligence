import { companiesHouseSicCodes, DiscoveryError, type CompanyCandidate, ukCompanyNumber } from './companies-house.js';
import { normalizeDomain } from './dedup.js';
import { publicSite, safeLandingPath, collectResearchEvidence } from './web-researcher.js';
import { searchWeb } from './website-discovery.js';

const searchTerm = (value: string) => value.normalize('NFKC').replace(/[^ \p{L}\p{N}&.,'()-]/gu, ' ')
  .replace(/\s+/g, ' ').trim().slice(0, 80).trim();

export function webFirstTarget(snapshot: Record<string, unknown>) {
  const sicCodes = companiesHouseSicCodes(snapshot);
  const terms = [snapshot.industries, snapshot.subIndustries, snapshot.keywords].flatMap((values) =>
    Array.isArray(values) ? values.filter((value): value is string => typeof value === 'string') : []);
  const industry = terms.map(searchTerm).find((term) => term && !/^\d+$/.test(term)) ?? terms.map(searchTerm).find(Boolean);
  const locality = typeof snapshot.webFirstLocality === 'string' ? searchTerm(snapshot.webFirstLocality) : '';
  if (!sicCodes.length || !industry) throw new DiscoveryError('unsupported_icp');
  return { sicCodes, locality, query: '"' + industry + '" "' + (locality || 'United Kingdom') + '" company OR agency UK' };
}

type WebFirstCandidate = CompanyCandidate & { websiteUrl: string; normalizedDomain: string; websiteSourceUrl: string };
type SearchOptions = {
  apiKey: string;
  registry: (number: string, sicCodes: readonly string[]) => Promise<CompanyCandidate | null>;
  onSearchBackoff: (seconds: number) => Promise<never>;
  search?: typeof searchWeb;
  collect?: typeof collectResearchEvidence;
};
export async function fetchWebFirstPage(target: ReturnType<typeof webFirstTarget>, options: SearchOptions) {
  const { apiKey, registry, onSearchBackoff, search = searchWeb, collect = collectResearchEvidence } = options;
  const result = await search(apiKey, target.query, fetch).catch(() => ({ urls: [], backoff: 300 }));
  if (result.backoff !== undefined) return onSearchBackoff(result.backoff);

  const sites = new Map<string, Set<string>>();
  for (const hit of result.urls.slice(0, 5)) {
    try {
      const origin = publicSite(hit).origin;
      const path = new URL(hit).pathname;
      const paths = sites.get(origin) ?? new Set<string>();
      if (safeLandingPath(path)) paths.add(path);
      sites.set(origin, paths);
    } catch { /* Ignore unsupported result URLs. */ }
  }

  const signal = AbortSignal.timeout(10_000);
  const inspected = await Promise.all([...sites].map(async ([origin, paths]) => {
    const landingPaths = [...paths];
    const report = await collect({ websiteUrl: origin, companyName: '', registry: [] }, {
      signal, landingPaths, captureRegistration: true,
    });
    return { origin: report.checkedOrigin ?? origin, registration: report.registrationEvidence ?? [], landingPaths };
  }));

  // Treat a domain with competing numbers as ambiguous across apex and www results.
  const numbersByDomain = new Map<string, Set<string>>();
  const domainsByNumber = new Map<string, Set<string>>();
  for (const site of inspected) {
    const domain = normalizeDomain(site.origin);
    if (!domain) continue;
    const numbers = numbersByDomain.get(domain) ?? new Set<string>();
    for (const { number } of site.registration) {
      numbers.add(number);
      const domains = domainsByNumber.get(number) ?? new Set<string>();
      domains.add(domain);
      domainsByNumber.set(number, domains);
    }
    numbersByDomain.set(domain, numbers);
  }

  const registryByNumber = new Map<string, CompanyCandidate | null>();
  const toVerify: { company: CompanyCandidate; origin: string; landingPaths: string[] }[] = [];
  const normalizeLocality = (value: string) => searchTerm(value).toLowerCase();
  for (const site of inspected) {
    const domain = normalizeDomain(site.origin);
    const number = site.registration[0]?.number;
    if (!domain || numbersByDomain.get(domain)?.size !== 1 || !number || !ukCompanyNumber.test(number) ||
      domainsByNumber.get(number)?.size !== 1) continue;
    if (!registryByNumber.has(number)) registryByNumber.set(number, await registry(number, target.sicCodes));
    const company = registryByNumber.get(number);
    if (!company || company.externalId !== number ||
      (target.locality && normalizeLocality(company.city ?? '') !== normalizeLocality(target.locality))) continue;
    toVerify.push({ company, origin: site.origin, landingPaths: site.landingPaths });
  }

  const verificationSignal = AbortSignal.timeout(10_000);
  const verified = await Promise.all(toVerify.map(async ({ company, origin, landingPaths }): Promise<WebFirstCandidate | null> => {
    const report = await collect({ websiteUrl: origin, companyName: company.companyName, city: company.city, registry: [{
      external_id: company.externalId,
      metadata_json: { registered_office_street: company.registered_office_street, registered_office_postcode: company.registered_office_postcode },
    }] }, { signal: verificationSignal, landingPaths, captureRegistration: true, requireRegisteredName: true });
    const websiteUrl = report.verifiedWebsite;
    const normalizedDomain = normalizeDomain(websiteUrl);
    if (!websiteUrl || websiteUrl.endsWith('.') || !normalizedDomain || normalizedDomain !== normalizeDomain(origin)) return null;
    const proof = report.registrationEvidence?.find(({ number, source }) =>
      number === company.externalId && source.startsWith(websiteUrl + '/') && source.length <= 512);
    if (!proof || report.registrationEvidence?.some(({ number }) => number !== company.externalId)) return null;
    return { ...company, websiteUrl, normalizedDomain, websiteSourceUrl: proof.source };
  }));
  const candidates = new Map<string, WebFirstCandidate>();
  for (const candidate of verified) {
    if (candidate && !candidates.has(candidate.externalId)) candidates.set(candidate.externalId, candidate);
  }
  return { candidates: [...candidates.values()], scanned: sites.size, exhausted: true };
}
