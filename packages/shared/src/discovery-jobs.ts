import { z } from 'zod';
import { campaignSchema, icpFiltersSchema, type IcpFilters } from './company-intelligence.js';
import type { WorkspaceSettings } from './schemas.js';

const text = z.string().trim().min(1);
const counter = z.number().int().min(0).max(2_147_483_647);
const excludeIndiaByDefault = true;

export const dataSourceConfigSchema = z
  .strictObject({
    providerKey: text.toLowerCase().regex(/^[a-z0-9][a-z0-9_-]*$/),
    name: text,
    geoScope: z.array(text).min(1),
    isEnabled: z.boolean().default(false),
    quotaUsed: counter.default(0),
    quotaLimit: counter.nullable().default(null),
  })
  .refine(({ quotaUsed, quotaLimit }) => quotaLimit === null || quotaUsed <= quotaLimit, {
    path: ['quotaUsed'],
    message: 'Used quota cannot exceed the configured limit',
  });

export const DISCOVERY_TRIGGER_TYPES = ['manual', 'scheduled', 'retry'] as const;
export const DISCOVERY_JOB_STATUSES = [
  'queued',
  'running',
  'paused',
  'completed',
  'failed',
  'cancelled',
] as const;

/** Pass the stored filter overrides before applying defaults to individual inputs. */
export function resolveDiscoveryExcludeIndia(
  workspace?: Partial<Pick<WorkspaceSettings, 'excludeIndiaDefault'>>,
  campaign?: Partial<Pick<IcpFilters, 'excludeIndia'>>,
): boolean {
  return campaign?.excludeIndia ?? workspace?.excludeIndiaDefault ?? excludeIndiaByDefault;
}

// ISO 3166-1 alpha-2 regions. Intl supplies the English display names.
const countryCodes = `
  AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS
  BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG
  EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN
  HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI
  LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC
  NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA
  SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR
  TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW
`.trim().split(/\s+/);

const regionNames = new Intl.DisplayNames('en', { type: 'region' });
const countriesByCode = new Map(countryCodes.map((code) => [code, regionNames.of(code) ?? code]));
export const DISCOVERY_COUNTRIES: readonly string[] = Array.from(countriesByCode.values()).sort(
  (a, b) => a.localeCompare(b, 'en'),
);

function geoKey(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, ' ');
}

const countriesByName = new Map(DISCOVERY_COUNTRIES.map((name) => [geoKey(name), name]));
const countryAliases = new Map([
  ['uk', 'GB'],
  ['gbr', 'GB'],
  ['great britain', 'GB'],
  ['ind', 'IN'],
  ['republic of india', 'IN'],
  ['usa', 'US'],
  ['united states of america', 'US'],
  ['turkey', 'TR'],
]);

export function discoveryCountryName(value: string): string | undefined {
  const key = geoKey(value);
  const code = countryAliases.get(key) ?? key.toUpperCase();
  return countriesByCode.get(code) ?? countriesByName.get(key);
}

export const discoveryRunSchema = z.strictObject({
  campaignId: z.uuid(),
  discoveryMode: campaignSchema.shape.discoveryMode,
  countries: z.array(text.refine((value) => Boolean(discoveryCountryName(value)), {
    message: 'Use a recognized country name or country code',
  })),
  excludeIndiaDefault: z.boolean().optional(),
  excludeIndia: z.boolean().optional(),
  industries: icpFiltersSchema.shape.industries,
  subIndustries: icpFiltersSchema.shape.subIndustries,
  keywords: icpFiltersSchema.shape.keywords,
  signals: icpFiltersSchema.shape.signals,
  sources: z.array(dataSourceConfigSchema),
});

export type DiscoveryRun = z.infer<typeof discoveryRunSchema>;
type EligibilityInput = Pick<DiscoveryRun, 'countries' | 'excludeIndiaDefault' | 'excludeIndia' | 'sources'>;
type SourceCoverage = { providerKey: string; countries: string[] };
type EligibilityResult = {
  excludeIndia: boolean;
  effectiveCountries: string[];
} & (
  | { eligible: true; usableSources: SourceCoverage[] }
  | {
      eligible: false;
      code: 'NO_ENABLED_SOURCES' | 'NO_COUNTRIES' | 'NO_MATCHING_SOURCES';
      message: string;
    }
);

export function evaluateDiscoveryEligibility(input: EligibilityInput): EligibilityResult {
  const excludeIndia = resolveDiscoveryExcludeIndia(input, input);
  const effectiveCountries = [...new Set(input.countries.map(discoveryCountryName))].filter(
    (country): country is string => country !== undefined && (!excludeIndia || country !== 'India'),
  );
  const base = { excludeIndia, effectiveCountries };
  const enabled = input.sources.filter((source) => source.isEnabled);
  if (enabled.length === 0) {
    return { ...base, eligible: false, code: 'NO_ENABLED_SOURCES', message: 'Enable at least one discovery source.' };
  }
  if (effectiveCountries.length === 0) {
    return { ...base, eligible: false, code: 'NO_COUNTRIES', message: 'Select at least one country that is included in the run.' };
  }

  const usableSources = enabled.flatMap((source) => {
    if (source.quotaLimit !== null && source.quotaUsed >= source.quotaLimit) return [];
    const worldwide = source.geoScope.some((value) => ['worldwide', 'global', '*'].includes(geoKey(value)));
    const scope = new Set(source.geoScope.map(discoveryCountryName));
    const ukOnly = source.providerKey.replace(/-/g, '_') === 'companies_house';
    const countries = effectiveCountries.filter(
      (country) => (!ukOnly || country === 'United Kingdom') && (worldwide || scope.has(country)),
    );
    return countries.length ? [{ providerKey: source.providerKey, countries }] : [];
  });

  return usableSources.length
    ? { ...base, eligible: true, usableSources }
    : {
        ...base,
        eligible: false,
        code: 'NO_MATCHING_SOURCES',
        message: 'No usable discovery source matches the selected countries.',
      };
}

export const discoveryConfigSnapshotSchema = z
  .object({ excludeIndiaDefault: z.boolean().default(excludeIndiaByDefault) })
  .catchall(z.json());

export const discoveryJobSchema = z.strictObject({
  campaignId: z.uuid(),
  triggerType: z.enum(DISCOVERY_TRIGGER_TYPES),
  status: z.enum(DISCOVERY_JOB_STATUSES).default('queued'),
  currentStage: text.default('queued'),
  progressPct: z.number().min(0).max(100).default(0),
  configSnapshot: discoveryConfigSnapshotSchema.prefault({}),
  checkpoint: z.record(z.string(), z.json()).default({}),
  isPausedManually: z.boolean().default(false),
});

export const normalizedDomainSchema = text
  .toLowerCase()
  .transform((domain) => domain.replace(/\.$/, '').replace(/^(?:www\.)+(?=[^.]+\.)/, ''))
  .pipe(
    z
      .string()
      .max(253)
      .regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/),
  );

export const leadContactSchema = z
  .strictObject({
    fullName: text.nullish(),
    designation: text.nullish(),
    email: z.string().trim().pipe(z.email()).nullish(),
    contactType: text.nullish(),
    mxValid: z.boolean().nullish(),
    mailboxConfirmed: z.boolean().default(false),
    verificationStatus: text.default('Contact Pending'),
    sourceRef: text.nullish(),
  })
  .refine(({ email, mailboxConfirmed }) => !mailboxConfirmed || Boolean(email), {
    path: ['mailboxConfirmed'],
    message: 'A confirmed mailbox requires an email address',
  });

export const LEGAL_ELIGIBILITY_STATUSES = ['Unknown', 'Eligible', 'Ineligible'] as const;

export const discoveredLeadSchema = z.strictObject({
  companyName: text,
  websiteUrl: z
    .string()
    .trim()
    .regex(/^https?:\/\/[^\s]+$/i)
    .pipe(z.url({ protocol: /^https?$/ }))
    .nullish(),
  normalizedDomain: normalizedDomainSchema.nullish(),
  country: text.nullish(),
  regionState: text.nullish(),
  city: text.nullish(),
  industry: text.nullish(),
  subIndustry: text.nullish(),
  companySize: text.nullish(),
  companyType: text.nullish(),
  pipelineStage: text.default('Newly Discovered'),
  legalEligibility: z.enum(LEGAL_ELIGIBILITY_STATUSES).default('Unknown'),
  archived: z.boolean().default(false),
  contacts: z.array(leadContactSchema).default([]),
});

export type DataSourceConfig = z.infer<typeof dataSourceConfigSchema>;
export type DiscoveryConfigSnapshot = z.infer<typeof discoveryConfigSnapshotSchema>;
export type DiscoveryJob = z.infer<typeof discoveryJobSchema>;
export type DiscoveredLead = z.infer<typeof discoveredLeadSchema>;
export type LeadContact = z.infer<typeof leadContactSchema>;
