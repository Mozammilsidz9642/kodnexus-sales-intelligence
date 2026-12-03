import { ROLES, roleSchema, type Role } from '@kodnexus/shared';
import {
  Building2,
  ClipboardCheck,
  FileSearch,
  ChevronDown,
  LayoutDashboard,
  ListChecks,
  MailCheck,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  ScanSearch,
  Settings2,
  Sun,
  UsersRound,
} from 'lucide-react';
import type { ReactNode } from 'react';
import type { WorkspaceSession } from './components/AuthWorkspaceGate.js';

const views = [
  { name: 'Overview', icon: LayoutDashboard },
  { name: 'Company & Campaigns', icon: Building2 },
  { name: 'Lead Discovery', icon: ScanSearch },
  { name: 'Research & Evidence', icon: FileSearch },
  { name: 'CRM & Approvals', icon: ClipboardCheck },
  { name: 'Outreach & Sales', icon: MailCheck },
  { name: 'Team & RBAC', icon: UsersRound },
  { name: 'Admin Panel', icon: Settings2 },
  { name: 'Audit Log', icon: ListChecks },
] as const;

const liveViews = [
  views[0], views[1], { name: 'Lead Review', icon: ClipboardCheck }, { name: 'Email Review', icon: MailCheck },
  views[2], { name: 'Research', icon: FileSearch },
  { name: 'CRM', icon: ClipboardCheck }, views[5], { name: 'Team & Audit', icon: UsersRound },
] as const;

export type View = (typeof views)[number]['name'] | (typeof liveViews)[number]['name'];
export type Theme = 'light' | 'dark';

export function ThemeToggle({ theme, onChange }: { theme: Theme; onChange: () => void }) {
  const Icon = theme === 'light' ? Moon : Sun;
  const label = theme === 'light' ? 'Switch to dark theme' : 'Switch to light theme';
  return <button type="button" className="icon-button theme-button" onClick={onChange} aria-label={label} title={label}>
    <Icon size={19} aria-hidden="true" />
  </button>;
}

type Props = {
  view: View;
  onViewChange: (view: View) => void;
  role: Role;
  onRoleChange?: (role: Role) => void;
  live?: { session: WorkspaceSession; workspaceName: string; signOut: () => void };
  collapsed: boolean;
  onCollapse: () => void;
  theme: Theme;
  onThemeChange: () => void;
  children: ReactNode;
};

export function WorkspaceShell({
  view,
  onViewChange,
  role,
  onRoleChange,
  live,
  collapsed,
  onCollapse,
  theme,
  onThemeChange,
  children,
}: Props) {
  const SidebarIcon = collapsed ? PanelLeftOpen : PanelLeftClose;

  return (
    <div className="workspace-shell" data-collapsed={collapsed} data-mode={live ? 'live' : 'preview'}>
      <aside className="sidebar">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true"><i /><i /><i /><i /></span>
          <div className="sidebar-text">
            <strong>Kodnexus</strong>
            <small>Sales Intelligence</small>
          </div>
        </div>
        <nav id="workspace-navigation" aria-label="Workspace navigation">
          <p className="nav-label sidebar-text">Workspace</p>
          {(live ? liveViews : views).map(({ name, icon: Icon }) => (
            <button
              key={name}
              type="button"
              className="nav-item"
              aria-label={name}
              aria-current={view === name ? 'page' : undefined}
              title={name}
              onClick={() => onViewChange(name)}
            >
              <Icon size={19} aria-hidden="true" />
              <span className="sidebar-text">{name}</span>
            </button>
          ))}
        </nav>
        <div className="sidebar-footer">
          <span className="workspace-avatar" aria-hidden="true">K</span>
          <div className="sidebar-text">
            <strong>{live?.workspaceName ?? 'Kodnexus Workspace'}</strong>
            <small>{live ? 'Live workspace' : 'Internal workspace'}</small>
          </div>
        </div>
      </aside>
      <div className="workspace-body">
        <header className="topbar">
          <div className="topbar-location">
            <button
              type="button"
              className="icon-button"
              aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
              aria-expanded={!collapsed}
              aria-controls="workspace-navigation"
              onClick={onCollapse}
              title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            >
              <SidebarIcon size={19} aria-hidden="true" />
            </button>
            <span className="topbar-crumb"><span>Workspace</span><span aria-hidden="true">/</span>{view}</span>
          </div>
          <div className="topbar-controls">
            {live ? (
              <>
                <span className="workspace-live-badge" title={`${live.workspaceName} · ${live.session.actorRole}`}>Live Supabase</span>
                <span className="role-control">{live.session.actorRole}</span>
                <button type="button" className="button button-quiet" onClick={live.signOut}>Sign Out</button>
              </>
            ) : <label className="role-control">
              <span>Preview as</span>
              <span className="select-wrap">
                <select
                  aria-label="Preview role"
                  value={role}
                  onChange={(event) => onRoleChange?.(roleSchema.parse(event.target.value))}
                >
                  {ROLES.map((option) => <option key={option}>{option}</option>)}
                </select>
                <ChevronDown size={15} aria-hidden="true" />
              </span>
            </label>}
            <ThemeToggle theme={theme} onChange={onThemeChange} />
          </div>
        </header>
        <main className="page">{children}</main>
      </div>
    </div>
  );
}
