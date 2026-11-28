import { type WorkspaceSettings } from '@kodnexus/shared';
import { useEffect, useState } from 'react';
import { CompanyCampaignsView } from '../company/CompanyCampaignsView.js';
import type { CompanyChange, CompanyState } from '../company/model.js';
import { CrmView } from '../crm/CrmView.js';
import { DiscoveryView, initialDiscoverySources } from '../discovery/DiscoveryView.js';
import { OutreachView } from '../outreach/OutreachView.js';
import { ResearchView } from '../research/ResearchView.js';
import { TeamView } from '../TeamView.js';
import { AdminPanel, AuditLog } from '../WorkspaceViews.js';
import type { View } from '../WorkspaceShell.js';
import { initialWorkspace, type Member } from '../workspace.js';
import type { WorkspaceSession } from './AuthWorkspaceGate.js';

type FoundationData = {
  settings: WorkspaceSettings;
  members: (Member & { id: string; userId: string | null })[];
  audit: Parameters<typeof AuditLog>[0]['entries'];
};
type Resource = 'foundation' | 'company-intelligence';

async function requestWorkspace<T>(session: WorkspaceSession, path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(`/api/v1/${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${session.accessToken}`, 'x-workspace-id': session.workspaceId,
      ...(init.body ? { 'Content-Type': 'application/json' } : {}) },
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload?.data) throw new Error(payload?.error?.message ?? 'Workspace data is unavailable.');
  return payload.data as T;
}

function useLiveData<T>(session: WorkspaceSession, resource: Resource) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  const { workspaceId, accessToken, actorId, actorRole } = session;
  const reload = () => setRevision((value) => value + 1);

  useEffect(() => {
    const abort = new AbortController();
    void requestWorkspace<T>({ workspaceId, accessToken, actorId, actorRole }, resource, { signal: abort.signal })
      .then((value) => { if (!abort.signal.aborted) setData(value); })
      .catch((cause: Error) => { if (!abort.signal.aborted) setError(cause.message); });
    return () => abort.abort();
  }, [workspaceId, accessToken, actorId, actorRole, resource, revision]);

  async function save(method: string, path: string, body?: unknown) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await requestWorkspace(session, `${resource}/${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body) });
      // Refresh while writes are disabled so successive edits use the committed state.
      setData(await requestWorkspace<T>(session, resource));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not save the workspace data.');
    } finally {
      setBusy(false);
    }
  }

  return { data, error, busy, save, reload: () => { setError(''); reload(); } };
}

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
  if (view === 'Company & Campaigns') return <LiveCompany session={session} />;
  if (view === 'Team & Audit') return <LiveFoundation session={session} />;
  if (view === 'Overview') return <>
    <div className="page-heading"><h1>{workspaceName}</h1><p>Your workspace is ready.</p></div>
    <section className="panel"><div className="panel-heading"><h2>Workspace access</h2></div>
      <p>Signed in as {session.actorRole}.</p>
    </section>
  </>;

  return <>
    <p className="crm-preview-note">Read-only preview. Live data for this section is pending.</p>
    {view === 'Lead Discovery' && <DiscoveryView campaigns={[]} icps={[]} excludeIndiaDefault role="Viewer"
      sources={initialDiscoverySources} onToggleSource={() => {}} jobs={{}} dispatch={() => {}}
      onManageCampaigns={() => onNavigate('Company & Campaigns')} />}
    {view === 'Research' && <ResearchView role="Viewer" quota={initialWorkspace.researchQuota} onQuotaChange={() => {}} />}
    {view === 'CRM' && <CrmView role="Viewer" crm={initialWorkspace.crm} onChange={() => {}} />}
    {view === 'Outreach & Sales' && <OutreachView role="Viewer" settings={initialWorkspace.settings} outreach={initialWorkspace.outreach} onChange={() => {}} />}
  </>;
}
