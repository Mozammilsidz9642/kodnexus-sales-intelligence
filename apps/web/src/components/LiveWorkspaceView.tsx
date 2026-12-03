import { canAssignRole, canChangeMember, canManageTeam, type WorkspaceSettings } from '@kodnexus/shared';
import { useState } from 'react';
import { CompanyCampaignsView } from '../company/CompanyCampaignsView.js';
import { canPlanCampaigns, type CompanyChange, type CompanyState } from '../company/model.js';
import { TeamView } from '../TeamView.js';
import { AdminPanel, AuditLog } from '../WorkspaceViews.js';
import type { View } from '../WorkspaceShell.js';
import { countActiveFounders, type Member } from '../workspace.js';
import type { WorkspaceSession } from './AuthWorkspaceGate.js';
import { useLiveData } from './live-workspace-data.js';
import { LiveWorkerStatus } from './LiveWorkerStatus.js';
import { LiveCrm, LiveDiscovery, LiveOutreach, LiveResearch } from './pipeline/LivePipelineViews.js';
import { LivePipelineOverview, WorkflowGuide } from './WorkflowGuide.js';
import { LiveLeadReview } from './pipeline/LiveLeadReview.js';
import { LiveEmailReview } from './pipeline/LiveEmailReview.js';
import type { ReviewQueue } from './pipeline/review-queues.js';

type FoundationData = {
  settings: WorkspaceSettings;
  members: (Member & { id: string; userId: string | null })[];
  audit: Parameters<typeof AuditLog>[0]['entries'];
};
function LoadStatus({ error, reload }: { error: string; reload: () => void }) {
  return error ? <><p role="alert">{error}</p><button type="button" className="button button-quiet" onClick={reload}>Retry</button></>
    : <p role="status">Loading workspace data…</p>;
}

function LiveCompany({ session }: { session: WorkspaceSession }) {
  const { data, error, busy, save, reload } = useLiveData<CompanyState & { profileUpdatedAt: string | null }>(session, 'company-intelligence');
  if (!data) return <><h1>Company &amp; Campaigns</h1><LoadStatus error={error} reload={reload} /></>;
  const company = data;

  function saveItem(resource: 'offerings' | 'icps' | 'campaigns', id: string, fields: unknown) {
    const exists = company[resource].some((item) => item.id === id);
    void save(exists ? 'PATCH' : 'POST', exists ? `${resource}/${id}` : resource, fields);
  }

  function changeCompany(change: CompanyChange) {
    const plansCampaign = change.type === 'saveIcp' || change.type === 'saveCampaign';
    if (!(plansCampaign ? canPlanCampaigns(session.actorRole) : canManageTeam(session.actorRole))) return;
    switch (change.type) {
      case 'saveProfile': void save('PUT', 'profile', change.fields); break;
      case 'approveProfile': void save('POST', 'profile/approve', { updatedAt: company.profileUpdatedAt }); break;
      case 'saveOffering': saveItem('offerings', change.id, change.fields); break;
      case 'saveIcp': saveItem('icps', change.id, change.fields); break;
      case 'saveCampaign': saveItem('campaigns', change.id, change.fields); break;
      case 'toggleOffering': {
        const offering = company.offerings.find(({ id }) => id === change.id);
        if (offering) {
          const { id, ...fields } = offering;
          saveItem('offerings', id, { ...fields, isActive: !fields.isActive });
        }
      }
    }
  }

  return <>
    <CompanyCampaignsView live company={company} role={session.actorRole} onChange={changeCompany} onSectionChange={reload} />
    {busy && <p role="status">Saving workspace data…</p>}
    {error && <p role="alert">{error}</p>}
  </>;
}

function LiveFoundation({ session }: { session: WorkspaceSession }) {
  const [section, setSection] = useState<'Team' | 'Audit Log' | 'Workspace Settings'>('Team');
  const [inviteNotice, setInviteNotice] = useState<{ message: string; failed: boolean }>();
  const { data, error, busy, save, reload } = useLiveData<FoundationData>(session, 'foundation');
  const role = session.actorRole;
  function reportInvite(result: unknown) {
    if (result && typeof result === 'object' && 'emailDelivery' in result && result.emailDelivery === 'requested') {
      setInviteNotice({ failed: false, message: 'Invitation email requested. Access starts after the teammate verifies their code.' });
      return;
    }
    const reason = result && typeof result === 'object' && 'emailDeliveryError' in result ? result.emailDeliveryError : null;
    const message = reason && typeof reason === 'object' && 'message' in reason && typeof reason.message === 'string'
      ? reason.message : 'The email could not be requested. Check Supabase Auth Logs before using Resend code.';
    setInviteNotice({ failed: true, message: `This invitation is pending. ${message}` });
  }

  return <>
    <div className="page-heading"><h1>Team &amp; Audit</h1></div>
    <nav className="company-sections" aria-label="Foundation sections">
      {(['Team', 'Audit Log', 'Workspace Settings'] as const).map((name) => (
        <button key={name} type="button" aria-current={section === name ? 'page' : undefined} onClick={() => {
          if (section !== name) { setSection(name); reload(); }
        }}>{name}</button>
      ))}
    </nav>
    {!data ? <LoadStatus error={error} reload={reload} /> : <>
      {section === 'Team' && <TeamView live role={role} members={data.members} onInvite={(fullName, email, inviteRole) => {
        if (busy || !canAssignRole(role, inviteRole)) return;
        setInviteNotice(undefined);
        void save('POST', 'invites', { fullName: fullName.trim() || undefined, email: email.trim(), role: inviteRole }, reportInvite);
      }} onResendInvite={(email) => {
        const member = data.members.find((item) => item.email === email && item.status === 'invited' && item.userId === null);
        if (busy || !member || !canAssignRole(role, member.role)) return;
        setInviteNotice(undefined);
        void save('POST', `invites/${member.id}/resend`, undefined, reportInvite);
      }} onChange={(email, next) => {
        const member = data.members.find((item) => item.email === email);
        if (busy || !member || !canChangeMember(role, member, next, countActiveFounders(data.members))) return;
        const action = !next ? 'Remove' : next.status === 'inactive' && member.status !== 'inactive' ? 'Deactivate' : null;
        if (action && !window.confirm(`${action} ${member.fullName}? They will lose workspace access.`)) return;
        void save(next ? 'PATCH' : 'DELETE', `members/${member.id}`, next ?? undefined);
      }} />}
      {section === 'Team' && inviteNotice && (
        <p className="access-notice" role={inviteNotice.failed ? 'alert' : 'status'}>{inviteNotice.message}</p>
      )}
      {section === 'Audit Log' && <AuditLog role={role} entries={data.audit} />}
      {section === 'Workspace Settings' && <AdminPanel role={role} settings={data.settings} onSave={(settings) => {
        if (canManageTeam(role)) void save('POST', 'settings', settings);
      }} />}
      {busy && <p role="status">Saving workspace data…</p>}
      {error && <p role="alert">{error}</p>}
    </>}
  </>;
}

export function LiveWorkspaceView({ view, session, workspaceName, onNavigate, onReview, reviewQueue }: {
  view: View; session: WorkspaceSession; workspaceName: string; onNavigate: (view: View) => void;
  onReview?: (queue: ReviewQueue) => void; reviewQueue?: ReviewQueue;
}) {
  const [showWorkers, setShowWorkers] = useState(true);
  if (view === 'Overview') return <>
    <div className="page-heading"><h1>{workspaceName}</h1><p>Your workspace is ready.</p></div>
    <LivePipelineOverview session={session} onNavigate={onNavigate} onReview={onReview ?? ((queue) =>
      onNavigate(queue === 'Drafts Awaiting Stage B' ? 'Email Review' : 'Lead Review'))} />
    <section className="panel workspace-access"><div className="panel-heading"><h2>Workspace access</h2></div>
      <p>Signed in as {session.actorRole}.</p>
    </section>
    <section className="panel" id="live-worker-status" aria-label="Worker status">
      <div className="panel-heading"><h2>Worker status</h2>
        <button type="button" className="button button-quiet" aria-expanded={showWorkers} onClick={() => setShowWorkers(!showWorkers)}>
          {showWorkers ? 'Hide schedules' : 'Show schedules'}
        </button>
      </div>
      {showWorkers && <LiveWorkerStatus session={session} />}
    </section>
  </>;

  const addLead = () => onNavigate('Lead Discovery');
  const content = {
    'Company & Campaigns': <LiveCompany session={session} />,
    'Team & Audit': <LiveFoundation session={session} />,
    'Lead Discovery': <LiveDiscovery session={session} onManageCampaigns={() => onNavigate('Company & Campaigns')} />,
    Research: <LiveResearch session={session} onAddLead={addLead} />,
    CRM: <LiveCrm session={session} onAddLead={addLead} onDrafts={() => onNavigate('Outreach & Sales')} />,
    'Lead Review': <LiveLeadReview session={session} initialQueue={reviewQueue === 'Drafts Awaiting Stage B' ? undefined : reviewQueue}
      onCompliance={() => onNavigate('Outreach & Sales')} />,
    'Email Review': <LiveEmailReview session={session} awaitingOnly={reviewQueue === 'Drafts Awaiting Stage B'} />,
    'Outreach & Sales': <LiveOutreach session={session} onAddLead={addLead} />,
  };
  if (!(view in content)) return null;
  return <><WorkflowGuide view={view} />{content[view as keyof typeof content]}</>;
}
