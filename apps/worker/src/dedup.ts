import { normalizedDomainSchema } from '@kodnexus/shared';
import { isIP } from 'node:net';

type CompanyCandidate = {
  workspaceId: string;
  normalizedDomain?: string | null;
  websiteUrl?: string | null;
};

export function normalizeDomain(value?: string | null): string | null {
  const input = value?.trim();
  if (!input || /[\s\\]/.test(input)) return null;

  const source = /^[a-z][a-z\d+.-]*:\/\//i.test(input) ? input : `https://${input}`;
  let url: URL;
  try {
    url = new URL(source);
  } catch {
    return null;
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
  if (isIP(url.hostname.replace(/^\[|\]$/g, ''))) return null;

  const domain = normalizedDomainSchema.safeParse(url.hostname);
  return domain.success ? domain.data : null;
}

/** Keeps the first candidate for a known domain in each workspace and retains domainless candidates. */
export function deduplicateCompanies<T extends CompanyCandidate>(
  candidates: readonly T[],
  existing: readonly CompanyCandidate[] = [],
): (Omit<T, 'normalizedDomain'> & { normalizedDomain: string | null })[] {
  const seen = new Set<string>();
  for (const company of existing) {
    const domain = normalizeDomain(company.normalizedDomain) ?? normalizeDomain(company.websiteUrl);
    if (domain) seen.add(JSON.stringify([company.workspaceId, domain]));
  }

  const unique: (Omit<T, 'normalizedDomain'> & { normalizedDomain: string | null })[] = [];
  for (const company of candidates) {
    const normalizedDomain =
      normalizeDomain(company.normalizedDomain) ?? normalizeDomain(company.websiteUrl);
    if (normalizedDomain) {
      const key = JSON.stringify([company.workspaceId, normalizedDomain]);
      if (seen.has(key)) continue;
      seen.add(key);
    }
    unique.push({ ...company, normalizedDomain });
  }

  return unique;
}
