import { lookup } from 'node:dns/promises';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP } from 'node:net';
import { gunzipSync } from 'node:zlib';
import { collectPublicContacts, visibleHtml, type PublicContact, type WebsitePage } from './website-contacts.js';

const blocked = new BlockList();
for (const [network, prefix] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24],
  ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3]] as const) {
  blocked.addSubnet(network, prefix);
}
for (const [network, prefix] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]] as const) {
  blocked.addSubnet(network, prefix, 'ipv6');
}
const globalV6 = new BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');
const identityPaths = ['/', '/about', '/about-us', '/contact', '/contact-us', '/team'];
const deepPaths = ['/services', '/careers'];
const maxPageBytes = 256_000;
const maxCrawlBytes = 768_000;
const maxRequests = 16;
const excludedHosts = [
  'gov.uk', 'linkedin.com', 'facebook.com', 'x.com', 'twitter.com', 'instagram.com', 'youtube.com',
  'crunchbase.com', 'endole.co.uk', 'companycheck.co.uk', 'duedil.com', 'opencorporates.com',
  'yelp.co.uk', 'yelp.com', 'yell.com', 'companieshouse.co.uk', 'companieshouse.com', 'northdata.com',
  'indeed.com', 'glassdoor.co.uk', 'glassdoor.com', 'reed.co.uk', 'totaljobs.com', 'ziprecruiter.com',
  'clutch.co', 'goodfirms.co', 'sortlist.co.uk', 'upwork.com', 'fiverr.com', 'freelancer.com',
  'amazon.co.uk', 'amazon.com', 'ebay.co.uk', 'ebay.com', 'etsy.com', 'tiktok.com', 'threads.net',
];

type Address = { address: string; family: number };
type Resolve = (hostname: string) => Promise<Address[]>;
type ReadPage = (url: URL, address: Address, signal: AbortSignal) => Promise<string | { location: string } | null>;
type FetchIssue = 'blocked_target' | 'dns_not_found' | 'dns_error' | 'timeout' | 'tls_error' | 'network_error'
  | 'redirect_invalid' | 'redirect_limit' | 'http_not_found' | 'http_unauthorized' | 'http_forbidden' | 'http_method_not_allowed'
  | 'http_rate_limited' | 'http_server_error' | 'http_other' | 'non_html' | 'unsupported_encoding' | 'invalid_body'
  | 'byte_budget' | 'request_budget';
export type FetchIssues = Partial<Record<FetchIssue, number>>;

class PageFetchError extends Error {
  constructor(readonly issue: FetchIssue) { super(issue); }
}

function fetchIssue(error: unknown, fallback: FetchIssue): FetchIssue {
  if (error instanceof PageFetchError) return error.issue;
  if (!(error instanceof Error)) return fallback;
  const code = 'code' in error ? error.code : undefined;
  if (error.name === 'TimeoutError' || code === 'ETIMEDOUT') return 'timeout';
  if (code === 'ENOTFOUND' || code === 'ENODATA') return 'dns_not_found';
  if (typeof code === 'string' && /^(?:ERR_TLS|ERR_SSL|CERT_|DEPTH_ZERO_|UNABLE_TO_|SELF_SIGNED_)/.test(code)) return 'tls_error';
  return fallback;
}
export type Evidence = { id: string; kind: 'registry' | 'website'; url: string; excerpt: string };
export type EvidenceReport = {
  coverage: 'website_and_registry' | 'website_only' | 'registry_only' | 'none';
  sources: Evidence[];
  verifiedWebsite?: string;
  contacts?: PublicContact[];
  websiteCheck?: 'matched' | 'no_candidates' | 'identity_mismatch' | 'registration_conflict' | 'fetch_failed';
  checkedOrigin?: string;
  fetchIssues?: FetchIssues;
  registrationEvidence?: { number: string; source: string }[];
};

export function safeLandingPath(path: string): boolean {
  return /^\/(?:about(?:-us)?|contact(?:-us)?|privacy(?:-policy|-notice)?|legal(?:-notice)?|terms(?:-and-conditions|-of-use)?|company-information|imprint|team)\/?$/i.test(path);
}

export function sameWebsiteHost(first: URL, second: URL): boolean {
  return first.hostname.replace(/^www\./i, '') === second.hostname.replace(/^www\./i, '');
}
export type ResearchSubject = {
  companyName: string; websiteUrl?: string | null; normalizedDomain?: string | null;
  city?: string | null; region?: string | null; registry: Record<string, unknown>[];
};

function publicAddress({ address, family }: Address): boolean {
  return family === 4 ? isIP(address) === 4 && !blocked.check(address) :
    family === 6 && isIP(address) === 6 && globalV6.check(address, 'ipv6') && !blocked.check(address, 'ipv6');
}

export function publicSite(raw: string): URL {
  const url = new URL(raw);
  const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
  if (url.protocol !== 'https:' || url.username || url.password || url.port || isIP(host) || !host.includes('.') ||
    /(^|\.)(localhost|local|internal|home|lan|test|example|invalid|onion)$/.test(host) ||
    excludedHosts.some((domain) => host === domain || host.endsWith(`.${domain}`))) {
    throw new PageFetchError('blocked_target');
  }
  return new URL(url.origin);
}

async function pinnedAddress(url: URL, resolve: Resolve, signal: AbortSignal): Promise<Address> {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const family = isIP(host);
  if (family) {
    const address = { address: host, family };
    if (!publicAddress(address)) throw new PageFetchError('blocked_target');
    return address;
  }

  const answers = await new Promise<Address[]>((resolvePromise, reject) => {
    signal.throwIfAborted();
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    void Promise.resolve().then(() => resolve(host)).then(resolvePromise, reject)
      .finally(() => signal.removeEventListener('abort', abort));
  }).catch((error: unknown) => { throw new PageFetchError(fetchIssue(error, 'dns_error')); });
  const address = answers[0];
  if (!address) throw new PageFetchError('dns_not_found');
  if (answers.some((answer) => !publicAddress(answer))) throw new PageFetchError('blocked_target');
  // Some worker networks have no IPv6 route. Keep one pin and prefer IPv4 when both are public.
  return answers.find(({ family }) => family === 4) ?? address;
}

function readPinnedPage(url: URL, address: Address, signal: AbortSignal, consume: (bytes: number) => boolean):
ReturnType<ReadPage> {
  return new Promise((resolve, reject) => {
    const request = httpsRequest(url, {
      method: 'GET', signal, agent: false, family: address.family,
      lookup: (_hostname, options, callback) => options.all
        ? callback(null, [address]) : callback(null, address.address, address.family),
      headers: { Accept: 'text/html, application/xhtml+xml;q=0.9', 'Accept-Language': 'en-GB,en;q=0.8',
        'Accept-Encoding': 'gzip, identity', 'User-Agent': 'KodnexusResearch/1.0' },
    }, (response) => {
      const fail = (issue: FetchIssue) => {
        response.destroy();
        reject(new PageFetchError(issue));
      };
      const status = response.statusCode ?? 0;
      if ([301, 302, 303, 307, 308].includes(status)) {
        if (!response.headers.location) return fail('redirect_invalid');
        response.destroy();
        resolve({ location: response.headers.location });
        return;
      }
      if (status === 404 || status === 410) return fail('http_not_found');
      if (status === 401) return fail('http_unauthorized');
      if (status === 403) return fail('http_forbidden');
      if (status === 405) return fail('http_method_not_allowed');
      if (status === 408) return fail('timeout');
      if (status === 429) return fail('http_rate_limited');
      if (status >= 500) return fail('http_server_error');
      if (status !== 200) return fail('http_other');
      const contentType = response.headers['content-type']?.split(';')[0]?.trim().toLowerCase();
      if (contentType !== 'text/html' && contentType !== 'application/xhtml+xml') return fail('non_html');
      const encoding = response.headers['content-encoding']?.trim().toLowerCase() ?? 'identity';
      if (encoding !== 'gzip' && encoding !== 'identity') return fail('unsupported_encoding');
      if (Number(response.headers['content-length']) > maxPageBytes) return fail('byte_budget');
      let bytes = 0;
      const chunks: Buffer[] = [];
      response.on('data', (chunk: Buffer) => {
        bytes += chunk.length;
        if (!consume(chunk.length) || bytes > maxPageBytes) fail('byte_budget');
        else chunks.push(chunk);
      });
      response.once('error', reject);
      response.once('end', () => {
        const body = Buffer.concat(chunks);
        if (encoding === 'identity') return resolve(body.toString('utf8'));
        try {
          const html = gunzipSync(body, { maxOutputLength: maxPageBytes });
          if (!consume(html.length)) return fail('byte_budget');
          resolve(html.toString('utf8'));
        } catch (error) {
          fail(error instanceof Error && 'code' in error && error.code === 'ERR_BUFFER_TOO_LARGE' ? 'byte_budget' : 'invalid_body');
        }
      });
    });
    request.once('error', (error) => reject(new PageFetchError(fetchIssue(signal.aborted ? signal.reason : error, 'network_error'))));
    request.end();
  });
}

function plain(value: unknown, limit: number): string {
  if (typeof value !== 'string') return '';
  return value.replace(/\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b/gi, '[email removed]')
    .replace(/\b(?:\d[\s().-]*){10,}\b/g, '[number removed]')
    .replace(/\s+/g, ' ').trim().slice(0, limit);
}

function registryEvidence(subject: ResearchSubject): Evidence[] {
  return subject.registry.flatMap((entry, index) => {
    if (typeof entry.external_id !== 'string' || !/^[A-Z0-9]{1,16}$/.test(entry.external_id)) return [];
    const meta = entry.metadata_json && typeof entry.metadata_json === 'object'
      ? entry.metadata_json as Record<string, unknown> : {};
    const sic = Array.isArray(meta.sicCodes) ? meta.sicCodes.filter((code) => typeof code === 'string' && /^\d{5}$/.test(code)).slice(0, 8) : [];
    const facts = {
      companyName: plain(subject.companyName, 180), companyNumber: entry.external_id, sicCodes: sic,
      status: plain(meta.companyStatus ?? meta.status, 40),
      incorporated: plain(meta.incorporationDate ?? meta.dateOfCreation, 20),
      registeredOfficeLocality: plain(subject.city, 100), registeredOfficeRegion: plain(subject.region, 100),
      officerCount: Number.isSafeInteger(meta.officerCount) ? meta.officerCount : undefined,
      filingCount: Number.isSafeInteger(meta.filingCount) ? meta.filingCount : undefined,
    };
    return [{ id: `registry-${index + 1}`, kind: 'registry',
      url: `https://find-and-update.company-information.service.gov.uk/company/${entry.external_id}`,
      excerpt: JSON.stringify(facts) }];
  });
}

function identityText(value: unknown) {
  return typeof value === 'string' ? value.normalize('NFKC').toLowerCase()
    .replace(/\blimited liability partnership\b/g, 'llp').replace(/\blimited\b/g, 'ltd')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim() : '';
}

function hasPhrase(page: string, phrase: string) {
  return phrase.length >= 3 && ` ${page} `.includes(` ${phrase} `);
}

function directorNames(metadata: { officers?: unknown } | undefined) {
  if (!Array.isArray(metadata?.officers)) return [];
  return metadata.officers.slice(0, 25).flatMap((officer) => {
    if (!officer || typeof officer !== 'object' || officer.officer_role !== 'director' ||
      officer.resigned_on || typeof officer.name !== 'string') return [];
    const name = officer.name.replace(/^([^,]+),\s*(.+)$/, '$2 $1').replace(/\s+/g, ' ').trim();
    return name.length >= 5 && name.length <= 120 && /^[\p{L}\p{M} .'’-]+$/u.test(name) && name.includes(' ') ? [name] : [];
  });
}

function visibleIdentity({ html }: WebsitePage) {
  const $ = visibleHtml(html);
  $('p, div, li, br, section, footer, h1, h2, h3').append(' ');
  return $('body').text().replace(/\s+/g, ' ');
}

function labeledNumbers(text: string) {
  return [...text.matchAll(
    /\b(?:CRN\b|(?:(?:companies\s+house|company(?:\s+registration)?|registration|registered(?:\s+in\s+(?:england(?:\s+and\s+wales)?|scotland|wales|northern\s+ireland))?)\s+(?:number\b|no\b\.?|#)))\s*:?\s*([A-Z0-9]{1,16})(?![A-Z0-9-])/gi,
  )].flatMap((match) => match[1] ? [match[1].toUpperCase()] : []);
}

function verifyIdentity(pages: WebsitePage[], subject: ResearchSubject, requireRegisteredName = false) {
  const registry = subject.registry.find((record): record is typeof record & { external_id: string } =>
    typeof record.external_id === 'string' && /^[A-Z0-9]{1,16}$/.test(record.external_id));
  const origin = pages[0]?.url;
  if (!registry || !origin || origin.protocol !== 'https:') return;
  const metadata = registry.metadata_json as {
    officers?: unknown; registeredOffice?: unknown; registeredOfficeAddress?: unknown; postcode?: unknown;
    registered_office_street?: unknown; registered_office_postcode?: unknown;
  } | undefined;
  const directors = directorNames(metadata);
  const office = (metadata?.registeredOfficeAddress ?? metadata?.registeredOffice) as Record<string, unknown> | undefined;
  const address = [metadata?.registered_office_street, office?.address_line_1, office?.addressLine1]
    .map(identityText).filter((line) => /\d/.test(line));
  const locality = [office?.locality, subject.city].map(identityText);
  const postcode = identityText(metadata?.registered_office_postcode ?? office?.postal_code ?? office?.postcode ?? metadata?.postcode).replace(/ /g, '');
  const legalName = identityText(subject.companyName);
  const identityPages = pages.map(visibleIdentity);
  const registrationNumbers = identityPages.flatMap(labeledNumbers)
    .filter((value) => value === registry.external_id || /\d/.test(value));
  if (registrationNumbers.some((number) => number !== registry.external_id)) return { conflict: true } as const;
  if (requireRegisteredName && (!registrationNumbers.length ||
    !identityPages.some((page) => hasPhrase(identityText(page), legalName)))) return;
  if (registrationNumbers.length) return { directors };
  const signals = identityPages.map((body) => {
    const page = identityText(body);
    const publishedPostcodes = body.match(/\b[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}\b/gi) ?? [];
    return {
      name: hasPhrase(page, legalName),
      locality: locality.some((value) => hasPhrase(page, value)),
      strong: address.some((value) => hasPhrase(page, value)) ||
        (postcode && publishedPostcodes.some((value) => identityText(value).replace(/ /g, '') === postcode)) ||
        directors.some((name) => hasPhrase(page, identityText(name))),
    };
  });
  // A locality on another page is too broad to corroborate identity by itself.
  if (signals.some(({ name }) => name) &&
    (signals.some(({ name, locality }) => name && locality) || signals.some(({ strong }) => strong))) return { directors };
}

export async function collectResearchEvidence(subject: ResearchSubject, dependencies: {
  resolve?: Resolve; read?: ReadPage; signal?: AbortSignal; landingPaths?: readonly string[]; captureRegistration?: boolean;
  requireRegisteredName?: boolean;
} = {}): Promise<EvidenceReport> {
  const registry = registryEvidence(subject);
  const registryWebsite = subject.registry.map(({ metadata_json }) =>
    (metadata_json as { websiteUrl?: unknown } | undefined)?.websiteUrl).find((value) => typeof value === 'string');
  const website = subject.websiteUrl ?? registryWebsite ?? (subject.normalizedDomain ? `https://${subject.normalizedDomain}` : null);
  const pages: Evidence[] = [];
  const fetched = new Map<string, WebsitePage>();
  let contacts: Pick<EvidenceReport, 'verifiedWebsite' | 'contacts'> = {};
  let websiteCheck: EvidenceReport['websiteCheck'];
  let checkedOrigin: string | undefined;
  const fetchIssues: FetchIssues = {};
  const record = (issue: FetchIssue) => { fetchIssues[issue] = (fetchIssues[issue] ?? 0) + 1; };
  if (website) {
    websiteCheck = 'fetch_failed';
    try {
      let remainingBytes = maxCrawlBytes;
      let remainingRequests = maxRequests;
      const consume = (bytes: number) => (remainingBytes -= bytes) >= 0;
      const read: ReadPage = dependencies.read ? async (url, address, signal) => {
        const value = await dependencies.read!(url, address, signal);
        if (typeof value === 'string' && !consume(Buffer.byteLength(value))) throw new PageFetchError('byte_budget');
        return value;
      } : (url, address, signal) => readPinnedPage(url, address, signal, consume);
      const resolve = dependencies.resolve ?? ((host: string) => lookup(host, { all: true }));
      const timeout = AbortSignal.timeout(10_000);
      const signal = dependencies.signal ? AbortSignal.any([dependencies.signal, timeout]) : timeout;
      const pins = new Map<string, Promise<Address>>();
      let stopOrigin = false;
      async function fetchPage(start: URL, fixedOrigin?: string): Promise<{ url: URL; page?: WebsitePage; issue?: FetchIssue }> {
        let url = start;
        for (let redirects = 0; redirects <= 2; redirects++) {
          signal.throwIfAborted();
          const target = publicSite(url.href);
          if (fixedOrigin && target.origin !== fixedOrigin) throw new PageFetchError('blocked_target');
          let pin = pins.get(target.origin);
          if (!pin) {
            pin = pinnedAddress(target, resolve, signal);
            pins.set(target.origin, pin);
          }
          const address = await pin;
          signal.throwIfAborted();
          if (stopOrigin) return { url };
          if (remainingRequests <= 0) throw new PageFetchError('request_budget');
          if (remainingBytes <= 0) throw new PageFetchError('byte_budget');
          remainingRequests--;
          const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(4_000)]);
          let result: Awaited<ReturnType<ReadPage>>;
          try {
            result = await read(url, address, requestSignal);
            requestSignal.throwIfAborted();
          } catch (error) {
            const issue = fetchIssue(requestSignal.aborted ? requestSignal.reason : error, 'network_error');
            record(issue);
            if (issue === 'http_rate_limited' || issue === 'http_server_error') stopOrigin = true;
            return { url, issue };
          }
          if (result === null) return { url };
          if (typeof result === 'string') {
            if (Buffer.byteLength(result) > maxPageBytes) throw new PageFetchError('byte_budget');
            return { url, page: { url, html: result, retrievedAt: new Date().toISOString() } };
          }
          try { url = new URL(result.location, url); } catch { throw new PageFetchError('redirect_invalid'); }
        }
        throw new PageFetchError('redirect_limit');
      }
      const start = publicSite(website);
      const home = await fetchPage(start);
      const origin = publicSite(home.url.href);
      checkedOrigin = origin.origin;
      async function fetchPaths(paths: string[]) {
        const results = await Promise.all(paths.map(async (path): Promise<WebsitePage | undefined> => {
          try {
            return path === '/' ? home.page : (await fetchPage(new URL(path, origin), origin.origin)).page;
          } catch (error) {
            record(fetchIssue(error, 'network_error'));
            return undefined;
          }
        }));
        for (const page of results) if (page) fetched.set(page.url.href, page);
      }

      const registryPaths = subject.registry.flatMap(({ metadata_json }) => {
        const proof = (metadata_json as { webFirstProofUrl?: unknown } | undefined)?.webFirstProofUrl;
        return typeof proof === 'string' && proof.startsWith(start.origin + '/') ? [new URL(proof).pathname] : [];
      });
      const landing = sameWebsiteHost(origin, start)
        ? [...new Set([...(dependencies.landingPaths ?? []), ...registryPaths].filter(safeLandingPath))].slice(0, 5) : [];
      const accessDenied = home.issue === 'http_unauthorized' || home.issue === 'http_forbidden';
      await fetchPaths(['/', ...(stopOrigin || home.issue === 'http_unauthorized' ? [] : landing)]);
      const verify = () => verifyIdentity([...fetched.values()], subject, dependencies.requireRegisteredName);
      let identity = verify();
      if (!identity?.conflict && !stopOrigin && !accessDenied) {
        const paths = dependencies.captureRegistration ? [...identityPaths, '/legal', '/privacy-policy', '/terms'] : identityPaths;
        await fetchPaths(paths.filter((path) => path !== '/' && !landing.includes(path)));
        identity = verify();
      }
      if (identity?.directors && !stopOrigin && !accessDenied) {
        await fetchPaths(deepPaths);
        identity = verify();
      }
      if (identity?.directors) {
        contacts = { verifiedWebsite: origin.origin,
          contacts: collectPublicContacts([...fetched.values()], origin.hostname.replace(/^www\./, ''), identity.directors) };
        websiteCheck = 'matched';
      } else if (identity?.conflict) websiteCheck = 'registration_conflict';
      else if (fetched.size && !signal.aborted && Object.keys(fetchIssues).every((issue) => issue === 'http_not_found')) {
        websiteCheck = 'identity_mismatch';
      } else if (!fetched.size && fetchIssues.http_not_found && Object.keys(fetchIssues).length === 1) {
        websiteCheck = 'no_candidates';
      }
      for (const [index, { url, html }] of [...fetched.values()].entries()) {
        try {
          const $ = visibleHtml(html);
          $('nav, footer, a[href^="mailto:" i], a[href^="tel:" i]').remove();
          const body = $('main').first().length ? $('main').first() : $('body');
          body.find('p, div, h1, h2, h3, li, br, section').append(' ');
          const excerpt = plain(body.text(), 1_200);
          if (excerpt.length >= 40) pages.push({ id: `website-${index + 1}`, kind: 'website', url: url.href, excerpt });
        } catch { /* An unreadable page does not discard other evidence. */ }
      }
    } catch (error) {
      // Keep registry evidence when DNS or the website is unavailable.
      const issue = fetchIssue(error, 'network_error');
      record(issue);
      if (issue === 'dns_not_found') websiteCheck = 'no_candidates';
    }
  }
  const registrationEvidence = dependencies.captureRegistration ? [...fetched.values()].flatMap((page) =>
    [...new Set(labeledNumbers(visibleIdentity(page)))].filter((number) => /\d/.test(number)).map((number) => ({
      number, source: page.url.origin + page.url.pathname,
    }))) : undefined;
  return { coverage: pages.length ? (registry.length ? 'website_and_registry' : 'website_only') :
    (registry.length ? 'registry_only' : 'none'), sources: [...registry, ...pages],
    ...(websiteCheck && { websiteCheck }), ...(checkedOrigin && { checkedOrigin }),
    ...(Object.keys(fetchIssues).length && { fetchIssues }), ...(registrationEvidence && { registrationEvidence }), ...contacts };
}
