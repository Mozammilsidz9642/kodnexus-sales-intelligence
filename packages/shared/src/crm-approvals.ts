import { z } from 'zod';
import { canWrite } from './roles.js';
import { memberStatusSchema, roleSchema } from './schemas.js';

const text = z.string().trim().min(1);
const tagList = z.array(text).default([]);
const timestamp = z.iso.datetime({ offset: true });
const workload = z.number().int().min(0).max(2_147_483_647);

export const PIPELINE_STAGES = [
  'Newly Discovered',
  'Researched',
  'Contact Pending',
  'Qualified',
  'Approved for Outreach',
  'Outreach Drafted',
  'Email Approved',
  'Contacted',
  'Follow-up Due',
  'Replied',
  'Interested',
  'Meeting Scheduled',
  'Proposal Sent',
  'Negotiation',
  'Won',
  'Lost',
  'Not Interested',
  'Do Not Contact',
  'Archived',
] as const;

export const pipelineStageSchema = z.enum(PIPELINE_STAGES);
export const leadNoteSchema = z.strictObject({
  leadId: z.uuid(),
  authorMemberId: z.uuid().nullable(),
  body: text,
  createdAt: timestamp,
});

export const leadTagSchema = z.strictObject({
  leadId: z.uuid(),
  tagLabel: text,
});

export const leadActivityEventSchema = z.strictObject({
  leadId: z.uuid(),
  actorMemberId: z.uuid().nullable(),
  eventType: text,
  description: text,
  createdAt: timestamp,
});

export const assigneeCandidateSchema = z.strictObject({
  id: z.uuid(),
  role: roleSchema,
  status: memberStatusSchema,
  availabilityStatus: z.enum(['available', 'busy', 'unavailable']),
  activeLeadCount: workload,
  maxActiveLeads: workload,
  expertiseTags: tagList,
  industryTags: tagList,
  serviceTags: tagList,
});

export const leadAssignmentCriteriaSchema = z.strictObject({
  expertiseTags: tagList,
  industryTags: tagList,
  serviceTags: tagList,
});

export type AssigneeCandidate = z.infer<typeof assigneeCandidateSchema>;
export type LeadAssignmentCriteria = z.infer<typeof leadAssignmentCriteriaSchema>;

const assignmentTagFields = ['expertiseTags', 'industryTags', 'serviceTags'] as const;

function tagKeys(tags: readonly string[] = []): Set<string> {
  return new Set(tags.map((tag) => tag.trim().toLowerCase()).filter(Boolean));
}

/** Rank candidates in the lead's workspace by tag matches, workload, then stable ID. */
export function selectBestAssignee<T extends AssigneeCandidate>(
  candidates: readonly T[],
  criteria: Partial<LeadAssignmentCriteria>,
): T | undefined {
  const targetTags = assignmentTagFields.map((field) => tagKeys(criteria[field]));
  return candidates
    .filter(
      (member) =>
        member.status === 'active' &&
        canWrite(member.role) &&
        member.availabilityStatus === 'available' &&
        member.activeLeadCount < member.maxActiveLeads,
    )
    .map((member) => ({
      member,
      matches: assignmentTagFields.reduce((count, field, index) => {
        const wanted = targetTags[index];
        return count + [...tagKeys(member[field])].filter((key) => wanted?.has(key)).length;
      }, 0),
    }))
    .sort(
      (a, b) =>
        b.matches - a.matches ||
        a.member.activeLeadCount - b.member.activeLeadCount ||
        a.member.id.localeCompare(b.member.id),
    )[0]?.member;
}

export const APPROVAL_STAGES = ['lead_approval', 'email_approval'] as const;
export const APPROVAL_DECISIONS = ['approved', 'rejected', 'revoked'] as const;
export const approvalStageSchema = z.enum(APPROVAL_STAGES);
export const approvalDecisionSchema = z.enum(APPROVAL_DECISIONS);
export const snapshotHashSchema = z.string().regex(/^[0-9a-f]{64}$/);

export const approvalRecordSchema = z.strictObject({
  workspaceId: z.uuid(),
  entityType: z.literal('lead'),
  entityId: z.uuid(),
  stage: approvalStageSchema,
  decision: approvalDecisionSchema,
  snapshotHash: snapshotHashSchema,
  decidedByMemberId: z.uuid().nullable(),
  decidedAt: timestamp,
  invalidatedAt: timestamp.nullable().default(null),
});

const emailContent = z.string().refine((value) => value.trim().length > 0);
export const emailSnapshotSchema = z.strictObject({
  senderEmail: z.email(),
  recipientEmail: z.email(),
  subject: emailContent,
  body: emailContent,
  scheduledFor: timestamp.nullable().default(null),
});

/** Hash the exact delivery fields in a fixed order without rewriting their contents. */
export async function createEmailSnapshotHash(
  input: z.input<typeof emailSnapshotSchema>,
): Promise<string> {
  const { senderEmail, recipientEmail, subject, body, scheduledFor } = emailSnapshotSchema.parse(input);
  const serialized = JSON.stringify([senderEmail, recipientEmail, subject, body, scheduledFor]);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(serialized));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

type DecisionState = Pick<ApprovalRecord, 'stage' | 'decision' | 'decidedAt' | 'invalidatedAt'>;
type EmailDecisionState = DecisionState & Pick<ApprovalRecord, 'snapshotHash'>;

export type EvaluateApprovalInput = {
  pipelineStage: PipelineStage;
  archived?: boolean;
  leadApproval?: DecisionState | null;
  emailApproval?: EmailDecisionState | null;
  currentHash?: string | null;
};

export type ApprovalState = {
  isLeadApproved: boolean;
  canPrepareOutreach: boolean;
  canApproveEmail: boolean;
  isEmailApproved: boolean;
  invalidatedReason: 'lead_ineligible' | 'lead_approval_required' | 'email_approval_predates_lead_approval'
    | 'approval_invalidated'
    | 'email_snapshot_missing' | 'email_snapshot_changed' | null;
};

/** Pass the latest decision for each stage, scoped to the lead and reviewed email by the caller. */
export function evaluateApprovalState({
  pipelineStage,
  archived,
  leadApproval,
  emailApproval,
  currentHash,
}: EvaluateApprovalInput): ApprovalState {
  const leadEligible =
    !archived && pipelineStage !== 'Archived' && pipelineStage !== 'Do Not Contact';
  const isLeadApproved =
    leadEligible &&
    leadApproval?.stage === 'lead_approval' &&
    leadApproval.decision === 'approved' &&
    leadApproval.invalidatedAt === null;
  const hasCurrentSnapshot = snapshotHashSchema.safeParse(currentHash).success;
  const hasEmailApproval =
    emailApproval?.stage === 'email_approval' && emailApproval.decision === 'approved';

  let invalidatedReason: ApprovalState['invalidatedReason'] = null;
  if (hasEmailApproval) {
    if (!leadEligible) invalidatedReason = 'lead_ineligible';
    else if (!isLeadApproved) invalidatedReason = 'lead_approval_required';
    else if (!(Date.parse(emailApproval.decidedAt) >= Date.parse(leadApproval.decidedAt))) {
      invalidatedReason = 'email_approval_predates_lead_approval';
    }
    else if (emailApproval.invalidatedAt !== null) invalidatedReason = 'approval_invalidated';
    else if (!hasCurrentSnapshot) invalidatedReason = 'email_snapshot_missing';
    else if (currentHash !== emailApproval.snapshotHash) invalidatedReason = 'email_snapshot_changed';
  }

  return {
    isLeadApproved,
    canPrepareOutreach: isLeadApproved,
    canApproveEmail: isLeadApproved && hasCurrentSnapshot,
    isEmailApproved: hasEmailApproval && invalidatedReason === null,
    invalidatedReason,
  };
}

export type PipelineStage = z.infer<typeof pipelineStageSchema>;
export type LeadNote = z.infer<typeof leadNoteSchema>;
export type LeadTag = z.infer<typeof leadTagSchema>;
export type LeadActivityEvent = z.infer<typeof leadActivityEventSchema>;
export type ApprovalStage = z.infer<typeof approvalStageSchema>;
export type ApprovalDecision = z.infer<typeof approvalDecisionSchema>;
export type ApprovalRecord = z.infer<typeof approvalRecordSchema>;
export type EmailSnapshot = z.infer<typeof emailSnapshotSchema>;
