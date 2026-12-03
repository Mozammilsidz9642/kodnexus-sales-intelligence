import { lookup } from 'node:dns/promises';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP } from 'node:net';
import { load } from 'cheerio';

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
const paths = ['/', '/about', '/services', '/contact', '/careers', '/team'];
const maxPageBytes = 256_000;

type Address = { address: string; family: number };
type Resolve = (hostname: string) => Promise<Address[]>;
type ReadPage = (url: URL, address: Address, signal: AbortSignal) => Promise<string | null>;
export type Evidence = { id: string; kind: 'registry' | 'website'; url: string; excerpt: string };
type PublicContact = { email?: string; name?: string; designation?: string; source: string };
export type EvidenceReport = {
  coverage: 'website_and_registry' | 'website_only' | 'registry_only' | 'none';
  sources: Evidence[];
  verifiedWebsite?: string;
  contacts?: PublicContact[];
};
export type ResearchSubject = {
  companyName: string; websiteUrl?: string | null; normalizedDomain?: string | null;
  city?: string | null; region?: string | null; registry: Record<string, unknown>[];
};

function publicAddress({ address, family }: Address): boolean {
  return family === 4 ? isIP(address) === 4 && !blocked.check(address) :
    family === 6 && isIP(address) === 6 && globalV6.check(address, 'ipv6') && !blocked.check(address, 'ipv6');
}

function publicSite(raw: string): URL {
  const url = new URL(raw);
  const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.port ||
    /(^|\.)(localhost|local|internal|home|lan|test|example|invalid|onion)$/.test(host) || (!isIP(host) && !host.includes('.'))) {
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

const readPinnedPage: ReadPage = (url, address, signal) => new Promise((resolve, reject) => {
  const send = url.protocol === 'https:' ? httpsRequest : httpRequest;
  const request = send(url, {
    signal, agent: false, family: address.family,
    lookup: (_hostname, options, callback) => options.all
      ? callback(null, [address]) : callback(null, address.address, address.family),
    headers: { Accept: 'text/html', 'Accept-Encoding': 'identity', 'User-Agent': 'KodnexusResearch/1.0' },
  }, (response) => {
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
      if (bytes > maxPageBytes) request.destroy(new Error('Website response exceeded size limit'));
      else chunks.push(chunk);
    });
    response.once('error', reject);
    response.once('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });
  request.once('error', reject);
  request.end();
});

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

const roleMailbox = /^(info|contact|hello|enquiries|inquiries|office|sales|business|partnerships|press|support|team)([.+-][a-z0-9]+)?$/i;

function collectContacts(pages: { url: URL; html: string }[], subject: ResearchSubject): Pick<EvidenceReport, 'verifiedWebsite' | 'contacts'> {
  const registry = subject.registry.find((record) => typeof record.external_id === 'string' && /^[A-Z0-9]{1,16}$/.test(record.external_id));
  const origin = pages[0]?.url;
  if (!registry || !origin || origin.protocol !== 'https:') return {};
  const registration = new RegExp(`\\b(?:company|registration)\\s*(?:registration\\s*)?(?:number|no\\.?|#)\\s*:?\\s*${registry.external_id}\\b`, 'i');
  const official = pages.some(({ html }) => {
    const $ = load(html);
    $('script, style, noscript, template, iframe, [hidden], [aria-hidden="true"]').remove();
    return registration.test($('body').text().replace(/\s+/g, ' '));
  });
  if (!official) return {};

  const domain = origin.hostname.replace(/^www\./, '');
  const contacts = new Map<string, PublicContact>();
  for (const { url, html } of pages) {
    const $ = load(html);
    $('script, style, noscript, template, iframe, [hidden], [aria-hidden="true"]').remove();
    const visible = $('body').text();
    const published = [...visible.matchAll(/\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b/gi)].map(([email]) => email);
    const mailLinks = $('a[href^="mailto:" i]').toArray()
      .map((link) => $(link).attr('href')?.slice(7).split('?')[0] ?? '');
    for (const address of [...mailLinks, ...published]) {
      const email = address.toLowerCase().trim();
      const [local, host, extra] = email.split('@');
      if (!local || !host || extra !== undefined || !roleMailbox.test(local) || host !== domain || contacts.has(email)) continue;
      contacts.set(email, { email, source: url.href });
    }
    const metadata = registry.metadata_json as { officers?: unknown } | undefined;
    if (Array.isArray(metadata?.officers)) {
      for (const officer of metadata.officers.slice(0, 30)) {
        if (!officer || typeof officer !== 'object' || officer.officer_role !== 'director' ||
          officer.resigned_on || typeof officer.name !== 'string') continue;
        const name = officer.name.replace(/^([^,]+),\s*(.+)$/, '$2 $1').replace(/\s+/g, ' ').trim();
        if (name.length < 5 || name.length > 120 || !/^[\p{L}\p{M} .'’-]+$/u.test(name) ||
          !visible.replace(/\s+/g, ' ').toLowerCase().includes(name.toLowerCase())) continue;
        contacts.set(name.toLowerCase(), { name, designation: 'Director', source: url.href });
      }
    }
  }
  return { verifiedWebsite: origin.origin, contacts: [...contacts.values()].slice(0, 10) };
}

export async function collectResearchEvidence(subject: ResearchSubject, dependencies: {
  resolve?: Resolve; read?: ReadPage;
} = {}): Promise<EvidenceReport> {
  const registry = registryEvidence(subject);
  const registryWebsite = subject.registry.map(({ metadata_json }) =>
    (metadata_json as { websiteUrl?: unknown } | undefined)?.websiteUrl).find((value) => typeof value === 'string');
  const website = subject.websiteUrl ?? registryWebsite ?? (subject.normalizedDomain ? `https://${subject.normalizedDomain}` : null);
  const pages: Evidence[] = [];
  const fetched: { url: URL; html: string }[] = [];
  if (website) {
    try {
      const origin = publicSite(website);
      const signal = AbortSignal.timeout(10_000);
      const address = await pinnedAddress(origin, dependencies.resolve ?? ((host) => lookup(host, { all: true })), signal);
      const results = await Promise.all(paths.map(async (path, index): Promise<Evidence | null> => {
        try {
          const url = new URL(path, origin);
          const html = await (dependencies.read ?? readPinnedPage)(url, address, signal);
          if (!html || Buffer.byteLength(html) > maxPageBytes) return null;
          fetched[index] = { url, html };
          const $ = load(html);
          $('script, style, noscript, template, svg, iframe, form, nav, footer, [hidden], [aria-hidden="true"], a[href^="mailto:"], a[href^="tel:"]').remove();
          const body = $('main').first().length ? $('main').first() : $('body');
          body.find('p, div, h1, h2, h3, li, br, section').append(' ');
          const excerpt = plain(body.text(), 1_200);
          return excerpt.length >= 40 ? { id: `website-${index + 1}`, kind: 'website', url: url.href, excerpt } : null;
        } catch { return null; }
      }));
      pages.push(...results.filter((page) => page !== null));
    } catch {
      // Keep registry evidence when DNS or the website is unavailable.
    }
  }
  return { coverage: pages.length ? (registry.length ? 'website_and_registry' : 'website_only') :
    (registry.length ? 'registry_only' : 'none'), sources: [...registry, ...pages], ...collectContacts(fetched.filter(Boolean), subject) };
}
