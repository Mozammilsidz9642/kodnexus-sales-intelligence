import {
  aiProviderQuotaSchema,
  aiProviderSchema,
  canWrite,
  dnsMxCheckSchema,
  researchFindingSchema,
  researchScoresSchema,
} from '@kodnexus/shared';
import { Hono } from 'hono';
import { createMiddleware } from 'hono/factory';
import { roleContext, type ResolveActor, type RoleContextEnv } from '../middleware/role-context.js';

const findingsPayloadSchema = researchScoresSchema.extend({
  evidence: researchFindingSchema.shape.evidence,
  ...dnsMxCheckSchema.shape,
});

const remainingCountSchema = aiProviderQuotaSchema.shape.requestsUsed.removeDefault();

type QuotaCheckInput = {
  primaryProvider?: unknown;
  allowFallback?: unknown;
  remaining?: { gemini?: unknown; groq?: unknown };
};

const requireWriter = createMiddleware<RoleContextEnv>(async (c, next) => {
  const { actorId, workspaceId, role } = c.var.roleContext;
  if (!actorId || !workspaceId || !canWrite(role)) {
    return c.json(
      { error: { code: 'FORBIDDEN', message: 'Research validation requires workspace write access' } },
      403,
    );
  }
  await next();
});

export function createResearchRoutes(resolveActor?: ResolveActor) {
  return new Hono<RoleContextEnv>()
    .use('/research/*', roleContext(resolveActor), requireWriter)
    .post('/research/findings/validate', async (c) => {
      const payload = await c.req.json<unknown>().catch(() => undefined);
      const result = findingsPayloadSchema.safeParse(payload);
      if (!result.success) {
        return c.json(
          { error: { code: 'VALIDATION_ERROR', message: 'Invalid research findings payload' } },
          400,
        );
      }

      const { mxValid, mailboxConfirmed, mailboxConfirmation, ...findings } = result.data;
      const verification = dnsMxCheckSchema.safeParse({ mxValid, mailboxConfirmed, mailboxConfirmation });
      if (!verification.success) {
        return c.json(
          {
            error: {
              code: 'INVALID_MAILBOX_CONFIRMATION',
              message: 'Mailbox confirmation requires separate confirmation evidence',
            },
          },
          400,
        );
      }

      return c.json({ data: { ...findings, ...verification.data } });
    })
    .post('/research/quota-check', async (c) => {
      const payload = await c.req.json<QuotaCheckInput>().catch(() => undefined);
      const primary = aiProviderSchema.safeParse(payload?.primaryProvider);
      const allowFallback = payload?.allowFallback;
      const gemini = remainingCountSchema.safeParse(payload?.remaining?.gemini);
      const groq = remainingCountSchema.safeParse(payload?.remaining?.groq);
      if (!primary.success || typeof allowFallback !== 'boolean' || !gemini.success || !groq.success) {
        return c.json(
          { error: { code: 'VALIDATION_ERROR', message: 'Invalid research quota check payload' } },
          400,
        );
      }

      const remaining = { gemini: gemini.data, groq: groq.data };
      const fallback = primary.data === 'gemini' ? 'groq' : 'gemini';

      // This is advisory. The worker still has to reserve quota before making a call.
      if (remaining[primary.data] > 0) {
        return c.json({ data: { decision: 'primary', provider: primary.data, shouldPauseJob: false } });
      }
      if (allowFallback && remaining[fallback] > 0) {
        return c.json({ data: { decision: 'fallback', provider: fallback, shouldPauseJob: false } });
      }
      return c.json({ data: { decision: 'pause', provider: null, shouldPauseJob: true } });
    });
}
