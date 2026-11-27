import {
  canManageTeam,
  canWrite,
  emailSnapshotSchema,
  evaluateApprovalState,
  leadActivityEventSchema,
  leadNoteSchema,
  leadTagSchema,
  pipelineStageSchema,
  selectBestAssignee,
  snapshotHashSchema,
  type AssigneeCandidate,
  type EmailSnapshot,
  type EvaluateApprovalInput,
  type LeadActivityEvent,
  type LeadAssignmentCriteria,
  type LeadNote,
  type PipelineStage,
  type Role,
} from '@kodnexus/shared';

export type PreviewDraft = Omit<EmailSnapshot, 'scheduledFor'> & { scheduledFor: string };

export type PreviewLead = {
  id: string;
  name: string;
  stage: PipelineStage;
  confirmedEmail?: string;
  criteria: LeadAssignmentCriteria;
  assigneeId?: string;
  notes: (LeadNote & { actor: Role })[];
  tags: string[];
  activity: (LeadActivityEvent & { actor: Role })[];
  leadApproval: NonNullable<EvaluateApprovalInput['leadApproval']> | null;
  emailApproval: NonNullable<EvaluateApprovalInput['emailApproval']> | null;
  draft: PreviewDraft | null;
};

export type PreviewAssignee = AssigneeCandidate & { name: string };
export type CrmPreview = { leads: PreviewLead[]; members: PreviewAssignee[] };

export type CrmChange = { leadId: string } & (
  | { type: 'stage'; stage: PipelineStage }
  | { type: 'note'; body: string }
  | { type: 'addTag' | 'removeTag'; label: string }
  | { type: 'assign' | 'approveLead' | 'createDraft' }
  | { type: 'editDraft'; field: keyof PreviewDraft; value: string }
  | { type: 'approveEmail'; draft: PreviewDraft; hash: string }
);

export function isLeadEligible(lead: PreviewLead): boolean {
  return lead.stage !== 'Archived' && lead.stage !== 'Do Not Contact';
}

export function approvalStateForLead(
  lead: PreviewLead,
  hash = lead.emailApproval?.snapshotHash ?? null,
) {
  return evaluateApprovalState({
    pipelineStage: lead.stage,
    leadApproval: lead.leadApproval,
    emailApproval: lead.emailApproval,
    currentHash: hash,
  });
}

export function validateDraft(draft: PreviewDraft) {
  const scheduled = draft.scheduledFor === '' ? null : new Date(draft.scheduledFor);
  if (scheduled && !Number.isFinite(scheduled.getTime())) return null;
  const parsed = emailSnapshotSchema.safeParse({ ...draft, scheduledFor: scheduled?.toISOString() ?? null });
  return parsed.success ? parsed.data : null;
}

export function canSetStage(lead: PreviewLead, stage: PipelineStage): boolean {
  const state = approvalStateForLead(lead);
  if (stage === 'Approved for Outreach') return state.isLeadApproved;
  if (stage === 'Outreach Drafted') return state.canPrepareOutreach && lead.draft !== null;
  if (stage === 'Email Approved') return state.isEmailApproved;
  return true;
}

function updateLead(
  lead: PreviewLead,
  crm: CrmPreview,
  actor: Role,
  change: CrmChange,
  at: string,
): { lead: PreviewLead; summary: string; audit?: boolean } | { error: string } | null {
  switch (change.type) {
    case 'stage': {
      const result = pipelineStageSchema.safeParse(change.stage);
      if (!result.success || !canSetStage(lead, result.data)) return { error: 'This stage requires its corresponding approval or draft.' };
      if (lead.stage === result.data) return null;
      const next = { ...lead, stage: result.data };
      if (!isLeadEligible(next)) {
        if (next.leadApproval && !next.leadApproval.invalidatedAt) next.leadApproval = { ...next.leadApproval, invalidatedAt: at };
        if (next.emailApproval && !next.emailApproval.invalidatedAt) next.emailApproval = { ...next.emailApproval, invalidatedAt: at };
      }
      return { lead: next, summary: `Moved ${lead.name} to ${result.data}` };
    }
    case 'note': {
      const note = leadNoteSchema.safeParse({ leadId: lead.id, body: change.body, createdAt: at, authorMemberId: null });
      if (!note.success) return { error: 'Enter a note before saving.' };
      return { lead: { ...lead, notes: [{ ...note.data, actor }, ...lead.notes] }, summary: `Added a note to ${lead.name}` };
    }
    case 'addTag':
    case 'removeTag': {
      const tag = leadTagSchema.safeParse({ leadId: lead.id, tagLabel: change.label });
      if (!tag.success) return { error: 'Enter a tag before saving.' };
      const { tagLabel } = tag.data;
      const hasTag = lead.tags.some((label) => label.toLowerCase() === tagLabel.toLowerCase());
      if (change.type === 'addTag' && hasTag) return { error: 'This tag is already on the lead.' };
      if (change.type === 'removeTag' && !hasTag) return null;
      const tags = change.type === 'addTag'
        ? [...lead.tags, tagLabel]
        : lead.tags.filter((label) => label.toLowerCase() !== tagLabel.toLowerCase());
      return { lead: { ...lead, tags }, summary: `${change.type === 'addTag' ? 'Added' : 'Removed'} tag “${tagLabel}”` };
    }
    case 'assign': {
      const active = crm.leads.filter((item) => item.id !== lead.id && !['Archived', 'Do Not Contact', 'Won', 'Lost', 'Not Interested'].includes(item.stage));
      const candidates = crm.members.map((member) => ({
        ...member,
        activeLeadCount: member.activeLeadCount + active.filter((item) => item.assigneeId === member.id).length,
      }));
      const assignee = selectBestAssignee(candidates, {
        ...lead.criteria,
        expertiseTags: [...lead.criteria.expertiseTags, ...lead.tags],
      });
      if (!assignee) return { error: 'No available preview member has capacity.' };
      if (lead.assigneeId === assignee.id) return null;
      return {
        lead: { ...lead, assigneeId: assignee.id },
        summary: `Assigned ${lead.name} to ${assignee.name}`,
        audit: true,
      };
    }
    case 'approveLead':
      if (!canManageTeam(actor) || !isLeadEligible(lead)) return { error: 'Lead Approval requires an eligible lead and a Founder or Admin.' };
      if (approvalStateForLead(lead).isLeadApproved) return null;
      return {
        lead: { ...lead, leadApproval: { stage: 'lead_approval', decision: 'approved', decidedAt: at, invalidatedAt: null } },
        summary: `Approved ${lead.name} for outreach preparation`,
        audit: true,
      };
    case 'createDraft':
      if (!approvalStateForLead(lead).canPrepareOutreach) return { error: 'Approve the lead before preparing a draft.' };
      if (lead.draft) return null;
      return {
        lead: {
          ...lead,
          draft: {
            senderEmail: 'sender@example.com',
            recipientEmail: lead.confirmedEmail ?? '',
            subject: '',
            body: '',
            scheduledFor: '',
          },
        },
        summary: 'Created a local preview draft',
      };
    case 'editDraft': {
      if (!lead.draft || !approvalStateForLead(lead).canPrepareOutreach) return { error: 'Approve the lead before editing the draft.' };
      if (lead.draft[change.field] === change.value) return null;
      const invalidates = lead.emailApproval && !lead.emailApproval.invalidatedAt;
      const edited = { ...lead, draft: { ...lead.draft, [change.field]: change.value } };
      if (!invalidates || !lead.emailApproval) return { lead: edited, summary: '' };
      return {
        lead: {
          ...edited,
          stage: edited.stage === 'Email Approved' ? 'Outreach Drafted' : edited.stage,
          emailApproval: { ...lead.emailApproval, invalidatedAt: at },
        },
        summary: 'Invalidated Email Content Approval. Re-approval required.',
        audit: true,
      };
    }
    case 'approveEmail':
      if (!canManageTeam(actor) || lead.draft !== change.draft || !snapshotHashSchema.safeParse(change.hash).success
        || !approvalStateForLead(lead, change.hash).canApproveEmail) {
        return { error: 'Email Content Approval requires Lead Approval and the current complete draft.' };
      }
      if (approvalStateForLead(lead, change.hash).isEmailApproved) return null;
      return {
        lead: { ...lead, emailApproval: { stage: 'email_approval', decision: 'approved', decidedAt: at, snapshotHash: change.hash, invalidatedAt: null } },
        summary: `Approved email content for ${lead.name}`,
        audit: true,
      };
  }
}

export function applyCrmChange(crm: CrmPreview, actor: Role, change: CrmChange, at: string) {
  if (!canWrite(actor)) return { error: 'This role has read-only access here.' };
  const lead = crm.leads.find(({ id }) => id === change.leadId);
  if (!lead) return { error: 'Preview lead is unavailable.' };
  const result = updateLead(lead, crm, actor, change, at);
  if (!result || 'error' in result) return result;
  const { summary, audit } = result;
  const updated = summary
    ? {
        ...result.lead,
        activity: [{
          ...leadActivityEventSchema.parse({
            leadId: lead.id, actorMemberId: null, eventType: change.type, description: summary, createdAt: at,
          }),
          actor,
        }, ...lead.activity],
      }
    : result.lead;
  return {
    crm: { ...crm, leads: crm.leads.map((item) => item.id === updated.id ? updated : item) },
    summary,
    audit,
  };
}
