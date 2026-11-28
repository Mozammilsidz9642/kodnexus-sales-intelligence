import { z } from 'zod';
import { createEmailSnapshotHash, emailSnapshotSchema, snapshotHashSchema } from './crm-approvals.js';
import { normalizedDomainSchema } from './discovery-jobs.js';
import { workspaceSettingsSchema } from './schemas.js';

const text = z.string().trim().min(1);
const timestamp = z.iso.datetime({ offset: true });
const nullableMember = z.uuid().nullable().default(null);
const financialAmount = z.number().min(0).max(Number.MAX_SAFE_INTEGER);

export const outreachLegalEligibilitySchema = z.enum(['eligible', 'ineligible', 'unknown']).default('unknown');
export const outreachLeadFlagsSchema = z.strictObject({
  legalEligibility: outreachLegalEligibilitySchema,
  optedOut: z.boolean(),
  doNotContact: z.boolean(),
  archived: z.boolean(),
});

export const suppressionEntrySchema = z.strictObject({
  emailOrDomain: z.string().trim().toLowerCase().pipe(z.union([z.email(), normalizedDomainSchema])),
  reason: text,
  source: text,
});

export const EMAIL_QUEUE_STATUSES = [
  'draft', 'approved', 'queued', 'sending', 'sent', 'failed', 'blocked', 'cancelled',
] as const;
export const emailQueueStatusSchema = z.enum(EMAIL_QUEUE_STATUSES);

export const emailDraftSchema = emailSnapshotSchema.extend({
  stageAApproved: z.boolean().default(false),
  stageBApproved: z.boolean().default(false),
  approvedSnapshotHash: snapshotHashSchema.nullable().default(null),
  status: emailQueueStatusSchema.default('draft'),
});

export const emailQueueItemSchema = emailDraftSchema.extend({
  leadId: z.uuid(),
  contactId: z.uuid().nullable().default(null),
  sendKey: text.nullable().default(null),
  sentAt: timestamp.nullable().default(null),
  errorDetail: text.nullable().default(null),
});

export const REPLY_CLASSIFICATIONS = [
  'Interested', 'Question', 'Not Interested', 'Unsubscribe', 'Out of Office', 'Bounce', 'Other',
] as const;
export const replyClassificationSchema = z.enum(REPLY_CLASSIFICATIONS);
export const emailReplySchema = z.strictObject({
  leadId: z.uuid(),
  outreachId: z.uuid(),
  classification: replyClassificationSchema,
  bodyExcerpt: text.nullable().default(null),
  assignedToMemberId: nullableMember,
  handled: z.boolean().default(false),
  receivedAt: timestamp,
});

export const followUpTaskSchema = z.strictObject({
  leadId: z.uuid(),
  title: text,
  dueDate: z.iso.date(),
  assignedToMemberId: nullableMember,
  status: z.enum(['open', 'completed', 'cancelled']).default('open'),
});

export const meetingSchema = z.strictObject({
  leadId: z.uuid(),
  title: text,
  scheduledAt: timestamp,
  timezone: text,
  meetingUrl: z.string().trim().regex(/^https?:\/\/[^\s]+$/i)
    .pipe(z.url({ protocol: /^https?$/ })).nullable().default(null),
  assignedToMemberId: nullableMember,
  status: z.enum(['scheduled', 'completed', 'cancelled']).default('scheduled'),
  notes: text.nullable().default(null),
});

export const dealSchema = z.strictObject({
  leadId: z.uuid(),
  clientName: text,
  projectTitle: text,
  estimatedValue: financialAmount.nullable().default(null),
  currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/),
  proposalStatus: z.enum(['not_started', 'draft', 'sent', 'accepted', 'declined']).default('not_started'),
  negotiationStatus: z.enum(['not_started', 'in_progress', 'agreed', 'ended']).default('not_started'),
  outcome: z.enum(['open', 'won', 'lost']).default('open'),
  collectedRevenue: financialAmount.default(0),
  deliveryExpenses: financialAmount.default(0),
});

export const preSendComplianceSchema = outreachLeadFlagsSchema.extend({
  draft: z.union([emailQueueItemSchema, emailDraftSchema]),
  emergencyKillSwitch: workspaceSettingsSchema.shape.emergencyKillSwitch,
  dailySendCap: workspaceSettingsSchema.shape.dailySendCap,
  sentTodayCount: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  alreadySent: z.boolean(),
  suppressionEntries: z.array(suppressionEntrySchema),
});

export type PreSendComplianceInput = z.input<typeof preSendComplianceSchema>;
export type PreSendBlockReason =
  | 'invalid_compliance_input'
  | 'emergency_kill_switch'
  | 'legal_eligibility_unknown'
  | 'legal_eligibility_ineligible'
  | 'lead_opted_out'
  | 'lead_do_not_contact'
  | 'lead_archived'
  | 'recipient_suppressed'
  | 'stage_a_not_approved'
  | 'stage_b_not_approved'
  | 'approved_snapshot_missing'
  | 'approved_snapshot_mismatch'
  | 'snapshot_unavailable'
  | 'daily_send_cap_reached'
  | 'duplicate_send';

export type PreSendComplianceResult = {
  canSend: boolean;
  blockReasons: PreSendBlockReason[];
};

/** Evaluate authoritative dispatch inputs. Capacity reservation and the send claim happen separately. */
export async function evaluatePreSendCompliance(
  input: PreSendComplianceInput,
): Promise<PreSendComplianceResult> {
  const parsed = preSendComplianceSchema.safeParse(input);
  if (!parsed.success) return { canSend: false, blockReasons: ['invalid_compliance_input'] };

  const data = parsed.data;
  const {
    stageAApproved, stageBApproved, approvedSnapshotHash, senderEmail, recipientEmail,
    subject, body, scheduledFor,
  } = data.draft;
  const snapshot = { senderEmail, recipientEmail, subject, body, scheduledFor };
  const normalizedRecipient = recipientEmail.toLowerCase();
  const recipientDomain = normalizedDomainSchema.safeParse(normalizedRecipient.split('@').at(-1));
  if (!recipientDomain.success) return { canSend: false, blockReasons: ['invalid_compliance_input'] };

  const blockReasons: PreSendBlockReason[] = [];
  if (data.emergencyKillSwitch) blockReasons.push('emergency_kill_switch');
  if (data.legalEligibility === 'unknown') blockReasons.push('legal_eligibility_unknown');
  if (data.legalEligibility === 'ineligible') blockReasons.push('legal_eligibility_ineligible');
  if (data.optedOut) blockReasons.push('lead_opted_out');
  if (data.doNotContact) blockReasons.push('lead_do_not_contact');
  if (data.archived) blockReasons.push('lead_archived');
  if (data.suppressionEntries.some(({ emailOrDomain }) =>
    emailOrDomain === normalizedRecipient ||
    emailOrDomain === recipientDomain.data ||
    recipientDomain.data.endsWith(`.${emailOrDomain}`),
  )) {
    blockReasons.push('recipient_suppressed');
  }
  if (!stageAApproved) blockReasons.push('stage_a_not_approved');
  if (!stageBApproved) {
    blockReasons.push('stage_b_not_approved');
  } else if (approvedSnapshotHash === null) {
    blockReasons.push('approved_snapshot_missing');
  } else {
    try {
      if (await createEmailSnapshotHash(snapshot) !== approvedSnapshotHash) {
        blockReasons.push('approved_snapshot_mismatch');
      }
    } catch {
      blockReasons.push('snapshot_unavailable');
    }
  }
  if (data.sentTodayCount >= data.dailySendCap) blockReasons.push('daily_send_cap_reached');
  if (data.alreadySent) blockReasons.push('duplicate_send');

  return { canSend: blockReasons.length === 0, blockReasons };
}

export type OutreachLegalEligibility = z.infer<typeof outreachLegalEligibilitySchema>;
export type OutreachLeadFlags = z.infer<typeof outreachLeadFlagsSchema>;
export type SuppressionEntry = z.infer<typeof suppressionEntrySchema>;
export type EmailQueueStatus = z.infer<typeof emailQueueStatusSchema>;
export type EmailDraft = z.infer<typeof emailDraftSchema>;
export type EmailQueueItem = z.infer<typeof emailQueueItemSchema>;
export type ReplyClassification = z.infer<typeof replyClassificationSchema>;
export type EmailReply = z.infer<typeof emailReplySchema>;
export type FollowUpTask = z.infer<typeof followUpTaskSchema>;
export type Meeting = z.infer<typeof meetingSchema>;
export type Deal = z.infer<typeof dealSchema>;
