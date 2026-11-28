import {
  dealSchema,
  emailDraftSchema,
  emailReplySchema,
  followUpTaskSchema,
  meetingSchema,
  type EmailDraft,
  type EmailSnapshot,
  type OutreachLeadFlags,
} from '@kodnexus/shared';
import type { OutreachPreview } from './model.js';

export const fixtureLeadId = '00000000-0000-4000-8000-000000000071';
const fixtureOutreachId = '00000000-0000-4000-8000-000000000072';
const recipientEmail = 'reply@example.com';
const snapshot: EmailSnapshot = {
  senderEmail: 'sender@example.com',
  recipientEmail,
  subject: 'Fixture workflow follow-up',
  body: 'Sample message used to check the outreach workflow.',
  scheduledFor: null,
};

type DraftFixture = {
  id: string;
  title: string;
  draft: EmailDraft;
  approvedSnapshot: EmailSnapshot | null;
  flags: OutreachLeadFlags;
  alreadySent: boolean;
};

const eligibleFlags: OutreachLeadFlags = {
  legalEligibility: 'eligible',
  optedOut: false,
  doNotContact: false,
  archived: false,
};
const approved = emailDraftSchema.parse({
  ...snapshot, stageAApproved: true, stageBApproved: true, status: 'queued',
});

export const previewDrafts: readonly [DraftFixture, ...DraftFixture[]] = [
  {
    id: 'pending',
    title: 'Fixture A · Awaiting approvals',
    draft: emailDraftSchema.parse(snapshot),
    approvedSnapshot: null,
    flags: { ...eligibleFlags, legalEligibility: 'unknown' },
    alreadySent: false,
  },
  {
    id: 'stale',
    title: 'Fixture B · Edited after approval',
    draft: { ...approved, subject: 'Edited fixture subject' },
    approvedSnapshot: snapshot,
    flags: eligibleFlags,
    alreadySent: false,
  },
  {
    id: 'approved',
    title: 'Fixture C · Approved snapshot',
    draft: approved,
    approvedSnapshot: snapshot,
    flags: eligibleFlags,
    alreadySent: false,
  },
  {
    id: 'duplicate',
    title: 'Fixture D · Duplicate dispatch',
    draft: { ...approved, status: 'sent' },
    approvedSnapshot: snapshot,
    flags: eligibleFlags,
    alreadySent: true,
  },
];

export const initialOutreachPreview: OutreachPreview = {
  replies: [
    {
      ...emailReplySchema.parse({
        leadId: fixtureLeadId, outreachId: fixtureOutreachId, classification: 'Other',
        bodyExcerpt: 'Please remove this example address from the preview outreach list.',
        receivedAt: '2026-11-28T09:00:00Z',
      }),
      id: '00000000-0000-4000-8000-000000000073',
      senderEmail: recipientEmail,
    },
  ],
  suppressionEntries: [],
  optedOutRecipients: [],
  tasks: [
    followUpTaskSchema.parse({ leadId: fixtureLeadId, title: 'Review fixture response', dueDate: '2026-11-30' }),
  ],
  meetings: [
    meetingSchema.parse({
      leadId: fixtureLeadId, title: 'Fixture workflow review', scheduledAt: '2026-11-30T10:00:00Z', timezone: 'UTC',
    }),
  ],
  deal: dealSchema.parse({
    leadId: fixtureLeadId,
    clientName: 'Fixture client',
    projectTitle: 'Preview integration',
    estimatedValue: 2500,
    currency: 'GBP',
    proposalStatus: 'draft',
  }),
};
