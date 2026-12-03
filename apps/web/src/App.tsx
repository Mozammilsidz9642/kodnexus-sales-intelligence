import { canWrite, type Role } from '@kodnexus/shared';
import { useEffect, useReducer, useState } from 'react';
import { CompanyCampaignsView } from './company/CompanyCampaignsView.js';
import { CrmView } from './crm/CrmView.js';
import { DiscoveryView, initialDiscoverySources } from './discovery/DiscoveryView.js';
import { previewReducer, type PreviewJobs } from './discovery/preview.js';
import { OutreachView } from './outreach/OutreachView.js';
import { ResearchView } from './research/ResearchView.js';
import { TeamView } from './TeamView.js';
import { ThemeToggle, WorkspaceShell, type Theme, type View } from './WorkspaceShell.js';
import { AdminPanel, AuditLog, Overview } from './WorkspaceViews.js';
import { initialWorkspace, workspaceReducer } from './workspace.js';
import { AuthWorkspaceGate, type WorkspaceSession } from './components/AuthWorkspaceGate.js';
import { getBrowserSupabaseClient, isWebSupabaseConfigured } from './lib/supabase.js';
import { LiveWorkspaceView } from './components/LiveWorkspaceView.js';
import type { ReviewQueue } from './components/pipeline/review-queues.js';

const themeKey = 'kodnexus_web_theme';

function readTheme(): Theme {
  try {
    return window.localStorage.getItem(themeKey) === 'dark' ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

export default function App() {
  const [localPreview, setLocalPreview] = useState(false);
  const [theme, setTheme] = useState(readTheme);
  const toggleTheme = () => setTheme((current) => current === 'light' ? 'dark' : 'light');
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try { window.localStorage.setItem(themeKey, theme); } catch { /* Theme still works without storage. */ }
    return () => { delete document.documentElement.dataset.theme; };
  }, [theme]);
  const client = !localPreview && isWebSupabaseConfigured() ? getBrowserSupabaseClient() : null;

  if (!client) return <PreviewWorkspace theme={theme} toggleTheme={toggleTheme} />;
  return (
    <AuthWorkspaceGate client={client} onPreview={() => setLocalPreview(true)}
      themeControl={<ThemeToggle theme={theme} onChange={toggleTheme} />}>
      {(session, name, signOut) => <LiveWorkspace key={session.workspaceId} session={session} name={name} signOut={signOut}
        theme={theme} toggleTheme={toggleTheme} />}
    </AuthWorkspaceGate>
  );
}

function LiveWorkspace({ session, name, signOut, theme, toggleTheme }: {
  session: WorkspaceSession; name: string; signOut: () => void;
} & ThemeProps) {
  const [collapsed, setCollapsed] = useState(false);
  const [view, setView] = useState<View>('Overview');
  const [reviewQueue, setReviewQueue] = useState<ReviewQueue>();
  function navigate(next: View) {
    setReviewQueue(undefined);
    setView(next);
  }

  return (
    <WorkspaceShell
      view={view}
      onViewChange={navigate}
      role={session.actorRole}
      live={{ session, workspaceName: name, signOut }}
      collapsed={collapsed}
      onCollapse={() => setCollapsed((current) => !current)}
      theme={theme}
      onThemeChange={toggleTheme}
    >
      <LiveWorkspaceView key={`${view}:${reviewQueue ?? ''}`} view={view} session={session} workspaceName={name}
        reviewQueue={reviewQueue} onNavigate={navigate} onReview={(queue) => {
          setReviewQueue(queue);
          setView(queue === 'Drafts Awaiting Stage B' ? 'Email Review' : 'Lead Review');
        }} />
    </WorkspaceShell>
  );
}

type ThemeProps = { theme: Theme; toggleTheme: () => void };

function PreviewWorkspace({ theme, toggleTheme }: ThemeProps) {
  const [collapsed, setCollapsed] = useState(false);
  const [view, setView] = useState<View>('Overview');
  const [role, setRole] = useState<Role>('Founder');
  const [workspace, dispatch] = useReducer(workspaceReducer, initialWorkspace);
  const [discoverySources, setDiscoverySources] = useState(initialDiscoverySources);
  const [previewJobs, dispatchPreview] = useReducer(previewReducer, {} as PreviewJobs);

  function navigate(next: View) {
    setView(next);
    dispatch({ type: 'clearFeedback' });
  }

  return (
    <WorkspaceShell
      view={view}
      onViewChange={navigate}
      role={role}
      onRoleChange={(next) => {
        setRole(next);
        dispatch({ type: 'clearFeedback' });
      }}
      collapsed={collapsed}
      onCollapse={() => setCollapsed((current) => !current)}
      theme={theme}
      onThemeChange={toggleTheme}
    >
      {view === 'Overview' && <Overview {...workspace} role={role} onNavigate={navigate} />}
      {view === 'Company & Campaigns' && (
        <CompanyCampaignsView
          company={workspace.company}
          role={role}
          onChange={(change) => dispatch({ type: 'company', actor: role, change })}
          onSectionChange={() => dispatch({ type: 'clearFeedback' })}
        />
      )}
      {view === 'Lead Discovery' && (
        <DiscoveryView
          campaigns={workspace.company.campaigns}
          icps={workspace.company.icps}
          excludeIndiaDefault={workspace.settings.excludeIndiaDefault}
          role={role}
          sources={discoverySources}
          onToggleSource={(providerKey) => {
            if (!canWrite(role)) return;
            setDiscoverySources((current) => current.map((source) =>
              source.providerKey === providerKey ? { ...source, isEnabled: !source.isEnabled } : source,
            ));
          }}
          jobs={previewJobs}
          dispatch={dispatchPreview}
          onManageCampaigns={() => navigate('Company & Campaigns')}
        />
      )}
      {view === 'Team & RBAC' && (
        <TeamView
          key={role}
          role={role}
          members={workspace.members}
          onInvite={(fullName, email, nextRole) =>
            dispatch({ type: 'invite', actor: role, fullName, email, role: nextRole })
          }
          onChange={(email, next) => dispatch({ type: 'changeMember', actor: role, email, next })}
        />
      )}
      {view === 'Research & Evidence' && (
        <ResearchView
          role={role}
          quota={workspace.researchQuota}
          onQuotaChange={(change) => dispatch({ type: 'researchQuota', actor: role, change })}
        />
      )}
      {view === 'CRM & Approvals' && (
        <CrmView
          crm={workspace.crm}
          role={role}
          onChange={(change) =>
            dispatch({ type: 'crm', actor: role, change, at: new Date().toISOString() })
          }
        />
      )}
      {view === 'Outreach & Sales' && (
        <OutreachView
          role={role}
          settings={workspace.settings}
          outreach={workspace.outreach}
          onChange={(change) => dispatch({ type: 'outreach', actor: role, change })}
        />
      )}
      {view === 'Admin Panel' && (
        <AdminPanel
          key={role}
          role={role}
          settings={workspace.settings}
          onSave={(settings) => dispatch({ type: 'saveSettings', actor: role, settings })}
        />
      )}
      {view === 'Audit Log' && <AuditLog role={role} entries={workspace.audit} />}
      {workspace.feedback && (
        <p role={workspace.feedback.error ? 'alert' : 'status'} className="feedback" data-error={workspace.feedback.error}>
          {workspace.feedback.message}
        </p>
      )}
    </WorkspaceShell>
  );
}
