import {
  createEmailSnapshotHash,
  dealSchema,
  emailDraftSchema,
  emailQueueItemSchema,
  emailReplySchema,
  evaluatePreSendCompliance,
  followUpTaskSchema,
  meetingSchema,
  outreachLegalEligibilitySchema,
  replyClassificationSchema,
  suppressionEntrySchema,
  type PreSendBlockReason,
  type PreSendComplianceInput,
} from '@kodnexus/shared';
import { describe, expect, it } from 'vitest';

const leadId = '00000000-0000-4000-8000-000000000001';
const outreachId = '00000000-0000-4000-8000-000000000002';
const email = {
  senderEmail: 'sender@example.com',
  recipientEmail: 'Contact@Sales.Example.com',
  subject: 'Sample outreach',
  body: 'Sample content for a local test.',
  scheduledFor: '2026-11-29T10:00:00Z',
};

async function approvedInput(): Promise<PreSendComplianceInput> {
  return {
    draft: {
      ...email,
      stageAApproved: true,
      stageBApproved: true,
      approvedSnapshotHash: await createEmailSnapshotHash(email),
      status: 'queued',
    },
    legalEligibility: 'eligible',
    optedOut: false,
    doNotContact: false,
    archived: false,
    emergencyKillSwitch: false,
    dailySendCap: 10,
    sentTodayCount: 9,
    alreadySent: false,
    suppressionEntries: [],
  };
}

describe('pre-send compliance', () => {
  it('passes only the valid current snapshot and accepts a full queue item', async () => {
    const input = await approvedInput();
    const draft = emailQueueItemSchema.parse({ ...input.draft, leadId, sendKey: 'preview-1' });
    expect(await evaluatePreSendCompliance({ ...input, draft })).toEqual({ canSend: true, blockReasons: [] });
  });

  it.each([
    { flags: { legalEligibility: undefined }, reason: 'legal_eligibility_unknown' },
    { flags: { legalEligibility: 'unknown' }, reason: 'legal_eligibility_unknown' },
    { flags: { legalEligibility: 'ineligible' }, reason: 'legal_eligibility_ineligible' },
    { flags: { optedOut: true }, reason: 'lead_opted_out' },
    { flags: { doNotContact: true }, reason: 'lead_do_not_contact' },
    { flags: { archived: true }, reason: 'lead_archived' },
    { flags: { emergencyKillSwitch: true }, reason: 'emergency_kill_switch' },
    { flags: { sentTodayCount: 10 }, reason: 'daily_send_cap_reached' },
    { flags: { dailySendCap: 0, sentTodayCount: 0 }, reason: 'daily_send_cap_reached' },
    { flags: { alreadySent: true }, reason: 'duplicate_send' },
  ] satisfies { flags: Partial<PreSendComplianceInput>; reason: PreSendBlockReason }[])(
    'blocks independently for $reason (%j)',
    async ({ flags, reason }) => {
      const input = await approvedInput();
      expect(await evaluatePreSendCompliance({ ...input, ...flags })).toEqual({
        canSend: false,
        blockReasons: [reason],
      });
    },
  );

  it.each([' CONTACT@SALES.EXAMPLE.COM ', 'Sales.Example.Com', 'example.com'])(
    'suppresses the recipient by address, domain, or parent domain (%s)',
    async (emailOrDomain) => {
      const input = await approvedInput();
      expect(await evaluatePreSendCompliance({
        ...input,
        suppressionEntries: [{ emailOrDomain, reason: 'Opt-out', source: 'Fixture policy' }],
      })).toEqual({ canSend: false, blockReasons: ['recipient_suppressed'] });
    },
  );

  it('does not suppress unrelated domains that only share a suffix', async () => {
    const input = await approvedInput();
    expect(await evaluatePreSendCompliance({
      ...input,
      suppressionEntries: [{ emailOrDomain: 'ales.example.com', reason: 'Opt-out', source: 'Fixture' }],
    })).toEqual({ canSend: true, blockReasons: [] });
  });

  it.each([
    { fields: { stageAApproved: false }, reason: 'stage_a_not_approved' },
    { fields: { stageBApproved: false }, reason: 'stage_b_not_approved' },
    { fields: { approvedSnapshotHash: null }, reason: 'approved_snapshot_missing' },
    { fields: { senderEmail: 'other-sender@example.com' }, reason: 'approved_snapshot_mismatch' },
    { fields: { recipientEmail: 'other-recipient@example.com' }, reason: 'approved_snapshot_mismatch' },
    { fields: { subject: 'Changed subject' }, reason: 'approved_snapshot_mismatch' },
    { fields: { body: 'Changed body' }, reason: 'approved_snapshot_mismatch' },
    { fields: { scheduledFor: null }, reason: 'approved_snapshot_mismatch' },
  ])('blocks missing or stale approvals for $reason (%j)', async ({ fields, reason }) => {
    const input = await approvedInput();
    expect(await evaluatePreSendCompliance({ ...input, draft: { ...input.draft, ...fields } }))
      .toEqual({ canSend: false, blockReasons: [reason] });
  });

  it('reports simultaneous blocks in a stable order and fails closed on malformed inputs', async () => {
    const input = await approvedInput();
    expect(await evaluatePreSendCompliance({
      ...input, emergencyKillSwitch: true, legalEligibility: 'unknown', optedOut: true, alreadySent: true,
    })).toEqual({
      canSend: false,
      blockReasons: ['emergency_kill_switch', 'legal_eligibility_unknown', 'lead_opted_out', 'duplicate_send'],
    });
    expect(await evaluatePreSendCompliance({ ...input, sentTodayCount: -1 })).toEqual({
      canSend: false,
      blockReasons: ['invalid_compliance_input'],
    });
  });
});

describe('outreach and sales records', () => {
  it('defaults to unknown legal eligibility and an unapproved draft', () => {
    expect(outreachLegalEligibilitySchema.parse(undefined)).toBe('unknown');
    expect(emailDraftSchema.parse(email)).toMatchObject({
      stageAApproved: false, stageBApproved: false, approvedSnapshotHash: null, status: 'draft',
    });
    expect(suppressionEntrySchema.safeParse({ emailOrDomain: 'https://example.com', reason: 'Policy', source: 'Fixture' }).success).toBe(false);
  });

  it('accepts the specified reply classifications and validates tasks and meetings', () => {
    expect(replyClassificationSchema.options).toEqual([
      'Interested', 'Question', 'Not Interested', 'Unsubscribe', 'Out of Office', 'Bounce', 'Other',
    ]);
    expect(emailReplySchema.parse({ leadId, outreachId, classification: 'Unsubscribe', receivedAt: email.scheduledFor }))
      .toMatchObject({ handled: false });
    expect(followUpTaskSchema.parse({ leadId, title: 'Check in', dueDate: '2026-11-29' }).status).toBe('open');
    expect(meetingSchema.parse({
      leadId, title: 'Sample meeting', scheduledAt: email.scheduledFor, timezone: 'Europe/London',
    }).status).toBe('scheduled');
  });

  it('validates deal lifecycle statuses, currency, and nonnegative financials', () => {
    const deal = {
      leadId, clientName: 'Fixture client', projectTitle: 'Fixture project', currency: 'gbp',
      proposalStatus: 'accepted', negotiationStatus: 'agreed', outcome: 'won',
      collectedRevenue: 125.5, deliveryExpenses: 50,
    };
    expect(dealSchema.parse(deal)).toEqual({ ...deal, estimatedValue: null, currency: 'GBP' });
    expect(dealSchema.safeParse({ ...deal, deliveryExpenses: -1 }).success).toBe(false);
  });
});
