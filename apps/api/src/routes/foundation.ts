import {
  canAssignRole,
  canChangeMember,
  canManageTeam,
  teamMemberRoleUpdateSchema,
  workspaceSettingsSchema,
  type MemberStatus,
  type Role,
} from '@kodnexus/shared';
import { Hono } from 'hono';
import {
  parseUuid,
  roleContext,
  type ResolveActor,
  type RoleContextEnv,
} from '../middleware/role-context.js';

type MemberRoleState = {
  member: { role: Role; status: MemberStatus };
  activeFounderCount: number;
};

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

  routes.post('/workspace/settings', withRole, async (c) => {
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

    return c.json({ data: settings.data });
  });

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

    if (!resolveMemberRoleState) {
      return c.json(
        { error: { code: 'MEMBER_STATE_UNAVAILABLE', message: 'Member state is unavailable' } },
        503,
      );
    }

    const state = await resolveMemberRoleState(workspaceId, memberId);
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
