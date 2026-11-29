import {
  canWrite,
  dealSchema,
  emailReplySchema,
  evaluatePreSendCompliance,
  followUpTaskSchema,
  liveDraftSchema,
  meetingSchema,
  preSendComplianceSchema,
  suppressionEntrySchema,
} from '@kodnexus/shared';
import { Hono } from 'hono';
import { createMiddleware } from 'hono/factory';
import { databaseFailure, requireLiveWorkspace } from '../lib/live-workspace.js';
import { canManageSales, invalidPipelinePayload, leadRead, pipelineNotFound, pipelineWrite, readPipeline, writePipeline } from '../lib/pipeline-persistence.js';
import { parseUuid, roleContext, type ResolveActor, type RoleContextEnv } from '../middleware/role-context.js';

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
  const routes = new Hono<RoleContextEnv>();
  const sales = pipelineWrite(canManageSales);
  const drafts = { table: 'email_drafts_and_queue', schema: liveDraftSchema, immutable: ['leadId', 'contactId'] };
  const tasks = { table: 'follow_up_tasks', schema: followUpTaskSchema, immutable: ['leadId'] };
  const meetings = { table: 'meetings', schema: meetingSchema, immutable: ['leadId'] };
  const deals = { table: 'deals', schema: dealSchema, immutable: ['leadId'] };

  routes.get('/outreach', withRole, requireLiveWorkspace, readPipeline({
    leads: leadRead,
    approvals: { table: 'approval_records', newestBy: 'decided_at', columns: 'id,entity_id,stage,decision,decided_at,invalidated_at' },
    drafts: { table: drafts.table, newestBy: 'created_at', columns: 'id,lead_id,contact_id,sender_email,recipient_email,subject,body,scheduled_for,status,content_hash,email_approved,sent_at' },
    suppressions: { table: 'suppression_entries', newestBy: 'created_at', columns: 'id,email_or_domain,reason,source' },
    tasks: { table: tasks.table, newestBy: 'created_at', columns: 'id,lead_id,title,due_date,status,assigned_to_member_id' },
    meetings: { table: meetings.table, newestBy: 'created_at', columns: 'id,lead_id,title,scheduled_at,timezone,meeting_url,status,notes,assigned_to_member_id' },
    deals: { table: deals.table, newestBy: 'created_at', columns: 'id,lead_id,client_name,project_title,estimated_value,currency,proposal_status,negotiation_status,outcome,collected_revenue,delivery_expenses' },
  }));
  routes.post('/outreach/drafts', withRole, requireLiveWorkspace, sales, writePipeline(drafts));
  routes.patch('/outreach/drafts/:id', withRole, requireLiveWorkspace, sales, writePipeline(drafts));
  for (const command of ['queue', 'cancel'] as const) {
    routes.post(`/outreach/drafts/:id/${command}`, withRole, requireLiveWorkspace, sales, async (c) => {
      const id = parseUuid(c.req.param('id'));
      if (!id) return c.json(invalidPipelinePayload, 400);
      const { data, error } = await c.var.liveClient!.rpc('request_pipeline_dispatch', {
        scope_id: c.var.roleContext.workspaceId, target_draft_id: id, command,
      });
      if (error?.code === '23514') return c.json({ error: { code: 'QUEUE_CONFLICT', message: command === 'queue'
        ? 'Queueing requires current approvals, legal eligibility, a permitted recipient, and available workspace capacity.'
        : 'Only queued requests can be cancelled.' } }, 409);
      if (error) return databaseFailure(c, error);
      if (!data) return c.json(pipelineNotFound, 404);
      return c.json({ data: { id } });
    });
  }
  routes.post('/outreach/suppressions', withRole, requireLiveWorkspace, sales,
    writePipeline({ table: 'suppression_entries', schema: suppressionEntrySchema }));
  routes.delete('/outreach/suppressions/:id', withRole, requireLiveWorkspace, sales, async (c) => {
    const id = parseUuid(c.req.param('id'));
    if (!id) return c.json(invalidPipelinePayload, 400);
    const { data, error } = await c.var.liveClient!.from('suppression_entries').delete()
      .eq('workspace_id', c.var.roleContext.workspaceId!).eq('id', id).select('id').maybeSingle();
    if (error) return databaseFailure(c, error);
    if (!data) return c.json(pipelineNotFound, 404);
    return c.json({ data });
  });
  for (const [name, resource] of Object.entries({ tasks, meetings, deals })) {
    routes.post(`/outreach/${name}`, withRole, requireLiveWorkspace, sales, writePipeline(resource));
    routes.patch(`/outreach/${name}/:id`, withRole, requireLiveWorkspace, sales, writePipeline(resource));
  }

  return routes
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
