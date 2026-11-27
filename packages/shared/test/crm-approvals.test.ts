import {
  PIPELINE_STAGES,
  approvalRecordSchema,
  assigneeCandidateSchema,
  createEmailSnapshotHash,
  evaluateApprovalState,
  leadActivityEventSchema,
  leadNoteSchema,
  leadTagSchema,
  pipelineStageSchema,
  selectBestAssignee,
  type AssigneeCandidate,
} from '@kodnexus/shared';
import { describe, expect, it } from 'vitest';

const workspaceId = '00000000-0000-4000-8000-000000000001';
const leadId = '00000000-0000-4000-8000-000000000002';
const memberId = '00000000-0000-4000-8000-000000000003';
const decidedAt = '2026-11-28T10:00:00Z';
const later = '2026-11-28T10:05:00Z';

const email = {
  senderEmail: 'sender@example.com',
  recipientEmail: 'recipient@example.com',
  subject: 'Sample introduction',
  body: 'Sample approved text.',
  scheduledFor: '2026-11-29T10:00:00Z',
};

const leadApproval = { stage: 'lead_approval', decision: 'approved', decidedAt, invalidatedAt: null } as const;

function emailApproval(snapshotHash: string) {
  return { stage: 'email_approval', decision: 'approved', decidedAt: later, invalidatedAt: null, snapshotHash } as const;
}

describe('CRM record validation', () => {
  it('recognizes exactly the nineteen pipeline stages', () => {
    expect(PIPELINE_STAGES).toEqual([
      'Newly Discovered', 'Researched', 'Contact Pending', 'Qualified', 'Approved for Outreach',
      'Outreach Drafted', 'Email Approved', 'Contacted', 'Follow-up Due', 'Replied', 'Interested',
      'Meeting Scheduled', 'Proposal Sent', 'Negotiation', 'Won', 'Lost', 'Not Interested',
      'Do Not Contact', 'Archived',
    ]);
    for (const stage of PIPELINE_STAGES) expect(pipelineStageSchema.parse(stage)).toBe(stage);
    expect(pipelineStageSchema.safeParse('In Progress').success).toBe(false);
  });

  it('validates related notes, trimmed tags, and timeline events', () => {
    const note = { leadId, authorMemberId: memberId, body: 'Discussed project scope.', createdAt: decidedAt };
    expect(leadNoteSchema.parse(note)).toEqual(note);
    expect(leadNoteSchema.safeParse({ ...note, body: ' ' }).success).toBe(false);
    expect(leadTagSchema.parse({ leadId, tagLabel: ' Integration ' })).toEqual({ leadId, tagLabel: 'Integration' });
    expect(leadActivityEventSchema.parse({
      leadId, actorMemberId: null, eventType: 'discovery_completed', description: 'Lead captured', createdAt: decidedAt,
    }).actorMemberId).toBeNull();
  });
});

describe('lead assignment', () => {
  const criteria = { expertiseTags: ['Research'], industryTags: ['Manufacturing'], serviceTags: ['Integration'] };

  function candidate(id: number, override: Partial<AssigneeCandidate> = {}) {
    return assigneeCandidateSchema.parse({
      id: `00000000-0000-4000-8000-00000000000${id}`,
      role: 'Researcher',
      status: 'active',
      availabilityStatus: 'available',
      activeLeadCount: 2,
      maxActiveLeads: 5,
      ...override,
    });
  }

  it('filters inactive, unavailable, saturated, and Viewer candidates before ranking', () => {
    const equivalent = { ...criteria, activeLeadCount: 0 };
    const available = candidate(6, { expertiseTags: ['Research'] });
    const members = [
      candidate(1, { ...equivalent, role: 'Viewer' }),
      candidate(2, { ...equivalent, status: 'inactive' }),
      candidate(3, { ...equivalent, availabilityStatus: 'unavailable' }),
      candidate(4, { ...equivalent, availabilityStatus: 'busy' }),
      candidate(5, { ...equivalent, activeLeadCount: 5 }),
    ];
    expect(selectBestAssignee(members, criteria)).toBeUndefined();
    expect(selectBestAssignee([...members, available], criteria)).toBe(available);
  });

  it('prefers tag coverage before workload and breaks matching ties by active workload', () => {
    const busiest = candidate(1, { ...criteria, activeLeadCount: 4 });
    const narrower = candidate(2, { expertiseTags: ['Research', 'RESEARCH'], activeLeadCount: 0 });
    const best = candidate(3, {
      expertiseTags: ['research'],
      industryTags: ['manufacturing'],
      serviceTags: ['integration'],
      activeLeadCount: 2,
    });
    expect(selectBestAssignee([narrower, busiest, best], criteria)).toBe(best);
  });
});

describe('two-stage human approval', () => {
  it('requires Stage A before preparing outreach or accepting Stage B', async () => {
    const currentHash = await createEmailSnapshotHash(email);
    const input = {
      pipelineStage: 'Qualified', currentHash, emailApproval: emailApproval(currentHash),
    } as const;
    expect(evaluateApprovalState(input)).toMatchObject({
      isLeadApproved: false, canPrepareOutreach: false, canApproveEmail: false, isEmailApproved: false,
      invalidatedReason: 'lead_approval_required',
    });
    expect(evaluateApprovalState({ ...input, leadApproval })).toEqual({
      isLeadApproved: true, canPrepareOutreach: true, canApproveEmail: true, isEmailApproved: true,
      invalidatedReason: null,
    });
    expect(evaluateApprovalState({ ...input, leadApproval: { ...leadApproval, decision: 'revoked' } }).canPrepareOutreach)
      .toBe(false);
  });

  it.each([
    { pipelineStage: 'Archived' },
    { pipelineStage: 'Do Not Contact' },
    { pipelineStage: 'Qualified', archived: true },
  ] as const)('blocks both stages on an ineligible lead (%j)', async (lead) => {
    const currentHash = await createEmailSnapshotHash(email);
    expect(evaluateApprovalState({ ...lead, currentHash, leadApproval, emailApproval: emailApproval(currentHash) }))
      .toMatchObject({ canPrepareOutreach: false, isEmailApproved: false, invalidatedReason: 'lead_ineligible' });
  });

  it.each([
    { senderEmail: 'other-sender@example.com' },
    { recipientEmail: 'other-recipient@example.com' },
    { subject: 'Edited subject' },
    { body: 'Sample approved text. ' },
    { scheduledFor: '2026-11-29T11:00:00Z' },
    { scheduledFor: null },
  ])('invalidates Stage B when a critical field changes (%j)', async (change) => {
    const approvedSnapshotHash = await createEmailSnapshotHash(email);
    const currentHash = await createEmailSnapshotHash({ ...email, ...change });
    expect(currentHash).not.toBe(approvedSnapshotHash);
    expect(evaluateApprovalState({
      pipelineStage: 'Approved for Outreach',
      leadApproval,
      emailApproval: emailApproval(approvedSnapshotHash),
      currentHash,
    })).toMatchObject({
      canPrepareOutreach: true, isEmailApproved: false, invalidatedReason: 'email_snapshot_changed',
    });
  });

  it('does not revive a snapshot after its approval was explicitly invalidated', async () => {
    const currentHash = await createEmailSnapshotHash(email);
    const recorded = approvalRecordSchema.parse({
      workspaceId, entityType: 'lead', entityId: leadId, ...emailApproval(currentHash),
      decidedByMemberId: memberId, invalidatedAt: '2026-11-28T10:10:00Z',
    });
    expect(evaluateApprovalState({ pipelineStage: 'Qualified', leadApproval, emailApproval: recorded, currentHash }))
      .toMatchObject({ isEmailApproved: false, invalidatedReason: 'approval_invalidated' });
  });

  it('rejects an email approval that predates the current lead approval', async () => {
    const currentHash = await createEmailSnapshotHash(email);
    expect(evaluateApprovalState({
      pipelineStage: 'Qualified',
      leadApproval: { ...leadApproval, decidedAt: '2026-11-28T10:10:00Z' },
      emailApproval: emailApproval(currentHash),
      currentHash,
    })).toMatchObject({ isEmailApproved: false, invalidatedReason: 'email_approval_predates_lead_approval' });
  });
});
