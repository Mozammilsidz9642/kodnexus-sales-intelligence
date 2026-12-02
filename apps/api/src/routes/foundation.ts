import {
  canAssignRole,
  canChangeMember,
  canManageTeam,
  memberStatusSchema,
  roleSchema,
  teamMemberInviteSchema,
  teamMemberRoleUpdateSchema,
  workspaceSettingsSchema,
  workerKindSchema,
  workerScheduleSchema,
  type MemberStatus,
  type Role,
} from '@kodnexus/shared';
import { Hono, type Context } from 'hono';
import { databaseFailure, requireLiveWorkspace } from '../lib/live-workspace.js';
import {
  parseUuid,
  roleContext,
  type ResolveActor,
  type RoleContextEnv,
} from '../middleware/role-context.js';
import { sendInvitationCode } from './invitations.js';

type MemberRoleState = {
  member: { role: Role; status: MemberStatus };
  activeFounderCount: number;
};

const memberUpdateSchema = teamMemberRoleUpdateSchema.extend({ status: memberStatusSchema });
const settingsColumns = 'exclude_india_default, daily_send_cap, emergency_kill_switch';

export type FoundationOptions = {
  resolveActor?: ResolveActor;
  /** Load member state and the active Founder count for the same verified workspace. */
  resolveMemberRoleState?: (
    workspaceId: string,
    memberId: string,
  ) => MemberRoleState | null | Promise<MemberRoleState | null>;
};

export function createFoundationRoutes({ resolveActor, resolveMemberRoleState }: FoundationOptions) {
  const routes = new Hono<RoleContextEnv>();
  const withRole = roleContext(resolveActor);

  routes.get('/worker-schedules', withRole, requireLiveWorkspace, async (c) => {
    const { data, error } = await c.var.liveClient!.from('worker_schedules')
      .select('worker_kind,interval_seconds,enabled,next_run_at,last_started_at,last_finished_at,last_outcome,last_failure_at,last_failure_code,consecutive_failures,lease_until')
      .eq('workspace_id', c.var.roleContext.workspaceId!).order('worker_kind');
    if (error || !data) return databaseFailure(c, error);
    return c.json({ data: { schedules: data, automaticDelivery: false } });
  });
  routes.patch('/worker-schedules/:worker', withRole, requireLiveWorkspace, async (c) => {
    if (!canManageTeam(c.var.roleContext.role)) return databaseFailure(c, { code: '42501' });
    const kind = workerKindSchema.safeParse(c.req.param('worker'));
    const input = workerScheduleSchema.safeParse(await c.req.json().catch(() => undefined));
    if (!kind.success || !input.success) return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid worker schedule' } }, 400);
    const { data, error } = await c.var.liveClient!.rpc('configure_worker_schedule', {
      scope_id: c.var.roleContext.workspaceId!, task: kind.data, seconds: input.data.intervalSeconds, active: input.data.enabled,
    });
    if (error) return databaseFailure(c, error);
    if (!data) return c.json({ error: { code: 'NOT_FOUND', message: 'Worker schedule not found' } }, 404);
    return c.json({ data: { updated: true } });
  });

  routes.get('/foundation', withRole, requireLiveWorkspace, async (c) => {
    const client = c.var.liveClient!;
    const { workspaceId, role } = c.var.roleContext;
    const [settings, members, audit] = await Promise.all([
      client.from('workspaces').select(settingsColumns).eq('id', workspaceId).maybeSingle(),
      client.from('workspace_members').select('id, email, full_name, role, status, user_id')
        .eq('workspace_id', workspaceId).order('created_at'),
      canManageTeam(role) ? client.from('audit_logs').select('id, action, actor_role, created_at')
        .eq('workspace_id', workspaceId).order('created_at', { ascending: false }).limit(100) : null,
    ]);
    const error = settings.error ?? members.error ?? audit?.error;
    if (error || !settings.data || !members.data) return databaseFailure(c, error);
    return c.json({ data: {
      settings: {
        excludeIndiaDefault: settings.data.exclude_india_default,
        dailySendCap: settings.data.daily_send_cap,
        emergencyKillSwitch: settings.data.emergency_kill_switch,
      },
      members: members.data.map((row) => ({ id: row.id, email: row.email, fullName: row.full_name ?? row.email,
        role: row.role, status: row.status, userId: row.user_id })),
      audit: (audit?.data ?? []).map((row) => ({ id: row.id, createdAt: row.created_at, summary: row.action, actor: row.actor_role ?? 'System' })),
    } });
  });

  routes.post('/foundation/invites', withRole, requireLiveWorkspace, async (c) => {
    const invite = teamMemberInviteSchema.safeParse(await c.req.json().catch(() => undefined));
    if (!invite.success) return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Enter a valid member invitation' } }, 400);
    const { role, workspaceId } = c.var.roleContext;
    if (!canAssignRole(role, invite.data.role)) return databaseFailure(c, { code: '42501' });
    // Pending invitations are scoped membership rows, as defined by migration 0001.
    const email = invite.data.email.toLowerCase();
    const { error } = await c.var.liveClient!.from('workspace_members').insert({ workspace_id: workspaceId,
      email, full_name: invite.data.fullName, title: invite.data.title, role: invite.data.role });
    if (error) return databaseFailure(c, error);
    const sent = await sendInvitationCode(email, c.env);
    return c.json({ data: { status: 'invited', emailDelivery: sent ? 'requested' : 'failed' } }, 201);
  });

  routes.post('/foundation/invites/:memberId/resend', withRole, requireLiveWorkspace, async (c) => {
    const { role, workspaceId } = c.var.roleContext;
    if (!canManageTeam(role)) return databaseFailure(c, { code: '42501' });
    const memberId = parseUuid(c.req.param('memberId'));
    if (!memberId) return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid member ID' } }, 400);
    const { data, error } = await c.var.liveClient!.from('workspace_members').select('email, role')
      .eq('workspace_id', workspaceId).eq('id', memberId).eq('status', 'invited').is('user_id', null).maybeSingle();
    if (error) return databaseFailure(c, error);
    if (!data) return c.json({ error: { code: 'NOT_FOUND', message: 'Pending invitation not found' } }, 404);
    const invitedRole = roleSchema.safeParse(data.role);
    if (!invitedRole.success || !canAssignRole(role, invitedRole.data)) return databaseFailure(c, { code: '42501' });
    const sent = await sendInvitationCode(data.email, c.env);
    return c.json({ data: { status: 'invited', emailDelivery: sent ? 'requested' : 'failed' } });
  });

  routes.on(['PATCH', 'DELETE'], '/foundation/members/:memberId', withRole, requireLiveWorkspace, async (c) => {
    const { workspaceId, role } = c.var.roleContext;
    if (!canManageTeam(role)) return databaseFailure(c, { code: '42501' });
    const memberId = parseUuid(c.req.param('memberId'));
    if (!memberId) return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid member ID' } }, 400);
    const table = c.var.liveClient!.from('workspace_members');
    let change;
    if (c.req.method === 'DELETE') {
      change = table.delete();
    } else {
      const input = memberUpdateSchema.safeParse(await c.req.json().catch(() => undefined));
      if (!input.success) return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid member update' } }, 400);
      if (!canAssignRole(role, input.data.role)) return databaseFailure(c, { code: '42501' });
      change = table.update(input.data);
    }
    const { data, error } = await change.eq('workspace_id', workspaceId).eq('id', memberId).select('id').maybeSingle();
    if (error) return databaseFailure(c, error);
    if (!data) return c.json({ error: { code: 'NOT_FOUND', message: 'Member not found or unavailable to your role' } }, 404);
    return c.json({ data: { id: memberId } });
  });

  routes.post('/workspace/settings', withRole, (c) => saveSettings(c, false));
  routes.post('/foundation/settings', withRole, requireLiveWorkspace, (c) => saveSettings(c, true));

  async function saveSettings(c: Context<RoleContextEnv>, persist: boolean) {
    if (!canManageTeam(c.var.roleContext.role)) {
      return c.json(
        { error: { code: 'FORBIDDEN', message: 'Workspace settings require a Founder or Admin' } },
        403,
      );
    }

    const settings = workspaceSettingsSchema.safeParse(await c.req.json().catch(() => undefined));
    if (!settings.success) {
      return c.json(
        { error: { code: 'VALIDATION_ERROR', message: 'Invalid workspace settings' } },
        400,
      );
    }

    const client = persist ? c.var.liveClient : undefined;
    if (client) {
      const { excludeIndiaDefault, dailySendCap, emergencyKillSwitch } = settings.data;
      const { data, error } = await client.from('workspaces').update({ exclude_india_default: excludeIndiaDefault,
        daily_send_cap: dailySendCap, emergency_kill_switch: emergencyKillSwitch })
        .eq('id', c.var.roleContext.workspaceId).select('id').maybeSingle();
      if (error || !data) return databaseFailure(c, error ?? { code: '42501' });
    }
    return c.json({ data: settings.data });
  }

  routes.post('/team/role-check', withRole, async (c) => {
    const { role, workspaceId } = c.var.roleContext;
    if (!workspaceId || !canManageTeam(role)) {
      return c.json(
        { error: { code: 'FORBIDDEN', message: 'Team changes require a Founder or Admin' } },
        403,
      );
    }

    const update = teamMemberRoleUpdateSchema.safeParse(await c.req.json().catch(() => undefined));
    if (!update.success) {
      return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid role update' } }, 400);
    }

    if (!canAssignRole(role, update.data.role)) {
      return c.json(
        { error: { code: 'FORBIDDEN', message: 'This role cannot be assigned by the caller' } },
        403,
      );
    }

    const memberId = parseUuid(c.req.header('x-target-member-id'));
    if (!memberId) {
      return c.json(
        { error: { code: 'VALIDATION_ERROR', message: 'A valid x-target-member-id is required' } },
        400,
      );
    }

    const client = c.var.liveClient;
    if (!resolveMemberRoleState && !client) {
      return c.json(
        { error: { code: 'MEMBER_STATE_UNAVAILABLE', message: 'Member state is unavailable' } },
        503,
      );
    }

    let state: MemberRoleState | null = null;
    if (resolveMemberRoleState) {
      state = await resolveMemberRoleState(workspaceId, memberId);
    } else if (client) {
      const [member, founders] = await Promise.all([
        client.from('workspace_members').select('role, status').eq('workspace_id', workspaceId).eq('id', memberId).maybeSingle(),
        client.from('workspace_members').select('id', { count: 'exact', head: true }).eq('workspace_id', workspaceId)
          .eq('role', 'Founder').eq('status', 'active'),
      ]);
      const error = member.error ?? founders.error;
      if (error || founders.count === null) return databaseFailure(c, error);
      if (member.data) state = { member: member.data, activeFounderCount: founders.count };
    }
    if (!state) {
      return c.json(
        { error: { code: 'NOT_FOUND', message: 'Member not found in this workspace' } },
        404,
      );
    }

    const next = { role: update.data.role, status: state.member.status };
    if (!canChangeMember(role, state.member, next, state.activeFounderCount)) {
      return c.json(
        { error: { code: 'FORBIDDEN', message: 'The requested role change is not allowed' } },
        403,
      );
    }

    return c.json({ data: { allowed: true } });
  });

  return routes;
}
