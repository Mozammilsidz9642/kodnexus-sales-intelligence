import type { Context } from 'hono';
import { createMiddleware } from 'hono/factory';
import type { RoleContextEnv } from '../middleware/role-context.js';

export const requireLiveWorkspace = createMiddleware<RoleContextEnv>(async (c, next) => {
  c.header('Cache-Control', 'no-store');
  if (!c.req.header('Authorization')) return c.json({ error: { code: 'UNAUTHORIZED', message: 'A Bearer token is required' } }, 401, { 'WWW-Authenticate': 'Bearer' });
  if (!c.var.liveClient || !c.var.roleContext.workspaceId) {
    return c.json({ error: { code: 'LIVE_WORKSPACE_REQUIRED', message: 'A verified live workspace is required' } }, 403);
  }
  await next();
});

export function databaseFailure(c: Context<RoleContextEnv>, error?: { code?: string } | null) {
  switch (error?.code) {
    case '42501': return c.json({ error: { code: 'FORBIDDEN', message: 'This action is not allowed in this workspace' } }, 403);
    case '23505': return c.json({ error: { code: 'CONFLICT', message: 'A matching record already exists' } }, 409);
    case '40P01':
    case '40001': return c.json({ error: { code: 'CONFLICT', message: 'The record changed concurrently. Reload and try again' } }, 409);
    case '23514':
    case '23503': return c.json({ error: { code: 'CONFLICT', message: 'The change conflicts with a workspace rule or related record' } }, 409);
    default: return c.json({ error: { code: 'DATABASE_UNAVAILABLE', message: 'Workspace data is temporarily unavailable' } }, 503);
  }
}
