import { z } from 'zod';

const text = z.string().trim().min(1);
const score = z.number().min(0).max(100);
const counter = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const timestamp = z.iso.datetime({ offset: true });

export const AI_PROVIDERS = ['gemini', 'groq'] as const;
export const QUOTA_WINDOWS = ['minute', 'day', 'month'] as const;
export const aiProviderSchema = z.enum(AI_PROVIDERS);
export const quotaWindowSchema = z.enum(QUOTA_WINDOWS);

// Usage stays observable even when it exceeds a newly lowered provider limit.
export const aiProviderQuotaSchema = z.strictObject({
  provider: aiProviderSchema,
  windowType: quotaWindowSchema,
  requestsUsed: counter.default(0),
  requestsLimit: counter.nullable().default(null),
  tokensUsed: counter.default(0),
  tokensLimit: counter.nullable().optional(),
  resetsAt: timestamp.nullable().default(null),
});

export const EVIDENCE_CLASSIFICATIONS = [
  'confirmed_fact',
  'ai_inference',
  'unverified',
  'missing',
] as const;
export const evidenceClassificationSchema = z.enum(EVIDENCE_CLASSIFICATIONS);
export const evidenceVerificationStatusSchema = z.enum(['verified', 'unverified', 'missing']);

const evidenceStatusByClassification = {
  confirmed_fact: 'verified',
  ai_inference: 'unverified',
  unverified: 'unverified',
  missing: 'missing',
} as const;

export const researchEvidenceSchema = z
  .strictObject({
    classification: evidenceClassificationSchema,
    claim: text,
    source: text,
    verificationStatus: evidenceVerificationStatusSchema,
  })
  .refine(
    ({ classification, verificationStatus }) =>
      verificationStatus === evidenceStatusByClassification[classification],
    { path: ['verificationStatus'], message: 'Verification status must match the evidence classification' },
  );

export const researchScoresSchema = z.strictObject({
  opportunityScore: score,
  serviceFitScore: score,
  confidenceScore: score,
  contactQualityScore: score,
});

export const researchFindingSchema = researchScoresSchema.extend({
  leadId: z.uuid(),
  providerUsed: aiProviderSchema,
  businessSummary: text,
  detectedGaps: z.array(text).default([]),
  recommendedServiceId: z.uuid().nullable().default(null),
  evidence: z.array(researchEvidenceSchema).default([]),
});

export const mailboxConfirmationSchema = z.strictObject({
  method: z.enum(['mailbox_verification_provider', 'recipient_confirmation']),
  source: text,
  confirmedAt: timestamp,
});

export const dnsMxCheckSchema = z
  .strictObject({
    mxValid: z.boolean(),
    mailboxConfirmed: z.boolean().default(false),
    mailboxConfirmation: mailboxConfirmationSchema.nullable().default(null),
  })
  .refine(
    ({ mailboxConfirmed, mailboxConfirmation }) => mailboxConfirmed === (mailboxConfirmation !== null),
    { path: ['mailboxConfirmed'], message: 'Mailbox confirmation requires separate confirmation evidence' },
  );

export function createDnsMxCheck(
  mxValid: boolean,
  mailboxConfirmation?: MailboxConfirmation,
): DnsMxCheck {
  return dnsMxCheckSchema.parse({
    mxValid,
    mailboxConfirmed: mailboxConfirmation !== undefined,
    mailboxConfirmation,
  });
}

export type AiProvider = z.infer<typeof aiProviderSchema>;
export type QuotaWindow = z.infer<typeof quotaWindowSchema>;
export type AiProviderQuota = z.infer<typeof aiProviderQuotaSchema>;
export type EvidenceClassification = z.infer<typeof evidenceClassificationSchema>;
export type EvidenceVerificationStatus = z.infer<typeof evidenceVerificationStatusSchema>;
export type ResearchEvidence = z.infer<typeof researchEvidenceSchema>;
export type ResearchScores = z.infer<typeof researchScoresSchema>;
export type ResearchFinding = z.infer<typeof researchFindingSchema>;
export type MailboxConfirmation = z.infer<typeof mailboxConfirmationSchema>;
export type DnsMxCheck = z.infer<typeof dnsMxCheckSchema>;
