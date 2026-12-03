import { rowsFor, type PipelineRow, type Rows } from './PipelineForm.js';

export const leadQueues = ['Ready for Stage A', 'Contact Pending', 'Needs Review', 'Disqualified'] as const;
export type LeadQueue = (typeof leadQueues)[number];
export type ReviewQueue = LeadQueue | 'Drafts Awaiting Stage B';

export function leadQueue(lead: PipelineRow, research: PipelineRow | undefined, approvals: PipelineRow[]): LeadQueue {
  const rejected = approvals.find((item) => item.entity_id === lead.id && item.stage === 'lead_approval')?.decision === 'rejected';
  if (rejected || lead.archived || lead.opted_out || ['Archived', 'Do Not Contact', 'Lost', 'Not Interested'].includes(String(lead.pipeline_stage)) ||
    research?.qualification_status === 'below_threshold') return 'Disqualified';
  if (lead.pipeline_stage === 'Contact Pending') return 'Contact Pending';
  if (research?.qualification_status === 'qualified' && !lead.lead_approved) return 'Ready for Stage A';
  return 'Needs Review';
}

export function awaitingStageB(row: PipelineRow, data: Rows) {
  const latest = rowsFor(data, 'approvals').find((approval) => approval.draft_id === row.id && approval.stage === 'email_approval');
  return row.status === 'draft' && row.email_approved !== true &&
    (latest?.decision !== 'rejected' || latest.snapshot_hash !== row.content_hash || Boolean(latest.invalidated_at));
}
