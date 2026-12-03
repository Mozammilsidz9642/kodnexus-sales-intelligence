import { rowsFor, type PipelineRow, type Rows } from './PipelineForm.js';

export const leadQueues = ['Ready for Stage A', 'Contact Pending', 'Needs Review', 'Below Threshold / Disqualified', 'All Leads'] as const;
export type LeadQueue = (typeof leadQueues)[number];
export type ReviewQueue = LeadQueue | 'Drafts Awaiting Stage B';

export function leadQueue(lead: PipelineRow, research: PipelineRow | undefined, approvals: PipelineRow[],
  contacts: PipelineRow[], reviews: PipelineRow[] = []): Exclude<LeadQueue, 'All Leads'> {
  const latest = approvals.find((item) => item.entity_id === lead.id && item.stage === 'lead_approval');
  const rejected = latest?.decision === 'rejected' && !latest.invalidated_at;
  if (rejected || lead.archived || lead.opted_out || ['Archived', 'Do Not Contact', 'Lost', 'Not Interested'].includes(String(lead.pipeline_stage)) ||
    research?.qualification_status === 'below_threshold') return 'Below Threshold / Disqualified';
  const recipients = contacts.filter((contact) => contact.lead_id === lead.id && typeof contact.email === 'string' && contact.email.trim());
  if (lead.pipeline_stage === 'Contact Pending' || (research && (!research.verified_website_url || recipients.length === 0))) return 'Contact Pending';
  const hasClearance = recipients.some((contact) => contact.recipientCompliance === 'Cleared by reviewer' ||
    (contact.recipientCompliance === undefined && reviews.some((review) => review.contact_id === contact.id &&
      review.reviewed_by && (review.basis === 'consent' || review.basis === 'legitimate_interests') &&
      contact.source_ref && review.source_ref === contact.source_ref && review.email === String(contact.email).trim().toLowerCase())));
  if (research?.qualification_status === 'qualified' && lead.reviewStatus !== 'Needs Review' &&
    !lead.lead_approved && hasClearance) return 'Ready for Stage A';
  return 'Needs Review';
}

export function awaitingStageB(row: PipelineRow, data: Rows) {
  const latest = rowsFor(data, 'approvals').find((approval) => approval.draft_id === row.id && approval.stage === 'email_approval');
  return row.status === 'draft' && row.email_approved !== true &&
    (latest?.decision !== 'rejected' || latest.snapshot_hash !== row.content_hash || Boolean(latest.invalidated_at));
}
