import { roleSchema, teamMemberCreateSchema, type Role } from '@kodnexus/shared';
import { createMiddleware } from 'hono/factory';

type VerifiedActor = {
  actorId: string;
  workspaceId: string;
  role: Role;
};

type RoleContext = VerifiedActor | { role: 'Viewer'; actorId?: never; workspaceId?: never };

export type RoleContextEnv = { Variables: { roleContext: RoleContext } };

/** Resolve the caller from verified credentials and an active membership in the requested workspace. */
export type ResolveActor = (
  request: Request,
  workspaceId: string,
) => VerifiedActor | null | Promise<VerifiedActor | null>;

export function parseUuid(value: unknown): string | undefined {
  const result = teamMemberCreateSchema.shape.userId.safeParse(value);
  return result.success ? result.data.toLowerCase() : undefined;
}

export function roleContext(resolveActor?: ResolveActor) {
  return createMiddleware<RoleContextEnv>(async (c, next) => {
    c.set('roleContext', { role: 'Viewer' });

    const workspaceId = parseUuid(c.req.header('x-workspace-id'));
    if (workspaceId && resolveActor) {
      const actor = await resolveActor(c.req.raw, workspaceId);
      const actorId = parseUuid(actor?.actorId);
      const role = roleSchema.safeParse(actor?.role);
      const claimedActorId = c.req.header('x-actor-id');
      const claimedRole = c.req.header('x-actor-role');

      // Optional caller claims can only constrain the verified context.
      if (
        actorId &&
        parseUuid(actor?.workspaceId) === workspaceId &&
        role.success &&
        (claimedActorId === undefined || parseUuid(claimedActorId) === actorId) &&
        (claimedRole === undefined || claimedRole === role.data)
      ) {
        c.set('roleContext', { actorId, workspaceId, role: role.data });
      }
    }

    await next();
  });
}
