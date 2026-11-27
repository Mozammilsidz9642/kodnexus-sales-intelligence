import { canWrite, discoveryRunSchema, evaluateDiscoveryEligibility } from '@kodnexus/shared';
import { Hono } from 'hono';
import { roleContext, type ResolveActor, type RoleContextEnv } from '../middleware/role-context.js';

export function createDiscoveryRoutes(resolveActor?: ResolveActor) {
  return new Hono<RoleContextEnv>().post(
    '/discovery/validate-run',
    roleContext(resolveActor),
    async (c) => {
      const { actorId, workspaceId, role } = c.var.roleContext;
      if (!actorId || !workspaceId || !canWrite(role)) {
        return c.json(
          { error: { code: 'FORBIDDEN', message: 'Discovery validation requires workspace write access' } },
          403,
        );
      }

      const payload = await c.req.json<unknown>().catch(() => undefined);
      const run = discoveryRunSchema.safeParse(payload);
      if (!run.success) {
        return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid discovery run payload' } }, 400);
      }

      const eligibility = evaluateDiscoveryEligibility(run.data);
      if (!eligibility.eligible) {
        const { code, message } = eligibility;
        return c.json({ error: { code, message } }, 400);
      }

      return c.json({ data: eligibility });
    },
  );
}
