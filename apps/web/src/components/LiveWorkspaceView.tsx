import { type WorkspaceSettings } from '@kodnexus/shared';
import { useState } from 'react';
import { CompanyCampaignsView } from '../company/CompanyCampaignsView.js';
import type { CompanyChange, CompanyState } from '../company/model.js';
import { TeamView } from '../TeamView.js';
import { AdminPanel, AuditLog } from '../WorkspaceViews.js';
import type { View } from '../WorkspaceShell.js';
import type { Member } from '../workspace.js';
import type { WorkspaceSession } from './AuthWorkspaceGate.js';
import { useLiveData } from './live-workspace-data.js';
import { LiveWorkerStatus } from './LiveWorkerStatus.js';
import { LiveCrm, LiveDiscovery, LiveOutreach, LiveResearch } from './pipeline/LivePipelineViews.js';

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
    <CompanyCampaignsView company={company} role={session.actorRole} onChange={changeCompany} onSectionChange={reload} />
    {busy && <p role="status">Saving workspace data…</p>}
    {error && <p role="alert">{error}</p>}
  </>;
}

function LiveFoundation({ session }: { session: WorkspaceSession }) {
  const [section, setSection] = useState<'Team' | 'Audit Log' | 'Workspace Settings'>('Team');
  const { data, error, busy, save, reload } = useLiveData<FoundationData>(session, 'foundation');
  const role = session.actorRole;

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
      {section === 'Team' && <TeamView role={role} members={data.members} onInvite={(fullName, email, inviteRole) => {
        void save('POST', 'invites', { fullName: fullName.trim() || undefined, email: email.trim(), role: inviteRole });
      }} onChange={(email, next) => {
        const member = data.members.find((item) => item.email === email);
        if (member) void save(next ? 'PATCH' : 'DELETE', `members/${member.id}`, next ?? undefined);
      }} />}
      {section === 'Audit Log' && <AuditLog role={role} entries={data.audit} />}
      {section === 'Workspace Settings' && <AdminPanel role={role} settings={data.settings} onSave={(settings) => { void save('POST', 'settings', settings); }} />}
      {busy && <p role="status">Saving workspace data…</p>}
      {error && <p role="alert">{error}</p>}
    </>}
  </>;
}

export function LiveWorkspaceView({ view, session, workspaceName, onNavigate }: {
  view: View; session: WorkspaceSession; workspaceName: string; onNavigate: (view: View) => void;
}) {
  const [showWorkers, setShowWorkers] = useState(false);
  if (view === 'Company & Campaigns') return <LiveCompany session={session} />;
  if (view === 'Team & Audit') return <LiveFoundation session={session} />;
  if (view === 'Lead Discovery') return <LiveDiscovery session={session} onManageCampaigns={() => onNavigate('Company & Campaigns')} />;
  if (view === 'Research') return <LiveResearch session={session} onAddLead={() => onNavigate('Lead Discovery')} />;
  if (view === 'CRM') return <LiveCrm session={session} onAddLead={() => onNavigate('Lead Discovery')} onDrafts={() => onNavigate('Outreach & Sales')} />;
  if (view === 'Outreach & Sales') return <LiveOutreach session={session} onAddLead={() => onNavigate('Lead Discovery')} />;
  if (view === 'Overview') return <>
    <div className="page-heading"><h1>{workspaceName}</h1><p>Your workspace is ready.</p></div>
    <section className="panel"><div className="panel-heading"><h2>Workspace access</h2></div>
      <p>Signed in as {session.actorRole}.</p>
    </section>
    <section className="panel" aria-label="Worker status">
      <div className="panel-heading"><h2>Worker status</h2>
        <button type="button" className="button button-quiet" aria-expanded={showWorkers} onClick={() => setShowWorkers(!showWorkers)}>
          {showWorkers ? 'Hide schedules' : 'Show schedules'}
        </button>
      </div>
      {showWorkers && <LiveWorkerStatus session={session} />}
    </section>
  </>;

  return null;
}
