import { z } from 'zod';
import { retryAfterSeconds } from './companies-house.js';
import type { Rpc } from './live-discovery.js';
import { collectResearchEvidence, publicSite, type EvidenceReport, type ResearchSubject } from './web-researcher.js';

type Lease = { scope_id: string; target_job_id: string; token: string };
const resultSchema = z.object({ results: z.array(z.object({ url: z.string().max(2048) })).max(5) });

function candidate(value: unknown) {
  if (typeof value !== 'string') return undefined;
  try { return publicSite(value).origin; } catch { return undefined; }
}

function fallbackDomains(name: string) {
  const stem = name.normalize('NFKD').toLowerCase().replace(/\p{M}/gu, '')
    .replace(/[.,]+/g, '').trim()
    .replace(/\s+(?:(?:private|public)\s+)?(?:limited liability partnership|limited|ltd|plc|llp|lp|unlimited)$/i, '')
    .replace(/[^a-z0-9]/g, '');
  return stem.length >= 3 && stem.length <= 63 && /[a-z]/.test(stem)
    ? ['co.uk', 'com', 'uk', 'io'].map((suffix) => `https://${stem}.${suffix}`) : [];
}

async function search(key: string, company: string, fetcher: typeof fetch) {
  const response = await fetcher('https://api.tavily.com/search', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5_000),
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      query: `${company.slice(0, 220)} official company website UK`,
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
}): Promise<EvidenceReport | undefined> {
  if (!subject.registry.some(({ external_id }) => typeof external_id === 'string' && /^[A-Z0-9]{1,16}$/.test(external_id))) return;
  const { rpc, apiKey, fetcher = fetch, collect = collectResearchEvidence } = options;
  const lookup = (operation: string, args: Record<string, unknown> = {}) =>
    rpc('research_website_lookup', { ...lease, operation, ...args });
  const checked = new Set<string>();
  async function verify(urls: unknown[], signal: AbortSignal) {
    // Probe each bounded batch concurrently so an unreachable host cannot starve other candidates.
    const probes = urls.flatMap((value) => {
      const origin = candidate(value);
      if (!origin || checked.has(origin)) return [];
      checked.add(origin);
      return [collect({ ...subject, websiteUrl: origin }, { signal })];
    });
    const reports = await Promise.all(probes);
    return reports.find((result) => result.verifiedWebsite);
  }

  const cached = await lookup('read');
  if (cached.state === 'hit') return verify([cached.website], AbortSignal.timeout(10_000));
  if (cached.state !== 'miss') return;

  let result: EvidenceReport | undefined;
  let searched = false;
  if (apiKey) {
    const reservation = await lookup('reserve');
    if (reservation.state === 'hit') return verify([reservation.website], AbortSignal.timeout(10_000));
    if (reservation.state === 'negative' || reservation.state === 'unavailable') return;
    if (reservation.state === 'reserved') {
      const response = await search(apiKey, subject.companyName, fetcher).catch(() => ({ urls: [], backoff: 300 }));
      if (response.backoff !== undefined) await lookup('backoff', { retry_seconds: response.backoff });
      else searched = true;
      result = await verify(response.urls, AbortSignal.timeout(10_000));
    }
  }
  result ??= await verify(fallbackDomains(subject.companyName), AbortSignal.timeout(10_000));
  await lookup('save', { website: result?.verifiedWebsite ?? null, searched });
  return result;
}
