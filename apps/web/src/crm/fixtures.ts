import { assigneeCandidateSchema, leadAssignmentCriteriaSchema } from '@kodnexus/shared';
import type { CrmPreview, PreviewLead } from './model.js';

const sharedLead = {
  notes: [],
  tags: [],
  activity: [],
  leadApproval: null,
  emailApproval: null,
  draft: null,
} satisfies Partial<PreviewLead>;

const operations = leadAssignmentCriteriaSchema.parse({
  expertiseTags: ['Research'],
  industryTags: ['Manufacturing'],
  serviceTags: ['Integration'],
});

const mockMembers = [
  ['Preview Reviewer', 'Viewer', 'available', 0],
  ['Preview Specialist', 'Researcher', 'unavailable', 0],
  ['Preview Lead', 'Business Developer', 'available', 3],
  ['Preview Analyst', 'Researcher', 'available', 1],
  ['Preview Associate', 'Business Developer', 'available', 2],
] as const;

export const initialCrmPreview: CrmPreview = {
  leads: [
    {
      ...sharedLead,
      id: '00000000-0000-4000-8000-000000000051',
      name: 'Fixture A · Service operations',
      stage: 'Qualified',
      confirmedEmail: 'recipient@example.com',
      criteria: operations,
    },
    {
      ...sharedLead,
      id: '00000000-0000-4000-8000-000000000052',
      name: 'Fixture B · Reporting workflow',
      stage: 'Contact Pending',
      criteria: leadAssignmentCriteriaSchema.parse({
        expertiseTags: ['Research'],
        serviceTags: ['Reporting'],
      }),
    },
  ],
  members: mockMembers.map(([name, role, availabilityStatus, activeLeadCount], index) => ({
    name,
    ...assigneeCandidateSchema.parse({
      ...operations,
      id: `00000000-0000-4000-8000-00000000006${index}`,
      role,
      status: 'active',
      availabilityStatus,
      activeLeadCount,
      maxActiveLeads: 3,
    }),
  })),
};
