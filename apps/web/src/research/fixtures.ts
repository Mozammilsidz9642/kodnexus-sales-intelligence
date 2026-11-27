import {
  createDnsMxCheck,
  researchFindingSchema,
  type DnsMxCheck,
  type ResearchFinding,
} from '@kodnexus/shared';

type ResearchFixture = {
  title: string;
  finding: ResearchFinding;
  verification: DnsMxCheck;
};

export const researchFixtures: readonly [ResearchFixture, ...ResearchFixture[]] = [
  {
    title: 'Fixture A · Service operations',
    finding: researchFindingSchema.parse({
      leadId: '00000000-0000-4000-8000-000000000041',
      providerUsed: 'gemini',
      businessSummary: 'This fixture describes a sample service team that coordinates support requests.',
      detectedGaps: ['No direct mailbox confirmation is available.'],
      opportunityScore: 82,
      serviceFitScore: 74,
      confidenceScore: 67,
      contactQualityScore: 35,
      evidence: [
        { classification: 'confirmed_fact', claim: 'The fixture describes a ticket intake process.', source: 'Fixture service brief', verificationStatus: 'verified' },
        { classification: 'ai_inference', claim: 'A shared intake queue could reduce duplicate handoffs.', source: 'Fixture workflow notes', verificationStatus: 'unverified' },
        { classification: 'unverified', claim: 'The team may use two support tools.', source: 'Fixture survey excerpt', verificationStatus: 'unverified' },
        { classification: 'missing', claim: 'A direct mailbox could not be verified.', source: 'Fixture contact record', verificationStatus: 'missing' },
      ],
    }),
    verification: createDnsMxCheck(true),
  },
  {
    title: 'Fixture B · Reporting workflow',
    finding: researchFindingSchema.parse({
      leadId: '00000000-0000-4000-8000-000000000042',
      providerUsed: 'groq',
      businessSummary: 'This fixture describes a sample team that consolidates weekly reports.',
      detectedGaps: ['The reporting handoff frequency is unknown.'],
      opportunityScore: 65,
      serviceFitScore: 79,
      confidenceScore: 76,
      contactQualityScore: 88,
      evidence: [
        { classification: 'confirmed_fact', claim: 'Weekly reporting is part of the fixture workflow.', source: 'Fixture process brief', verificationStatus: 'verified' },
        { classification: 'missing', claim: 'The handoff frequency is unavailable.', source: 'Fixture reporting notes', verificationStatus: 'missing' },
      ],
    }),
    verification: createDnsMxCheck(true, {
      method: 'recipient_confirmation',
      source: 'Fixture recipient response',
      confirmedAt: '2026-11-28T10:00:00Z',
    }),
  },
];
