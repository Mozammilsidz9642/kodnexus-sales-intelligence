import type { DomainMailCheck } from './contact-mx.js';
import { publicSite, type Evidence, type EvidenceReport } from './web-researcher.js';

// Only these business terms can leave the worker in text derived from a page or a CRM field.
const businessTerms = [
  'accounting software', 'accounting', 'bookkeeping', 'payroll', 'tax', 'audit', 'invoicing', 'financial reporting',
  'e-commerce', 'retail', 'logistics', 'supply chain', 'inventory', 'manufacturing', 'engineering', 'architecture',
  'construction', 'healthcare', 'education', 'recruitment', 'hospitality', 'consulting', 'implementation', 'training',
  'customer support', 'managed services', 'software development', 'software', 'web development', 'integration',
  'automation', 'data analytics', 'cybersecurity', 'cloud hosting', 'cloud', 'migration', 'marketing', 'advertising',
  'search engine optimisation', 'digital marketing', 'design', 'crm', 'erp', 'saas', 'api', 'project management',
  'accessibility', 'workflow', 'compliance', 'procurement', 'careers', 'hiring', 'case studies', 'pricing',
];
const registryOrigin = 'https://find-and-update.company-information.service.gov.uk';

function terms(value: unknown) {
  if (typeof value !== 'string') return [];
  const text = value.toLowerCase().replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}|(?:https?:\/\/|www\.)\S+/gi, ' ');
  return businessTerms.filter((term) => new RegExp(`(?:^|[^a-z0-9])${term}(?=$|[^a-z0-9])`).test(text)).slice(0, 12);
}

export function prepareResearchEvidence(context: { offering: object; icp: object }, evidence: EvidenceReport, domainMail?: DomainMailCheck) {
  let origin: string | undefined;
  try { if (evidence.verifiedWebsite) origin = publicSite(evidence.verifiedWebsite).origin; } catch { /* No trusted origin. */ }
  const sources: Evidence[] = [];
  for (const source of evidence.sources) {
    if (sources.length >= 8 || sources.some(({ id }) => id === source.id) || !/^(?:registry|website)-\d{1,2}$/.test(source.id)) continue;
    if (source.kind === 'registry') {
      const id = /^https:\/\/find-and-update\.company-information\.service\.gov\.uk\/company\/([A-Z0-9]{1,16})$/.exec(source.url)?.[1];
      if (!id) continue;
      let sic: string[] = [];
      try {
        const raw: unknown = JSON.parse(source.excerpt);
        const codes = raw && typeof raw === 'object' && 'sicCodes' in raw ? raw.sicCodes : null;
        if (Array.isArray(codes)) sic = codes.filter((code): code is string => typeof code === 'string' && /^\d{5}$/.test(code)).slice(0, 8);
      } catch { /* Registration number is still grounded in the canonical source. */ }
      sources.push({ ...source, url: `${registryOrigin}/company/${id}`,
        excerpt: `Companies House registration ${id}.${sic.length ? ` Registered SIC codes: ${sic.join(', ')}.` : ''}` });
    } else if (origin) {
      try { if (publicSite(source.url).origin !== origin) continue; } catch { continue; }
      const signals = terms(source.excerpt);
      if (signals.length) sources.push({ ...source, excerpt: `Public website mentions: ${signals.join(', ')}.` });
    }
  }
  const coverage = sources.some(({ kind }) => kind === 'website') ? (sources.some(({ kind }) => kind === 'registry')
    ? 'website_and_registry' : 'website_only') : (sources.length ? 'registry_only' : 'none');
  const filters: unknown = Reflect.get(context.icp, 'filters');
  const industries = filters && typeof filters === 'object' && 'industries' in filters ? filters.industries : undefined;
  return {
    sources, coverage,
    context: {
      offeringTerms: [...new Set(['name', 'category', 'description'].flatMap((key) => terms(Reflect.get(context.offering, key))))].slice(0, 12),
      targetIndustryTerms: terms(Array.isArray(industries)
        ? industries.filter((value: unknown) => typeof value === 'string').slice(0, 12).join(' ') : ''),
    },
    contactAvailability: {
      officialWebsiteVerified: Boolean(origin),
      publishedBusinessEmailFound: Boolean(origin && evidence.contacts?.some(({ email }) => email)),
      mxStatus: domainMail?.mxStatus ?? 'unverified',
      mailboxExistenceVerified: false,
    },
  };
}
