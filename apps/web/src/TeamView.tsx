import { ROLES, canAssignRole, canChangeMember, canManageTeam, roleSchema, type Role } from '@kodnexus/shared';
import { ChevronDown, LockKeyhole, Trash2, UserPlus } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { countActiveFounders, type Member } from './workspace.js';

type Props = {
  role: Role;
  members: (Member & { userId?: string | null })[];
  live?: boolean;
  onResendInvite?: (email: string) => void;
  onInvite: (fullName: string, email: string, role: Role) => void;
  onChange: (email: string, next: Pick<Member, 'role' | 'status'> | null) => void;
};

const roleCapabilities: Record<Role, { suitedFor: string; access: string }> = {
  Founder: { suitedFor: 'Workspace owners and co-founders', access: 'Full workspace management, both approval stages, and Founder role assignment.' },
  Admin: { suitedFor: 'Trusted workspace administrators', access: 'Manages schedules, settings, non-Founder teammates, recipient reviews, and both approval stages.' },
  'Business Developer': { suitedFor: 'Sales and outreach operators', access: 'Works leads, manages draft queues and suppression, and records sales activity. Founder or Admin approval is required.' },
  Researcher: { suitedFor: 'Research teammates and interns', access: 'Runs discovery and research, records evidence and contacts, and adds CRM notes. Outreach and approvals are restricted.' },
  Viewer: { suitedFor: 'Observers and stakeholders', access: 'Read-only access to permitted workspace records.' },
};

export function TeamView({ role, members, live = false, onInvite, onChange, onResendInvite }: Props) {
  const [inviteRole, setInviteRole] = useState<Role>('Viewer');
  const editable = canManageTeam(role);
  const activeFounders = countActiveFounders(members);

  function invite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editable || (live && !canAssignRole(role, inviteRole))) return;
    const fields = new FormData(event.currentTarget);
    onInvite(String(fields.get('fullName') ?? ''), String(fields.get('email') ?? ''), inviteRole);
  }

  return (
    <>
      {!live && <div className="page-heading">
        <h1>Team &amp; RBAC</h1>
        <p>Manage workspace members and their access.</p>
      </div>}
      <section className="panel">
        <div className="panel-heading">
          <div><h2>Team members</h2><p>Only Founders can assign the Founder role.</p></div>
          <span className="member-count">{members.length} members</span>
        </div>
        {!editable && <p className="access-notice"><LockKeyhole size={16} aria-hidden="true" /> {live
          ? 'Only Founders and Admins can invite teammates or change member access.'
          : 'Read-only for your selected role.'}</p>}
        <div className="table-scroll" tabIndex={0} role="region" aria-label="Team members">
          <table>
            <thead><tr><th scope="col">Member</th><th scope="col">Role</th><th scope="col">Status</th><th scope="col">Actions</th></tr></thead>
            <tbody>
              {members.map((member) => {
                const { email, fullName, status } = member;
                const availableRoles = ROLES.filter((option) =>
                  canChangeMember(role, member, { role: option, status }, activeFounders),
                );
                const nextStatus = status === 'active' ? 'inactive' : 'active';
                const statusUpdate = { role: member.role, status: nextStatus } as const;
                const lastFounder = member.role === 'Founder' && status === 'active' && activeFounders === 1;
                const needsVerification = live && member.userId === null;
                const restriction = !editable ? 'Requires Founder or Admin access.'
                  : !canAssignRole(role, member.role) ? 'Only Founders can manage Founder access.'
                  : lastFounder ? 'The workspace must keep its last active Founder.' : undefined;
                return (
                  <tr key={email}>
                    <td><strong>{fullName}</strong><small>{email}</small></td>
                    <td>
                      <span className="select-wrap">
                        <select
                          aria-label={`Role for ${fullName}`}
                          value={member.role}
                          title={availableRoles.length <= 1 ? restriction : undefined}
                          disabled={availableRoles.length <= 1}
                          onChange={(event) => {
                            const next = roleSchema.safeParse(event.target.value);
                            if (next.success && next.data !== member.role && (!live || availableRoles.includes(next.data))) {
                              onChange(email, { role: next.data, status });
                            }
                          }}
                        >
                          {ROLES.map((option) => (
                            <option key={option} disabled={option !== member.role && !availableRoles.includes(option)}>
                              {option}
                            </option>
                          ))}
                        </select>
                        <ChevronDown size={15} aria-hidden="true" />
                      </span>
                    </td>
                    <td>
                      <span className="member-status" data-status={status}>{status}</span>
                      {lastFounder && <small>Last active Founder</small>}
                    </td>
                    <td>
                      <div className="row-actions">
                        {status === 'invited' && needsVerification && <button type="button" className="button button-quiet"
                          disabled={!onResendInvite || !canAssignRole(role, member.role)}
                          title={restriction} onClick={() => onResendInvite?.(email)}>Resend code</button>}
                        {!needsVerification && <button
                          type="button"
                          className="button button-quiet"
                          aria-label={`${status === 'active' ? 'Deactivate' : 'Activate'} ${fullName}`}
                          title={restriction}
                          disabled={!canChangeMember(role, member, statusUpdate, activeFounders)}
                          onClick={() => onChange(email, statusUpdate)}
                        >
                          {status === 'active' ? 'Deactivate' : 'Activate'}
                        </button>}
                        <button
                          type="button"
                          className="icon-button danger-button"
                          aria-label={`Remove ${fullName}`}
                          title={restriction ?? `Remove ${fullName}`}
                          disabled={!canChangeMember(role, member, null, activeFounders)}
                          onClick={() => onChange(email, null)}
                        >
                          <Trash2 size={16} aria-hidden="true" />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
      <section className="panel invite-panel">
        <div className="panel-heading"><div><h2>Invite member</h2>
          {live && <p>Teammates get access after they verify the one-time code sent to their email.</p>}</div></div>
        <form onSubmit={invite}>
          <fieldset className="invite-fields" disabled={!editable}>
            <label>Full name<input name="fullName" required /></label>
            <label>Email<input type="email" name="email" required /></label>
            <label>
              Invite role
              <span className="select-wrap">
                <select value={inviteRole} onChange={(event) => setInviteRole(roleSchema.parse(event.target.value))}>
                  {ROLES.map((option) => (
                    <option key={option} disabled={!canAssignRole(role, option)}>{option}</option>
                  ))}
                </select>
                <ChevronDown size={15} aria-hidden="true" />
              </span>
            </label>
            <button className="button button-primary" type="submit" disabled={!editable}>
              <UserPlus size={16} aria-hidden="true" /> Invite member
            </button>
          </fieldset>
        </form>
      </section>
      {live && <section className="panel role-guide" aria-label="Role Capabilities Guide">
        <h2>Role Capabilities Guide</h2>
        <dl>{ROLES.map((item) => <div key={item}>
          <dt>{item} {item === role && <span className="member-status">Your role</span>}</dt>
          <dd><strong>{roleCapabilities[item].suitedFor}</strong><p>{roleCapabilities[item].access}</p></dd>
        </div>)}</dl>
      </section>}
    </>
  );
}
