import { z } from 'zod';

const nonEmptyText = z.string().trim().min(1);
const textList = z.array(nonEmptyText).default([]);
const score = z.number().min(0).max(100);

export const companyProfileFieldsSchema = z.strictObject({
  websiteUrl: z
    .string()
    .trim()
    .regex(/^https?:\/\/[^\s]+$/i)
    .pipe(z.url({ protocol: /^https?$/ })),
  summary: nonEmptyText,
  targetMarkets: textList,
  capabilities: textList,
  opportunities: textList,
});

export const companyProfileSchema = companyProfileFieldsSchema
  .extend({
    approvedBy: z.uuid().nullable().default(null),
    approvedAt: z.iso.datetime({ offset: true }).nullable().default(null),
  })
  .refine(({ approvedBy, approvedAt }) => (approvedBy === null) === (approvedAt === null), {
    path: ['approvedAt'],
    message: 'Approval requires both an approver and a timestamp',
  });

export const companyOfferingSchema = z.strictObject({
  name: nonEmptyText,
  category: nonEmptyText,
  description: nonEmptyText,
  targetIndustries: textList,
  isActive: z.boolean().default(true),
});

// Persist the targeting fields together in icp_profiles.filters_json.
export const icpFiltersSchema = z.strictObject({
  countries: textList,
  excludeIndia: z.boolean().default(true),
  industries: textList,
  subIndustries: textList,
  companySize: nonEmptyText.optional(),
  companyType: nonEmptyText.optional(),
  designations: textList,
  keywords: textList,
  signals: textList,
});

export const icpProfileSchema = icpFiltersSchema.extend({
  name: nonEmptyText,
  minOpportunityScore: score,
  minConfidenceScore: score,
});

export const DISCOVERY_MODES = ['Automatic', 'Manual', 'Hybrid'] as const;
export const DISCOVERY_STRATEGIES = ['registry_first', 'web_first'] as const;
export const CAMPAIGN_STATUSES = ['Draft', 'Active', 'Paused', 'Archived'] as const;

export const campaignSchema = z.strictObject({
  name: nonEmptyText,
  icpId: z.uuid(),
  offeringId: z.uuid(),
  discoveryMode: z.enum(DISCOVERY_MODES),
  discoveryStrategy: z.enum(DISCOVERY_STRATEGIES).optional(),
  webFirstLocality: z.string().trim().min(1).max(80).nullable().optional(),
  dailyTarget: z.number().int().positive().max(2_147_483_647),
  status: z.enum(CAMPAIGN_STATUSES).default('Draft'),
});

export type CompanyProfile = z.infer<typeof companyProfileSchema>;
export type CompanyOffering = z.infer<typeof companyOfferingSchema>;
export type IcpFilters = z.infer<typeof icpFiltersSchema>;
export type IcpProfile = z.infer<typeof icpProfileSchema>;
export type Campaign = z.infer<typeof campaignSchema>;
