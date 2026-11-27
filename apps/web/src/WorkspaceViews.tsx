import { canManageTeam, type Role, type WorkspaceSettings } from '@kodnexus/shared';
import { ClipboardList, LockKeyhole, Settings2, ShieldCheck, UserPlus, UsersRound } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { countActiveFounders, type Member } from './workspace.js';
import type { View } from './WorkspaceShell.js';

type AuditEntry = { summary: string; actor: Role | 'System' };

function ActivityList({ entries }: { entries: AuditEntry[] }) {
  return (
    <ul className="activity-list">
      {entries.map(({ summary, actor }, index) => (
        <li key={entries.length - index}>
          <span className="activity-icon"><ClipboardList size={17} aria-hidden="true" /></span>
          <div><strong>{summary}</strong><small>{actor}</small></div>
        </li>
      ))}
    </ul>
  );
}

export function Overview({
  members,
  settings,
  audit,
  role,
  onNavigate,
}: {
  members: Member[];
  settings: WorkspaceSettings;
  audit: AuditEntry[];
  role: Role;
  onNavigate: (view: View) => void;
}) {
  const stats = [
    { label: 'Team members', value: members.length, icon: UsersRound, tone: 'blue' },
    { label: 'Active Founders', value: countActiveFounders(members), icon: ShieldCheck, tone: 'green' },
    { label: 'Pending invites', value: members.filter((member) => member.status === 'invited').length, icon: UserPlus, tone: 'violet' },
  ];

  return (
    <>
      <div className="page-heading">
        <h1>Overview</h1>
        <p>Manage your workspace, team access, and activity.</p>
      </div>
      <section className="hero" aria-labelledby="foundation-title">
        <div className="hero-orbit" aria-hidden="true"><span /><span /><span /></div>
        <div className="hero-content">
          <span className="hero-phase"><span />Phase 1</span>
          <h2 id="foundation-title">Workspace foundation</h2>
          <p>Set up your team and manage who can make changes.</p>
          <button type="button" className="hero-action" onClick={() => onNavigate('Team & RBAC')}>
            <UsersRound size={16} aria-hidden="true" /> View team
          </button>
        </div>
      </section>
      <div className="workspace-notes">
        <span><LockKeyhole size={16} aria-hidden="true" /> Upgrade 2 prototype locked as the reference</span>
        <span>Zero-budget target (not guaranteed)</span>
      </div>
      <div className="stat-grid">
        {stats.map(({ label, value, icon: Icon, tone }) => (
          <section className="panel stat" key={label}>
            <span className="stat-icon" data-tone={tone}><Icon size={20} aria-hidden="true" /></span>
            <div><h2>{label}</h2><strong>{value}</strong></div>
          </section>
        ))}
      </div>
      <div className="overview-grid">
        <section className="panel">
          <div className="panel-heading">
            <div><h2>Workspace settings</h2><p>Current defaults and controls</p></div>
            <button className="button button-quiet" type="button" onClick={() => onNavigate('Admin Panel')}>
              <Settings2 size={16} aria-hidden="true" /> Settings
            </button>
          </div>
          <dl className="setting-list">
            <div><dt>India exclusion</dt><dd>{settings.excludeIndiaDefault ? 'On' : 'Off'}</dd></div>
            <div><dt>Daily send cap</dt><dd>{settings.dailySendCap}</dd></div>
            <div><dt>Emergency kill switch</dt><dd>{settings.emergencyKillSwitch ? 'On' : 'Off'}</dd></div>
          </dl>
        </section>
        <section className="panel">
          <div className="panel-heading">
            <div><h2>Recent activity</h2><p>Changes in this workspace preview</p></div>
            {canManageTeam(role) && (
              <button className="button button-quiet" type="button" onClick={() => onNavigate('Audit Log')}>View log</button>
            )}
          </div>
          {canManageTeam(role) ? <ActivityList entries={audit.slice(0, 3)} /> : <p className="panel-message">Available to Founders and Admins.</p>}
        </section>
      </div>
    </>
  );
}

export function AdminPanel({
  role,
  settings,
  onSave,
}: {
  role: Role;
  settings: WorkspaceSettings;
  onSave: (settings: WorkspaceSettings) => void;
}) {
  const editable = canManageTeam(role);
  const [draft, setDraft] = useState(settings);
  const [cap, setCap] = useState(String(settings.dailySendCap));

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (editable && cap.trim() !== '') onSave({ ...draft, dailySendCap: Number(cap) });
  }

  return (
    <>
      <div className="page-heading">
        <h1>Admin Panel</h1>
        <p>Review workspace defaults and administrative controls.</p>
      </div>
      <section className="panel form-panel">
        <div className="panel-heading"><h2>Workspace settings</h2></div>
        {!editable && <p className="access-notice"><LockKeyhole size={16} aria-hidden="true" /> Read-only for your selected role.</p>}
        <form onSubmit={submit}>
          <fieldset disabled={!editable}>
            <label className="field-row">
              <span>Exclude India by default</span>
              <input type="checkbox" checked={draft.excludeIndiaDefault} onChange={(event) => setDraft({ ...draft, excludeIndiaDefault: event.target.checked })} />
            </label>
            <label className="field-row">
              <span>Daily send cap</span>
              <input type="number" required min={0} max={2_147_483_647} step={1} value={cap} onChange={(event) => setCap(event.target.value)} />
            </label>
            <label className="field-row">
              <span>Emergency kill switch</span>
              <input type="checkbox" checked={draft.emergencyKillSwitch} onChange={(event) => setDraft({ ...draft, emergencyKillSwitch: event.target.checked })} />
            </label>
            <div className="form-actions"><button type="submit" className="button button-primary" disabled={!editable}>Save settings</button></div>
          </fieldset>
        </form>
      </section>
    </>
  );
}

export function AuditLog({ role, entries }: { role: Role; entries: AuditEntry[] }) {
  return (
    <>
      <div className="page-heading">
        <h1>Audit Log</h1>
        <p>Review changes to workspace settings and team access in this preview.</p>
      </div>
      <section className="panel">
        <div className="panel-heading"><h2>Workspace activity</h2></div>
        {canManageTeam(role) ? <ActivityList entries={entries} /> : <p className="panel-message">The audit log is available to Founders and Admins.</p>}
      </section>
    </>
  );
}
