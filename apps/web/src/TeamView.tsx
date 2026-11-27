import { ROLES, canAssignRole, canChangeMember, canManageTeam, roleSchema, type Role } from '@kodnexus/shared';
import { ChevronDown, LockKeyhole, Trash2, UserPlus } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { countActiveFounders, type Member } from './workspace.js';

type Props = {
  role: Role;
  members: Member[];
  onInvite: (fullName: string, email: string, role: Role) => void;
  onChange: (email: string, next: Pick<Member, 'role' | 'status'> | null) => void;
};

export function TeamView({ role, members, onInvite, onChange }: Props) {
  const [inviteRole, setInviteRole] = useState<Role>('Viewer');
  const editable = canManageTeam(role);
  const activeFounders = countActiveFounders(members);

  function invite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editable) return;
    const fields = new FormData(event.currentTarget);
    onInvite(String(fields.get('fullName') ?? ''), String(fields.get('email') ?? ''), inviteRole);
  }

  return (
    <>
      <div className="page-heading">
        <h1>Team &amp; RBAC</h1>
        <p>Manage workspace members and their access.</p>
      </div>
      <section className="panel">
        <div className="panel-heading">
          <div><h2>Team members</h2><p>Only Founders can assign the Founder role.</p></div>
          <span className="member-count">{members.length} members</span>
        </div>
        {!editable && <p className="access-notice"><LockKeyhole size={16} aria-hidden="true" /> Read-only for your selected role.</p>}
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
                return (
                  <tr key={email}>
                    <td><strong>{fullName}</strong><small>{email}</small></td>
                    <td>
                      <span className="select-wrap">
                        <select
                          aria-label={`Role for ${fullName}`}
                          value={member.role}
                          disabled={availableRoles.length <= 1}
                          onChange={(event) => {
                            const next = roleSchema.safeParse(event.target.value);
                            if (next.success && next.data !== member.role) {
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
                        <button
                          type="button"
                          className="button button-quiet"
                          aria-label={`${status === 'active' ? 'Deactivate' : 'Activate'} ${fullName}`}
                          disabled={!canChangeMember(role, member, statusUpdate, activeFounders)}
                          onClick={() => onChange(email, statusUpdate)}
                        >
                          {status === 'active' ? 'Deactivate' : 'Activate'}
                        </button>
                        <button
                          type="button"
                          className="icon-button danger-button"
                          aria-label={`Remove ${fullName}`}
                          title={`Remove ${fullName}`}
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
        <div className="panel-heading"><h2>Invite member</h2></div>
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
    </>
  );
}
