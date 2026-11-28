import {
  teamMemberCreateSchema, workspaceAccessSchema, workspaceCreateSchema, workspaceListSchema,
} from '@kodnexus/shared';
import { Hono } from 'hono';
import { createMiddleware } from 'hono/factory';
import type { SupabaseClient, User } from '@supabase/supabase-js';
import {
  createAdminSupabaseClient, createUserSupabaseClient, isSupabaseConfigured, type SupabaseEnv,
} from '../lib/supabase.js';

type Env = { Bindings: SupabaseEnv; Variables: { client: SupabaseClient; user: User } };
const unavailable = { error: { code: 'WORKSPACES_UNAVAILABLE', message: 'Workspace service is unavailable' } };
const unauthorized = { error: { code: 'UNAUTHORIZED', message: 'A valid Bearer token is required' } };
const requireUser = createMiddleware<Env>(async (c, next) => {
  c.header('Cache-Control', 'no-store');
  const token = /^Bearer\s+([^\s,]+)$/i.exec(c.req.header('Authorization') ?? '')?.[1];
  if (!token) return c.json(unauthorized, 401, { 'WWW-Authenticate': 'Bearer' });
  if (!isSupabaseConfigured(c.env)) return c.json(unavailable, 503);

  try {
    const client = createUserSupabaseClient(token, c.env);
    if (!client) return c.json(unavailable, 503);
    const { data, error } = await client.auth.getUser(token);
    if (error && (error.status === 0 || (error.status ?? 0) >= 500)) return c.json(unavailable, 503);
    if (error || !teamMemberCreateSchema.shape.userId.safeParse(data.user?.id).success || !data.user) {
      return c.json(unauthorized, 401, { 'WWW-Authenticate': 'Bearer' });
    }
    c.set('client', client);
    c.set('user', data.user);
  } catch {
    return c.json(unavailable, 503);
  }
  await next();
});

export const workspaces = new Hono<Env>()
  .get('/', requireUser, async (c) => {
    try {
      const { data, error } = await c.var.client.from('workspace_members')
        .select('id, workspace_id, user_id, role, status, workspace:workspaces!inner(id, name, slug)')
        .eq('user_id', c.var.user.id).eq('status', 'active').order('workspace_id');
      if (error || !data) return c.json(unavailable, 503);
      const result = workspaceListSchema.safeParse({ workspaces: data.map((row) => ({
        workspace: row.workspace,
        membership: {
          id: row.id, workspaceId: row.workspace_id, userId: row.user_id, role: row.role, status: row.status,
        },
      })) });
      if (!result.success) return c.json(unavailable, 503);
      return c.json(result.data);
    } catch {
      return c.json(unavailable, 503);
    }
  })
  .post('/', requireUser, async (c) => {
    const input = workspaceCreateSchema.safeParse(await c.req.json().catch(() => undefined));
    if (!input.success) return c.json({ error: {
      code: 'VALIDATION_ERROR', message: 'Enter a name and a valid lowercase workspace slug',
    } }, 400);
    const { id, email } = c.var.user;
    if (!email) return c.json({ error: {
      code: 'EMAIL_REQUIRED', message: 'An email address is required to create a workspace',
    } }, 403);

    try {
      const admin = createAdminSupabaseClient(c.env);
      if (!admin) return c.json(unavailable, 503);
      const { data, error } = await admin.rpc('create_workspace_with_founder', {
        workspace_name: input.data.name, workspace_slug: input.data.slug,
        founder_user_id: id, founder_email: email,
      });
      if (error?.code === '23505') return c.json({ error: {
        code: 'SLUG_TAKEN', message: 'That workspace slug is already in use',
      } }, 409);
      const result = workspaceAccessSchema.safeParse(data);
      if (error || !result.success || result.data.membership.userId !== id || result.data.membership.role !== 'Founder') {
        return c.json(unavailable, 503);
      }
      return c.json(result.data, 201);
    } catch {
      return c.json(unavailable, 503);
    }
  });
