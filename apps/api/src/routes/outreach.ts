import {
  canManageTeam,
  canWrite,
  dealSchema,
  draftGenerationSchema,
  emailReplySchema,
  evaluatePreSendCompliance,
  followUpTaskSchema,
  liveApprovalSchema,
  liveDraftSchema,
  meetingSchema,
  preSendComplianceSchema,
  recipientReviewSchema,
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
  const drafts = { table: 'email_drafts_and_queue', schema: liveDraftSchema, immutable: ['leadId'] };
  const tasks = { table: 'follow_up_tasks', schema: followUpTaskSchema, immutable: ['leadId'] };
  const meetings = { table: 'meetings', schema: meetingSchema, immutable: ['leadId'] };
  const deals = { table: 'deals', schema: dealSchema, immutable: ['leadId'] };

  routes.get('/outreach', withRole, requireLiveWorkspace, readPipeline({
    leads: leadRead,
    approvals: { table: 'approval_records', newestBy: 'decided_at', columns: 'id,entity_id,draft_id,stage,decision,snapshot_hash,decided_at,invalidated_at' },
    drafts: { table: drafts.table, newestBy: 'created_at', columns: 'id,lead_id,contact_id,sender_email,recipient_email,subject,body,scheduled_for,status,content_hash,email_approved,sent_at,recipient_source_ref,generation_provider,generation_model,follow_up_angle,personalization_citations' },
    compliance: { table: 'outreach_draft_compliance', newestBy: 'created_at', columns: 'id,block_reason,suppressed' },
    contacts: { table: 'lead_contacts', newestBy: 'created_at', columns: 'id,lead_id,email,source_ref,verification_status' },
    recipientReviews: { table: 'outreach_recipient_reviews', newestBy: 'reviewed_at', columns: 'id,contact_id,email,source_ref,subscriber_type,basis,reviewed_at' },
    draftJobs: { table: 'outreach_draft_jobs', newestBy: 'updated_at', columns: 'id,lead_id,contact_id,status,error_code,next_attempt_at' },
    suppressions: { table: 'suppression_entries', newestBy: 'created_at', columns: 'id,email_or_domain,reason,source' },
    tasks: { table: tasks.table, newestBy: 'created_at', columns: 'id,lead_id,title,due_date,status,assigned_to_member_id' },
    meetings: { table: meetings.table, newestBy: 'created_at', columns: 'id,lead_id,title,scheduled_at,timezone,meeting_url,status,notes,assigned_to_member_id' },
    deals: { table: deals.table, newestBy: 'created_at', columns: 'id,lead_id,client_name,project_title,estimated_value,currency,proposal_status,negotiation_status,outcome,collected_revenue,delivery_expenses' },
  }));
  routes.post('/outreach/drafts', withRole, requireLiveWorkspace, sales, writePipeline(drafts));
  routes.patch('/outreach/drafts/:id', withRole, requireLiveWorkspace, sales, writePipeline(drafts));
  routes.post('/outreach/recipient-reviews', withRole, requireLiveWorkspace, pipelineWrite(canManageTeam), async (c) => {
    const input = recipientReviewSchema.safeParse(await c.req.json().catch(() => undefined));
    if (!input.success) return c.json(invalidPipelinePayload, 400);
    const { contactId, subscriber, legalBasis, evidence } = input.data;
    const { data, error } = await c.var.liveClient!.rpc('review_outreach_recipient', {
      scope_id: c.var.roleContext.workspaceId!, target_contact_id: contactId,
      subscriber, legal_basis: legalBasis, review_evidence: evidence,
    });
    if (error?.code === '23514') return c.json({ error: { code: 'RECIPIENT_REVIEW_CONFLICT',
      message: 'Record the recipient’s email and provenance and review the subscriber type and lawful basis.' } }, 409);
    if (error || !data) return databaseFailure(c, error);
    return c.json({ data: { id: data } }, 201);
  });
  routes.post('/outreach/draft-jobs', withRole, requireLiveWorkspace, sales, async (c) => {
    const input = draftGenerationSchema.safeParse(await c.req.json().catch(() => undefined));
    if (!input.success) return c.json(invalidPipelinePayload, 400);
    const { data, error } = await c.var.liveClient!.rpc('enqueue_outreach_draft', {
      scope_id: c.var.roleContext.workspaceId!, target_contact_id: input.data.contactId, sender: input.data.senderEmail,
    });
    if (error?.code === '23514') return c.json({ error: { code: 'DRAFTING_BLOCKED',
      message: 'Drafting requires Stage A, saved AI research, an active campaign and a cleared recipient.',
      reason: error.details } }, 409);
    if (error || !data) return databaseFailure(c, error);
    return c.json({ data }, 202);
  });
  routes.post('/outreach/approvals', withRole, requireLiveWorkspace, pipelineWrite(canManageTeam), async (c) => {
    const input = liveApprovalSchema.safeParse(await c.req.json().catch(() => undefined));
    if (!input.success || input.data.stage !== 'email_approval') return c.json(invalidPipelinePayload, 400);
    const { leadId, draftId, snapshotHash, stage } = input.data;
    const { data, error } = await c.var.liveClient!.rpc('record_pipeline_approval', {
      scope_id: c.var.roleContext.workspaceId!, target_lead_id: leadId, approval_stage: stage,
      target_draft_id: draftId, expected_hash: snapshotHash,
    });
    if (error?.code === '23514') return c.json({ error: { code: 'APPROVAL_CONFLICT',
      message: 'Stage B requires a current Stage A approval, eligible recipient and draft snapshot.' } }, 409);
    if (error || !data) return databaseFailure(c, error);
    return c.json({ data: { id: data } }, 201);
  });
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
