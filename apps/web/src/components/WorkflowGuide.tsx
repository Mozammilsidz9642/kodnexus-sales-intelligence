import { ArrowRight, Building2, ClipboardCheck, FileSearch, ListChecks, MailCheck, ScanSearch } from 'lucide-react';
import type { View } from '../WorkspaceShell.js';
import type { WorkspaceSession } from './AuthWorkspaceGate.js';
import { useLiveData } from './live-workspace-data.js';
import { rowsFor, type Rows } from './pipeline/PipelineForm.js';
import { awaitingStageB, leadQueue, type ReviewQueue } from './pipeline/review-queues.js';

const guides: Partial<Record<View, string>> = {
  'Company & Campaigns': 'Define what you sell and who you want to reach. Save your company profile, link an offering and an ideal customer profile (ICP) to a campaign, then activate it.',
  'Lead Discovery': 'Queue an active campaign to find companies from its enabled sources. Review the resulting leads and keep companies without a verified contact in Contact Pending.',
  Research: 'Queue eligible leads for AI research. Check what the evidence actually supports and review contact provenance before handing a lead to CRM.',
  CRM: 'Review the lead’s fit and supporting evidence. A Founder or Admin grants Stage A before drafting and can review the final draft and recipient for Stage B.',
  'Outreach & Sales': 'Check recipient eligibility and suppression, then review the exact draft before Stage B. Queue only approved drafts. Automatic live sending is disabled.',
  'Team & Audit': 'Give teammates the access they need for their work. Founders and Admins manage invitations and review audit history. Only Founders can assign the Founder role.',
  'Lead Review': 'Review company fit, source evidence, and recipient status. Founders and Admins make the Stage A decision.',
  'Email Review': 'Review and approve the exact recipient and message at Stage B. Queueing records a request for delivery. Automatic live sending is disabled.',
};

export function WorkflowGuide({ view }: { view: View }) {
  return <aside className="workflow-guide" aria-label="Workflow Guide">
    <ListChecks size={20} aria-hidden="true" />
    <div><strong>Workflow Guide</strong><p>{guides[view]}</p></div>
  </aside>;
}

export function LivePipelineOverview({ session, onNavigate, onReview }: {
  session: WorkspaceSession; onNavigate: (view: View) => void; onReview: (queue: ReviewQueue) => void;
}) {
  const discovery = useLiveData<Rows>(session, 'discovery');
  const research = useLiveData<Rows>(session, 'research');
  const outreach = useLiveData<Rows>(session, 'outreach');
  const resources = [discovery, research, outreach];
  const leadCount = (queue: ReviewQueue) => research.data && outreach.data && rowsFor(research.data, 'leads').filter((lead) =>
    leadQueue(lead, rowsFor(research.data!, 'research').find((item) => item.lead_id === lead.id),
      rowsFor(outreach.data!, 'approvals'), rowsFor(outreach.data!, 'contacts'), rowsFor(outreach.data!, 'recipientReviews')) === queue).length;
  const failed = discovery.data && research.data && outreach.data && [
    ...rowsFor(discovery.data, 'jobs'), ...rowsFor(research.data, 'jobs'), ...rowsFor(outreach.data, 'draftJobs'),
    ...rowsFor(outreach.data, 'deliveries'),
  ].filter((job) => ['failed', 'needs_review'].includes(String(job.status ?? job.delivery_status))).length;
  const replies = outreach.data && (rowsFor(outreach.data, 'replies').filter((reply) => reply.handled !== true).length
    + rowsFor(outreach.data, 'tasks').filter((task) => !['completed', 'cancelled'].includes(String(task.status).toLowerCase())).length);
  const actions = [
    { label: 'Awaiting Stage A', count: leadCount('Ready for Stage A'), open: () => onReview('Ready for Stage A') },
    { label: 'Drafts Awaiting Stage B', count: outreach.data && rowsFor(outreach.data, 'drafts').filter((draft) => awaitingStageB(draft, outreach.data!)).length,
      open: () => onReview('Drafts Awaiting Stage B') },
    { label: 'Contact Pending', count: leadCount('Contact Pending'), open: () => onReview('Contact Pending') },
    { label: 'Exceptions / Failed Jobs', count: failed, open: () => document.getElementById('live-worker-status')?.scrollIntoView?.({ block: 'start' }) },
    { label: 'Replies / Follow-ups', count: replies, open: () => onNavigate('Outreach & Sales') },
  ];
  const steps = [
    { title: 'Company & Campaigns', view: 'Company & Campaigns', icon: Building2, resource: discovery, label: 'Active campaigns',
      count: discovery.data && rowsFor(discovery.data, 'campaigns').filter((row) => row.status === 'Active' && !row.is_paused_manually).length },
    { title: 'Lead Discovery', view: 'Lead Discovery', icon: ScanSearch, resource: discovery, label: 'Leads in discovery',
      count: discovery.data && rowsFor(discovery.data, 'leads').length },
    { title: 'AI Research', view: 'Research', icon: FileSearch, resource: research, label: 'Leads with saved AI research',
      count: research.data && new Set(rowsFor(research.data, 'research').map((row) => row.lead_id)).size },
    { title: 'Review & Approvals (Stage A/B)', view: 'CRM', icon: ClipboardCheck, resource: outreach, label: 'Drafts awaiting Stage B',
      count: outreach.data && rowsFor(outreach.data, 'drafts').filter((row) => row.status === 'draft' && row.email_approved !== true).length },
    { title: 'Outreach & CRM', view: 'Outreach & Sales', icon: MailCheck, resource: outreach, label: 'Sent drafts / Replies',
      count: outreach.data && `${rowsFor(outreach.data, 'drafts').filter((row) => row.status === 'sent').length} / ${rowsFor(outreach.data, 'replies').length}` },
  ] as const;

  return <><section className="panel workflow-overview" aria-label="Action Center">
    <div className="workflow-heading"><div><h2>Action Center</h2><p>Review the latest 100 records per list.</p></div>
      <button type="button" className="button button-quiet" onClick={() => resources.forEach(({ reload }) => reload())}>Refresh action counts</button>
    </div>
    <ol className="workflow-path" aria-label="Four-step workflow">
      <li><button type="button" onClick={() => onNavigate('Company & Campaigns')}>Set up your campaign</button></li>
      <li><a href="#live-worker-status">Check background work</a></li>
      <li><button type="button" onClick={() => onReview('Ready for Stage A')}>Review leads</button></li>
      <li><button type="button" onClick={() => onReview('Drafts Awaiting Stage B')}>Review emails</button></li>
    </ol>
    <ol className="workflow-steps">{actions.map(({ label, count, open }) => <li className="action-item" key={label}>
      <button type="button" onClick={open}><strong>{label}</strong><ArrowRight size={15} aria-hidden="true" /></button>
      <p>{count ?? (resources.some((resource) => resource.error) ? 'Unavailable' : 'Loading…')}</p>
    </li>)}</ol>
  </section><details><summary>Detailed pipeline workflow</summary><section className="panel workflow-overview" aria-label="Pipeline workflow">
    <div className="workflow-heading">
      <div><h2>Pipeline workflow</h2><p>Counts use the current records visible to your role, up to 100 per list.</p></div>
      <button type="button" className="button button-quiet" onClick={() => resources.forEach(({ reload }) => reload())}>Refresh counts</button>
    </div>
    <ol className="workflow-steps">
      {steps.map(({ title, view, icon: Icon, resource, label, count }, index) => (
        <li key={title} className="workflow-step">
          <button type="button" onClick={() => onNavigate(view)}>
            <span className="workflow-step-kicker"><Icon size={18} aria-hidden="true" /> Step {index + 1}<ArrowRight size={15} aria-hidden="true" /></span>
            <strong>{title}</strong>
          </button>
          <p><strong>{count ?? (resource.error ? 'Unavailable' : 'Loading…')}</strong><span>{label}</span></p>
        </li>
      ))}
    </ol>
  </section></details></>;
}
