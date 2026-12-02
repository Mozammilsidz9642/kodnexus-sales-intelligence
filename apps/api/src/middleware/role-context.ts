import { roleSchema, teamMemberCreateSchema, type Role } from '@kodnexus/shared';
import { createMiddleware } from 'hono/factory';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createUserSupabaseClient, isSupabaseConfigured, type SupabaseEnv } from '../lib/supabase.js';

type VerifiedActor = {
  actorId: string;
  workspaceId: string;
  role: Role;
};

type RoleContext = (VerifiedActor & { actorRole: Role }) | {
  role: 'Viewer'; actorId?: never; workspaceId?: never; actorRole?: never;
};

export type RoleContextEnv = { Bindings: SupabaseEnv; Variables: { roleContext: RoleContext; liveClient?: SupabaseClient } };

/** Resolve the caller from verified credentials and an active membership in the requested workspace. */
export type ResolveActor = (
  request: Request,
  workspaceId: string,
) => VerifiedActor | null | Promise<VerifiedActor | null>;

export function parseUuid(value: unknown): string | undefined {
  const result = teamMemberCreateSchema.shape.userId.safeParse(value);
  return result.success ? result.data.toLowerCase() : undefined;
}

const invalidSession = { status: 401, code: 'UNAUTHORIZED', message: 'A valid Bearer token is required' } as const;
const forbidden = { status: 403, code: 'FORBIDDEN', message: 'Active workspace membership is required' } as const;
const unavailable = { status: 503, code: 'AUTH_UNAVAILABLE', message: 'Workspace authentication is unavailable' } as const;

async function verifySupabaseActor(authorization: string, workspaceId: string | undefined, env: SupabaseEnv) {
  const token = /^Bearer\s+([^\s,]+)$/i.exec(authorization)?.[1];
  if (!token) return invalidSession;

  try {
    const client = createUserSupabaseClient(token, env);
    if (!client) return unavailable;

    const { data, error } = await client.auth.getUser(token);
    if (error && (error.status === 0 || (error.status ?? 0) >= 500)) return unavailable;
    const actorId = parseUuid(data.user?.id);
    if (error || !actorId) return invalidSession;
    if (!workspaceId) return forbidden;

    const membership = await client.from('workspace_members')
      .select('role')
      .eq('workspace_id', workspaceId)
      .eq('user_id', actorId)
      .eq('status', 'active')
      .maybeSingle();
    if (membership.error) return unavailable;

    const role = roleSchema.safeParse(membership.data?.role);
    if (!role.success) return forbidden;
    return { actor: { workspaceId, actorId, role: role.data }, client };
  } catch {
    return unavailable;
  }
}

export function roleContext(resolveActor?: ResolveActor) {
  return createMiddleware<RoleContextEnv>(async (c, next) => {
    c.set('roleContext', { role: 'Viewer' });

    const workspaceId = parseUuid(c.req.header('x-workspace-id'));
    const authorization = c.req.header('Authorization');
    let actor: VerifiedActor | null = null;
    let liveClient: SupabaseClient | undefined;
    if (resolveActor && workspaceId) {
      actor = await resolveActor(c.req.raw, workspaceId);
    } else if (!resolveActor && authorization !== undefined && isSupabaseConfigured(c.env)) {
      const result = await verifySupabaseActor(authorization, workspaceId, c.env);
      if ('status' in result) {
        const { status, code, message } = result;
        c.header('Cache-Control', 'no-store');
        if (status === 401) c.header('WWW-Authenticate', 'Bearer');
        return c.json({ error: { code, message } }, status);
      }
      actor = result.actor;
      liveClient = result.client;
    }

    if (workspaceId && actor) {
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
        c.set('roleContext', { actorId, workspaceId, role: role.data, actorRole: role.data });
        if (liveClient) c.set('liveClient', liveClient);
      }
    }

    await next();
  });
}
