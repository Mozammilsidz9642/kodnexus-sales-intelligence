import { z } from 'zod';
import type { IcpFilters } from './company-intelligence.js';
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
