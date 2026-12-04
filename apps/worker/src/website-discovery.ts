import { z } from 'zod';
import { retryAfterSeconds } from './companies-house.js';
import type { Rpc } from './live-discovery.js';
import { collectResearchEvidence, publicSite, safeLandingPath, sameWebsiteHost, type EvidenceReport, type FetchIssues, type ResearchSubject } from './web-researcher.js';

type Lease = { scope_id: string; target_job_id: string; token: string };
const resultSchema = z.object({ results: z.array(z.object({ url: z.string().max(2048) })).max(5) });

const outcomes = z.enum(['matched', 'no_candidates', 'fetch_failed', 'identity_mismatch', 'provider_error']);
export type WebsiteDiagnostic = {
  cacheState: 'miss' | 'hit' | 'negative' | 'unavailable' | 'not_applicable';
  candidateCount: number;
  lookupOutcome: z.infer<typeof outcomes> | null;
  fetchIssues?: FetchIssues;
};

export function websiteSearchQuery(subject: ResearchSubject, companyNumber: string) {
  const clean = (value: string) => value.normalize('NFKC').replace(/["\p{C}]/gu, ' ').replace(/\s+/g, ' ').trim();
  const legal = clean(subject.companyName);
  const numbered = /^(?:[A-Z]{0,3}\d{4,}(?:\s|$)|.*\sLP$)/i.test(legal);
  const stem = legal.replace(/(?:\s+(?:limited|ltd\.?|llp|c\.?i\.?c\.?|\(uk\)))+$/i, '').trim();
  const secondary = numbered ? companyNumber : clean(subject.city ?? '').slice(0, 70).trim();
  const tail = secondary ? ' "' + secondary + '" UK' : ' UK';
  const primary = (numbered ? legal : stem || legal).slice(0, 220 - tail.length - 2).trim();
  return primary ? '"' + primary + '"' + tail : '"' + companyNumber + '" UK';
}

function candidate(value: unknown) {
  if (typeof value !== 'string') return undefined;
  try {
    const origin = publicSite(value).origin;
    const path = new URL(value).pathname;
    return { origin, path: safeLandingPath(path) ? path : undefined };
  } catch { return undefined; }
}

function fallbackDomains(name: string) {
  const stem = name.normalize('NFKD').toLowerCase().replace(/\p{M}/gu, '')
    .replace(/[.,]+/g, '').trim()
    .replace(/\s+(?:(?:private|public)\s+)?(?:limited liability partnership|limited|ltd|plc|llp|lp|unlimited)$/i, '')
    .replace(/[^a-z0-9]/g, '');
  return stem.length >= 3 && stem.length <= 63 && /[a-z]/.test(stem)
    ? ['co.uk', 'com', 'uk', 'io'].map((suffix) => `https://${stem}.${suffix}`) : [];
}

export async function searchWeb(key: string, query: string, fetcher: typeof fetch) {
  const response = await fetcher('https://api.tavily.com/search', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5_000),
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      query,
      search_depth: 'basic', max_results: 5, auto_parameters: false, include_answer: false, include_raw_content: false,
    }),
  });
  if (!response.ok) {
    await response.body?.cancel();
    return { urls: [], backoff: response.status === 429 ? retryAfterSeconds(response.headers.get('Retry-After')) :
      response.status === 432 || response.status === 433 ? 86_400 : 300 };
  }
  const reader = response.body?.getReader();
  if (!reader) return { urls: [], backoff: 300 };
  const decoder = new TextDecoder();
  let text = '';
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 128_000) return { urls: [], backoff: 300 };
      text += decoder.decode(value, { stream: true });
    }
    const result = resultSchema.safeParse(JSON.parse(text + decoder.decode()));
    return result.success ? { urls: result.data.results.map(({ url }) => url) } : { urls: [], backoff: 300 };
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export async function discoverOfficialWebsite(subject: ResearchSubject, lease: Lease, options: {
  rpc: Rpc; apiKey?: string; fetcher?: typeof fetch; collect?: typeof collectResearchEvidence;
  onDiagnostic?: (diagnostic: WebsiteDiagnostic) => void;
}): Promise<EvidenceReport | undefined> {
  const companyNumber = subject.registry.map(({ external_id }) => external_id)
    .find((id): id is string => typeof id === 'string' && /^[A-Z0-9]{1,16}$/.test(id));
  const fetchIssues: FetchIssues = {};
  const note = (cacheState: WebsiteDiagnostic['cacheState'], candidateCount: number, lookupOutcome: WebsiteDiagnostic['lookupOutcome']) =>
    options.onDiagnostic?.({ cacheState, candidateCount, lookupOutcome, ...(Object.keys(fetchIssues).length && { fetchIssues }) });
  if (!companyNumber) {
    note('not_applicable', 0, null);
    return;
  }
  const { rpc, apiKey, fetcher = fetch, collect = collectResearchEvidence } = options;
  const lookup = (operation: string, args: Record<string, unknown> = {}) =>
    rpc('research_website_lookup', { ...lease, operation, ...args });
  const checked = new Set<string>();
  const landingByOrigin = new Map<string, string[]>();
  let fetchFailed = false;
  const conflictingOrigins = new Set<string>();
  let identityMismatch = false;

  async function verify(urls: unknown[], signal: AbortSignal) {
    // Group landing pages by origin and probe origins concurrently within the batch deadline.
    const candidates = new Map<string, string[]>();
    for (const value of urls) {
      const site = candidate(value);
      if (!site || checked.has(site.origin)) continue;
      const paths = candidates.get(site.origin) ?? [];
      if (site.path) paths.push(site.path);
      candidates.set(site.origin, paths);
    }
    const reports = await Promise.all([...candidates].map(async ([origin, landingPaths]) => {
      checked.add(origin);
      const report = await collect({ ...subject, websiteUrl: origin }, { signal, landingPaths });
      for (const issue of Object.keys(report.fetchIssues ?? {}) as (keyof FetchIssues)[]) {
        fetchIssues[issue] = (fetchIssues[issue] ?? 0) + (report.fetchIssues?.[issue] ?? 0);
      }
      if (report.websiteCheck === 'registration_conflict') conflictingOrigins.add(report.checkedOrigin ?? origin);
      const matched = report.verifiedWebsite;
      if (matched && sameWebsiteHost(new URL(origin), new URL(matched))) {
        landingByOrigin.set(matched, [...new Set([...(landingByOrigin.get(matched) ?? []), ...landingPaths])]);
      }
      return report;
    }));
    fetchFailed ||= reports.some(({ websiteCheck }) => websiteCheck === 'fetch_failed');
    identityMismatch ||= reports.some(({ websiteCheck }) => websiteCheck === 'identity_mismatch');
    return reports.find(({ verifiedWebsite }) => verifiedWebsite &&
      ![...conflictingOrigins].some((origin) => sameWebsiteHost(new URL(origin), new URL(verifiedWebsite))));
  }

  async function useCache(cached: Record<string, unknown>) {
    if (cached.state === 'hit') {
      const paths = Array.isArray(cached.landingPaths) ? cached.landingPaths : [];
      const urls = [cached.website, ...paths.filter((path): path is string => typeof path === 'string' && safeLandingPath(path))
        .map((path) => String(cached.website) + path)];
      const report = await verify(urls, AbortSignal.timeout(10_000));
      note('hit', checked.size, report ? 'matched' : fetchFailed ? 'fetch_failed'
        : identityMismatch || conflictingOrigins.size ? 'identity_mismatch' : 'no_candidates');
      return report;
    }
    const outcome = outcomes.safeParse(cached.lookupOutcome);
    note(cached.state === 'negative' ? 'negative' : 'unavailable', 0, outcome.success ? outcome.data : null);
  }

  const cached = await lookup('read');
  if (cached.state !== 'miss') return useCache(cached);

  let result: EvidenceReport | undefined;
  let providerIssue = apiKey ? undefined : 'search_unconfigured';
  if (apiKey) {
    const reservation = await lookup('reserve');
    if (reservation.state !== 'reserved' && reservation.state !== 'deferred') return useCache(reservation);
    if (reservation.state === 'reserved') {
      const response = await searchWeb(apiKey, websiteSearchQuery(subject, companyNumber), fetcher)
        .catch(() => ({ urls: [], backoff: 300 }));
      if (response.backoff !== undefined) {
        providerIssue = 'search_failed';
        await lookup('backoff', { retry_seconds: response.backoff });
      }
      result = await verify(response.urls, AbortSignal.timeout(10_000));
    } else providerIssue = 'search_deferred';
  }
  const searchRejectedIdentity = !fetchFailed && (identityMismatch || conflictingOrigins.size > 0);
  result ??= await verify(fallbackDomains(subject.companyName), AbortSignal.timeout(10_000));
  const unresolvedFetch = fetchFailed && !searchRejectedIdentity;
  const lookupOutcome = result ? 'matched' : providerIssue ? 'provider_error' : unresolvedFetch ? 'fetch_failed'
    : identityMismatch || conflictingOrigins.size ? 'identity_mismatch' : 'no_candidates';
  const failureDetail = result ? null : providerIssue ?? (unresolvedFetch ? 'page_unavailable'
    : conflictingOrigins.size ? 'registration_conflict' : identityMismatch ? 'identity_not_proven' : 'no_eligible_urls');
  await lookup('save', { website: result?.verifiedWebsite ?? null, diagnostics: {
    lookupOutcome, candidateCount: checked.size, failureDetail,
    landingPaths: result?.verifiedWebsite ? landingByOrigin.get(result.verifiedWebsite) ?? [] : [],
  } });
  note('miss', checked.size, lookupOutcome);
  return result;
}
