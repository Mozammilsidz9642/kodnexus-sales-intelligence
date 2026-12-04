import { lookup } from 'node:dns/promises';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP } from 'node:net';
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
];

type Address = { address: string; family: number };
type Resolve = (hostname: string) => Promise<Address[]>;
type ReadPage = (url: URL, address: Address, signal: AbortSignal) => Promise<string | { location: string } | null>;
export type Evidence = { id: string; kind: 'registry' | 'website'; url: string; excerpt: string };
export type EvidenceReport = {
  coverage: 'website_and_registry' | 'website_only' | 'registry_only' | 'none';
  sources: Evidence[];
  verifiedWebsite?: string;
  contacts?: PublicContact[];
  websiteCheck?: 'matched' | 'no_candidates' | 'identity_mismatch' | 'registration_conflict' | 'fetch_failed';
  checkedOrigin?: string;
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
    throw new Error('Unsupported public website URL');
  }
  return new URL(url.origin);
}

async function pinnedAddress(url: URL, resolve: Resolve, signal: AbortSignal): Promise<Address> {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const family = isIP(host);
  if (family) {
    const address = { address: host, family };
    if (!publicAddress(address)) throw new Error('Blocked website address');
    return address;
  }

  const answers = await new Promise<Address[]>((resolvePromise, reject) => {
    signal.throwIfAborted();
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    void Promise.resolve().then(() => resolve(host)).then(resolvePromise, reject)
      .finally(() => signal.removeEventListener('abort', abort));
  });
  const address = answers[0];
  if (!address || answers.some((answer) => !publicAddress(answer))) throw new Error('Blocked website DNS resolution');
  return address;
}

function readPinnedPage(url: URL, address: Address, signal: AbortSignal, consume: (bytes: number) => boolean):
ReturnType<ReadPage> {
  return new Promise((resolve, reject) => {
  const request = httpsRequest(url, {
    signal, agent: false, family: address.family,
    lookup: (_hostname, options, callback) => options.all
      ? callback(null, [address]) : callback(null, address.address, address.family),
    headers: { Accept: 'text/html', 'Accept-Encoding': 'identity', 'User-Agent': 'KodnexusResearch/1.0' },
  }, (response) => {
    if ([301, 302, 303, 307, 308].includes(response.statusCode ?? 0) && response.headers.location) {
      response.destroy();
      resolve({ location: response.headers.location });
      return;
    }
    const status = response.statusCode ?? 0;
    if (status === 403 || status === 408 || status === 429 || status >= 500) {
      response.destroy();
      reject(new Error('Website request unavailable'));
      return;
    }
    const contentType = String(response.headers['content-type'] ?? '').split(';')[0]?.trim().toLowerCase();
    if (response.statusCode !== 200 || contentType !== 'text/html' ||
      (response.headers['content-encoding'] && response.headers['content-encoding'] !== 'identity') ||
      Number(response.headers['content-length']) > maxPageBytes) {
      response.destroy();
      resolve(null);
      return;
    }
    let bytes = 0;
    const chunks: Buffer[] = [];
    response.on('data', (chunk: Buffer) => {
      bytes += chunk.length;
      if (!consume(chunk.length) || bytes > maxPageBytes) request.destroy(new Error('Website response exceeded size limit'));
      else chunks.push(chunk);
    });
    response.once('error', reject);
    response.once('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });
  request.once('error', reject);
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

function verifyIdentity(pages: WebsitePage[], subject: ResearchSubject) {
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
  const identityPages = pages.map(({ html }) => {
    const $ = visibleHtml(html);
    $('p, div, li, br, section, footer, h1, h2, h3').append(' ');
    return $('body').text().replace(/\s+/g, ' ');
  });
  const registrationNumbers = identityPages.flatMap((page) => [...page.matchAll(
    /\b(?:CRN\b|(?:(?:companies\s+house|company(?:\s+registration)?|registration|registered(?:\s+in\s+(?:england(?:\s+and\s+wales)?|scotland|wales|northern\s+ireland))?)\s+(?:number\b|no\b\.?|#)))\s*:?\s*([A-Z0-9]{1,16})(?![A-Z0-9-])/gi,
  )].map((match) => match[1]?.toUpperCase()).filter((value) => value === registry.external_id || /\d/.test(value ?? '')));
  if (registrationNumbers.some((number) => number !== registry.external_id)) return { conflict: true } as const;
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
  resolve?: Resolve; read?: ReadPage; signal?: AbortSignal; landingPaths?: readonly string[];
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
  if (website) {
    websiteCheck = 'fetch_failed';
    try {
      let remainingBytes = maxCrawlBytes;
      let remainingRequests = maxRequests;
      const consume = (bytes: number) => (remainingBytes -= bytes) >= 0;
      const read: ReadPage = dependencies.read ? async (url, address, signal) => {
        const value = await dependencies.read!(url, address, signal);
        return typeof value === 'string' && !consume(Buffer.byteLength(value)) ? null : value;
      } : (url, address, signal) => readPinnedPage(url, address, signal, consume);
      const resolve = dependencies.resolve ?? ((host: string) => lookup(host, { all: true }));
      const timeout = AbortSignal.timeout(10_000);
      const signal = dependencies.signal ? AbortSignal.any([dependencies.signal, timeout]) : timeout;
      const pins = new Map<string, Promise<Address>>();
      async function fetchPage(start: URL, fixedOrigin?: string): Promise<{ url: URL; page?: WebsitePage }> {
        let url = start;
        for (let redirects = 0; redirects <= 2; redirects++) {
          signal.throwIfAborted();
          const target = publicSite(url.href);
          if (fixedOrigin && target.origin !== fixedOrigin) throw new Error('Website page redirected off-origin');
          let pin = pins.get(target.origin);
          if (!pin) {
            pin = pinnedAddress(target, resolve, signal);
            pins.set(target.origin, pin);
          }
          const address = await pin;
          signal.throwIfAborted();
          if (remainingRequests <= 0 || remainingBytes <= 0) return { url };
          remainingRequests--;
          const result = await read(url, address, signal);
          signal.throwIfAborted();
          if (result === null) return { url };
          if (typeof result === 'string') return Buffer.byteLength(result) <= maxPageBytes
            ? { url, page: { url, html: result, retrievedAt: new Date().toISOString() } } : { url };
          url = new URL(result.location, url);
        }
        throw new Error('Too many website redirects');
      }
      const start = publicSite(website);
      const home = await fetchPage(start);
      const origin = publicSite(home.url.href);
      checkedOrigin = origin.origin;
      let incomplete = false;
      async function fetchPaths(paths: string[]) {
        const results = await Promise.all(paths.map(async (path): Promise<WebsitePage | undefined> => {
          try {
            return path === '/' ? home.page : (await fetchPage(new URL(path, origin), origin.origin)).page;
          } catch {
            incomplete = true;
            return undefined;
          }
        }));
        for (const page of results) if (page) fetched.set(page.url.href, page);
      }

      const landing = sameWebsiteHost(origin, start)
        ? [...new Set(dependencies.landingPaths?.filter(safeLandingPath))].slice(0, 5) : [];
      await fetchPaths(['/', ...landing]);
      let identity = verifyIdentity([...fetched.values()], subject);
      if (!identity?.conflict) {
        await fetchPaths(identityPaths.filter((path) => path !== '/' && !landing.includes(path)));
        identity = verifyIdentity([...fetched.values()], subject);
      }
      if (identity?.directors) {
        await fetchPaths(deepPaths);
        identity = verifyIdentity([...fetched.values()], subject);
      }
      if (identity?.directors) {
        contacts = { verifiedWebsite: origin.origin,
          contacts: collectPublicContacts([...fetched.values()], origin.hostname.replace(/^www\./, ''), identity.directors) };
        websiteCheck = 'matched';
      } else if (identity?.conflict) websiteCheck = 'registration_conflict';
      else if (fetched.size && !signal.aborted && !incomplete) websiteCheck = 'identity_mismatch';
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
      if (error instanceof Error && 'code' in error && (error.code === 'ENOTFOUND' || error.code === 'ENODATA')) {
        websiteCheck = 'no_candidates';
      }
    }
  }
  return { coverage: pages.length ? (registry.length ? 'website_and_registry' : 'website_only') :
    (registry.length ? 'registry_only' : 'none'), sources: [...registry, ...pages],
    ...(websiteCheck && { websiteCheck }), ...(checkedOrigin && { checkedOrigin }), ...contacts };
}
