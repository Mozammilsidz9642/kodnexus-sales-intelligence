import {
  canWrite,
  dealSchema,
  emailReplySchema,
  evaluatePreSendCompliance,
  preSendComplianceSchema,
} from '@kodnexus/shared';
import { Hono } from 'hono';
import { createMiddleware } from 'hono/factory';
import { roleContext, type ResolveActor, type RoleContextEnv } from '../middleware/role-context.js';

const replyClassificationPayloadSchema = emailReplySchema.pick({ classification: true });

const requireWriter = createMiddleware<RoleContextEnv>(async (c, next) => {
  const { actorId, workspaceId, role } = c.var.roleContext;
  if (!actorId || !workspaceId || !canWrite(role)) {
    return c.json(
      { error: { code: 'FORBIDDEN', message: 'Outreach and sales validation requires workspace write access' } },
      403,
    );
  }
  await next();
});

export function createOutreachRoutes(resolveActor?: ResolveActor) {
  const withRole = roleContext(resolveActor);

  return new Hono<RoleContextEnv>()
    .post('/outreach/pre-send-check', withRole, requireWriter, async (c) => {
      const payload = await c.req.json<unknown>().catch(() => undefined);
      const input = preSendComplianceSchema.safeParse(payload);
      if (!input.success) {
        return c.json({ canSend: false, blockReasons: ['invalid_compliance_input'] }, 400);
      }

      // This evaluates supplied state without claiming, queueing, or sending a message.
      return c.json(await evaluatePreSendCompliance(input.data));
    })
    .post('/outreach/replies/classify', withRole, requireWriter, async (c) => {
      const payload = await c.req.json<unknown>().catch(() => undefined);
      const reply = replyClassificationPayloadSchema.safeParse(payload);
      if (!reply.success) {
        return c.json(
          { error: { code: 'VALIDATION_ERROR', message: 'Invalid reply classification payload' } },
          400,
        );
      }

      const { classification } = reply.data;
      return c.json({ data: { classification, automaticSuppressionRequired: classification === 'Unsubscribe' } });
    })
    .post('/sales/deals/validate', withRole, requireWriter, async (c) => {
      const payload = await c.req.json<unknown>().catch(() => undefined);
      const deal = dealSchema.safeParse(payload);
      if (!deal.success) {
        return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid deal payload' } }, 400);
      }

      return c.json({ data: deal.data });
    });
}
