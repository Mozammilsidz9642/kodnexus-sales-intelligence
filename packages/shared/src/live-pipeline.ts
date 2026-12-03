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
export const WORKER_KINDS = ['discovery', 'research', 'draft', 'delivery'] as const;
export const workerKindSchema = z.enum(WORKER_KINDS);
export type WorkerKind = z.infer<typeof workerKindSchema>;
export const workerScheduleSchema = z.strictObject({
  intervalSeconds: z.number().int().min(300).max(86400),
  enabled: z.boolean(),
});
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

export const workflowReviewSchema = z.discriminatedUnion('action', [
  z.object({ action: z.enum(['approve_lead', 'reject_lead']), items: z.array(z.object({ id: z.uuid() })).min(1).max(25) }),
  z.object({ action: z.enum(['approve_and_queue', 'reject_draft', 'regenerate_draft']), items: z.array(
    z.object({ id: z.uuid(), snapshotHash: z.string().regex(/^[0-9a-f]{64}$/) }),
  ).min(1).max(25) }),
]);
export const draftGenerationSchema = z.strictObject({ contactId: z.uuid(), senderEmail: z.email().max(254) });
export const OUTREACH_INBOUND_KINDS = ['reply', 'interested', 'hard_bounce', 'complaint', 'unsubscribe'] as const;
export const manualInboundSchema = z.strictObject({
  deliveryId: z.uuid(), eventId: z.uuid(), kind: z.enum(OUTREACH_INBOUND_KINDS),
  excerpt: z.string().trim().max(1500).nullish(),
});
export const outreachRelayEventSchema = z.strictObject({
  eventId: z.string().trim().min(1).max(200),
  provider: z.enum(['resend', 'smtp']),
  providerMessageId: z.string().trim().min(1).max(255),
  recipient: z.email().max(254),
  kind: z.enum([...OUTREACH_INBOUND_KINDS, 'delivered']),
  excerpt: z.string().trim().max(1500).nullish(),
});
export const resendEventEnvelopeSchema = z.object({ type: z.string(), data: z.object({
  email_id: z.string().trim().min(1).max(255), to: z.array(z.email()).length(1),
  bounce: z.object({ type: z.string() }).optional(),
}) });
export type OutreachRelayEvent = z.infer<typeof outreachRelayEventSchema>;
export const recipientReviewSchema = z.strictObject({
  contactId: z.uuid(), subscriber: z.enum(['corporate', 'individual', 'unknown']),
  legalBasis: z.enum(['consent', 'legitimate_interests', 'blocked']), evidence: z.string().trim().min(1).max(1500),
}).refine(({ subscriber, legalBasis }) => legalBasis === 'blocked' ||
  subscriber === 'corporate' || (subscriber === 'individual' && legalBasis === 'consent'));
export const liveApprovalSchema = z.discriminatedUnion('stage', [
  z.strictObject({ stage: z.literal('lead_approval'), leadId: z.uuid() }),
  z.strictObject({ stage: z.literal('email_approval'), leadId: z.uuid(), draftId: z.uuid(),
    snapshotHash: z.string().regex(/^[0-9a-f]{64}$/) }),
]);
