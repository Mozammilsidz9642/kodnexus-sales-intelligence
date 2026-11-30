import { z } from 'zod';
import { emailSnapshotSchema, pipelineStageSchema } from './crm-approvals.js';
import { dataSourceConfigSchema, discoveredLeadSchema } from './discovery-jobs.js';
import { aiProviderQuotaSchema } from './research-verification.js';

export const liveLeadSchema = discoveredLeadSchema.pick({
  companyName: true, websiteUrl: true, normalizedDomain: true, country: true, industry: true,
}).extend({ campaignId: z.uuid().nullish() });

export const liveSourceSchema = z.strictObject({
  providerKey: dataSourceConfigSchema.shape.providerKey,
  name: dataSourceConfigSchema.shape.name,
  geoScope: dataSourceConfigSchema.shape.geoScope,
  isEnabled: dataSourceConfigSchema.shape.isEnabled,
  quotaLimit: dataSourceConfigSchema.shape.quotaLimit,
});

export const liveJobStartSchema = z.strictObject({ campaignId: z.uuid() });
export const liveJobPauseSchema = z.strictObject({ isPausedManually: z.boolean() });
export const liveQuotaSchema = aiProviderQuotaSchema.pick({ provider: true, windowType: true, requestsLimit: true, tokensLimit: true });
export const liveContactSchema = z.strictObject({
  leadId: z.uuid(), fullName: z.string().trim().min(1).nullish(),
  designation: z.string().trim().min(1).nullish(), email: z.email().nullish(),
  sourceRef: z.string().trim().min(1).nullish(),
});

export const liveLeadUpdateSchema = z.strictObject({
  pipelineStage: pipelineStageSchema, assignedToMemberId: z.uuid().nullable(),
});
export const liveNoteSchema = z.strictObject({ leadId: z.uuid(), body: z.string().trim().min(1) });
export const liveDraftSchema = emailSnapshotSchema.extend({ leadId: z.uuid(), contactId: z.uuid().nullable().default(null) });
export const liveApprovalSchema = z.discriminatedUnion('stage', [
  z.strictObject({ stage: z.literal('lead_approval'), leadId: z.uuid() }),
  z.strictObject({ stage: z.literal('email_approval'), leadId: z.uuid(), draftId: z.uuid(),
    snapshotHash: z.string().regex(/^[0-9a-f]{64}$/) }),
]);
