import {
  canAssignRole,
  canChangeMember,
  canManageTeam,
  canWrite,
  teamMemberInviteSchema,
  workspaceSettingsSchema,
  type MemberStatus,
  type Role,
  type WorkspaceSettings,
} from '@kodnexus/shared';
import { applyCompanyChange, initialCompany, type CompanyChange, type CompanyState } from './company/model.js';
import { initialCrmPreview } from './crm/fixtures.js';
import { applyCrmChange, type CrmChange, type CrmPreview } from './crm/model.js';
import { initialOutreachPreview } from './outreach/fixtures.js';
import { applyOutreachChange, type OutreachChange, type OutreachPreview } from './outreach/model.js';
import { applyQuotaChange, initialQuotaPreview, type QuotaChange, type QuotaPreview } from './research/quota-preview.js';

export type Member = {
  fullName: string;
  email: string;
  role: Role;
  status: MemberStatus;
};

type MemberUpdate = Pick<Member, 'role' | 'status'>;

type AuditEntry = { summary: string; actor: Role | 'System' };

type Workspace = {
  members: Member[];
  company: CompanyState;
  crm: CrmPreview;
  outreach: OutreachPreview;
  researchQuota: QuotaPreview;
  settings: WorkspaceSettings;
  audit: AuditEntry[];
  feedback?: { message: string; error: boolean };
};

export const initialWorkspace: Workspace = {
  company: initialCompany,
  crm: initialCrmPreview,
  outreach: initialOutreachPreview,
  researchQuota: initialQuotaPreview,
  members: [
    { fullName: 'Alex Morgan', email: 'alex@example.com', role: 'Founder', status: 'active' },
    { fullName: 'Jordan Lee', email: 'jordan@example.com', role: 'Admin', status: 'active' },
    { fullName: 'Casey Patel', email: 'casey@example.com', role: 'Researcher', status: 'active' },
  ],
  settings: workspaceSettingsSchema.parse({ dailySendCap: 0, emergencyKillSwitch: false }),
  audit: [{ summary: 'Workspace initialized', actor: 'System' }],
};

type WorkspaceAction =
  | { type: 'clearFeedback' }
  | { type: 'company'; actor: Role; change: CompanyChange }
  | { type: 'crm'; actor: Role; change: CrmChange; at: string }
  | { type: 'outreach'; actor: Role; change: OutreachChange }
  | { type: 'researchQuota'; actor: Role; change: QuotaChange }
  | { type: 'saveSettings'; actor: Role; settings: WorkspaceSettings }
  | { type: 'invite'; actor: Role; fullName: string; email: string; role: Role }
  | { type: 'changeMember'; actor: Role; email: string; next: MemberUpdate | null };

export function countActiveFounders(members: Member[]): number {
  return members.filter(({ role, status }) => role === 'Founder' && status === 'active').length;
}

function reject(state: Workspace, message: string): Workspace {
  return { ...state, feedback: { message, error: true } };
}

function record(state: Workspace, actor: Role, summary: string): Workspace {
  return {
    ...state,
    audit: [{ summary, actor }, ...state.audit],
    feedback: { message: summary, error: false },
  };
}

export function workspaceReducer(state: Workspace, action: WorkspaceAction): Workspace {
  if (action.type === 'clearFeedback') return { ...state, feedback: undefined };
  if (action.type === 'outreach') {
    const result = applyOutreachChange(state.outreach, action.actor, action.change);
    if (!result) return { ...state, feedback: undefined };
    if ('error' in result) return reject(state, result.error);
    return record({ ...state, outreach: result.outreach }, action.actor, result.summary);
  }
  if (action.type === 'crm') {
    const result = applyCrmChange(state.crm, action.actor, action.change, action.at);
    if (!result) return state;
    if ('error' in result) return reject(state, result.error);
    const next = { ...state, crm: result.crm, feedback: undefined };
    return result.audit ? record(next, action.actor, result.summary) : next;
  }
  if (action.type === 'researchQuota') {
    if (!canWrite(action.actor)) return reject(state, 'This role has read-only access here.');
    const result = applyQuotaChange(state.researchQuota, action.change);
    if (result === null) return { ...state, feedback: undefined };
    if ('error' in result) return reject(state, result.error);
    return record({ ...state, researchQuota: result.preview }, action.actor, result.event);
  }
  if (action.type === 'company') {
    const result = applyCompanyChange(state.company, action.actor, action.change);
    if ('error' in result) return reject(state, result.error);
    return record({ ...state, company: result.company }, action.actor, result.event);
  }
  if (!canManageTeam(action.actor)) return reject(state, 'This role has read-only access here.');

  switch (action.type) {
    case 'saveSettings': {
      const settings = workspaceSettingsSchema.safeParse(action.settings);
      if (!settings.success) return reject(state, 'Enter a valid daily send cap.');
      return record({ ...state, settings: settings.data }, action.actor, 'Workspace settings saved');
    }
    case 'invite': {
      const email = action.email.trim().toLowerCase();
      const fullName = action.fullName.trim();
      const invite = teamMemberInviteSchema.safeParse({ email, fullName, role: action.role });
      if (!invite.success) return reject(state, 'Enter a name and a valid email.');
      if (!canAssignRole(action.actor, action.role)) {
        return reject(state, 'Only Founders can assign the Founder role.');
      }
      if (state.members.some((member) => member.email.toLowerCase() === email)) {
        return reject(state, 'A member with that email already exists.');
      }
      const members = [...state.members, { email, fullName, role: action.role, status: 'invited' as const }];
      return record({ ...state, members }, action.actor, `Invited ${fullName}`);
    }
    case 'changeMember': {
      const member = state.members.find(({ email }) => email === action.email);
      if (!member) return state;
      if (!canChangeMember(action.actor, member, action.next, countActiveFounders(state.members))) {
        return reject(state, 'This member change is restricted by workspace role rules.');
      }
      const next = action.next;
      const members = next
        ? state.members.map((current) => (current === member ? { ...member, ...next } : current))
        : state.members.filter((current) => current !== member);
      return record({ ...state, members }, action.actor, `${next ? 'Updated' : 'Removed'} ${member.fullName}`);
    }
  }
}
