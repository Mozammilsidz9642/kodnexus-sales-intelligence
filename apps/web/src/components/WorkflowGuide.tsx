import { ArrowRight, Building2, ClipboardCheck, FileSearch, ListChecks, MailCheck, ScanSearch } from 'lucide-react';
import type { View } from '../WorkspaceShell.js';
import type { WorkspaceSession } from './AuthWorkspaceGate.js';
import { useLiveData } from './live-workspace-data.js';
import { rowsFor, type Rows } from './pipeline/PipelineForm.js';

const guides: Partial<Record<View, string>> = {
  'Company & Campaigns': 'Define what you sell and who you want to reach. Save your company profile, link an offering and an ideal customer profile (ICP) to a campaign, then activate it.',
  'Lead Discovery': 'Queue an active campaign to find companies from its enabled sources. Review the resulting leads and keep companies without a verified contact in Contact Pending.',
  Research: 'Queue eligible leads for AI research. Check what the evidence actually supports and review contact provenance before handing a lead to CRM.',
  CRM: 'Review the lead’s fit and supporting evidence. A Founder or Admin grants Stage A before drafting and can review the final draft and recipient for Stage B.',
  'Outreach & Sales': 'Check recipient eligibility and suppression, then review the exact draft before Stage B. Queue only approved drafts. Automatic live sending is disabled.',
  'Team & Audit': 'Give teammates the access they need for their work. Founders and Admins manage invitations and review audit history. Only Founders can assign the Founder role.',
};

export function WorkflowGuide({ view }: { view: View }) {
  return <aside className="workflow-guide" aria-label="Workflow Guide">
    <ListChecks size={20} aria-hidden="true" />
    <div><strong>Workflow Guide</strong><p>{guides[view]}</p></div>
  </aside>;
}

export function LivePipelineOverview({ session, onNavigate }: {
  session: WorkspaceSession; onNavigate: (view: View) => void;
}) {
  const discovery = useLiveData<Rows>(session, 'discovery');
  const research = useLiveData<Rows>(session, 'research');
  const outreach = useLiveData<Rows>(session, 'outreach');
  const resources = [discovery, research, outreach];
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

  return <section className="panel workflow-overview" aria-label="Pipeline workflow">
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
  </section>;
}
