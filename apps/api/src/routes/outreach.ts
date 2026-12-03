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
  manualInboundSchema,
  meetingSchema,
  preSendComplianceSchema,
  recipientReviewSchema,
  suppressionEntrySchema,
} from '@kodnexus/shared';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { createMiddleware } from 'hono/factory';
import { databaseFailure, requireLiveWorkspace } from '../lib/live-workspace.js';
import { decodeOutreachWebhook } from '../lib/outreach-webhooks.js';
import { createAdminSupabaseClient } from '../lib/supabase.js';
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
    deliveries: { table: 'outbound_deliveries', newestBy: 'updated_at', columns: 'id,lead_id,draft_id,provider,provider_message_id,delivery_status,attempt_count,sent_at,error_message' },
    inboundEvents: { table: 'outreach_inbound_events', newestBy: 'received_at', columns: 'id,delivery_id,source,kind,received_at' },
    replies: { table: 'email_replies', newestBy: 'received_at', columns: 'id,lead_id,outreach_id,classification,body_excerpt,handled,received_at' },
    suppressions: { table: 'suppression_entries', newestBy: 'created_at', columns: 'id,email_or_domain,reason,source' },
    tasks: { table: tasks.table, newestBy: 'created_at', columns: 'id,lead_id,title,due_date,status,assigned_to_member_id' },
    meetings: { table: meetings.table, newestBy: 'created_at', columns: 'id,lead_id,title,scheduled_at,timezone,meeting_url,status,notes,assigned_to_member_id' },
    deals: { table: deals.table, newestBy: 'created_at', columns: 'id,lead_id,client_name,project_title,estimated_value,currency,proposal_status,negotiation_status,outcome,collected_revenue,delivery_expenses' },
  }));
  routes.post('/outreach/inbound', withRole, requireLiveWorkspace, sales, async (c) => {
    const input = manualInboundSchema.safeParse(await c.req.json().catch(() => undefined));
    if (!input.success) return c.json(invalidPipelinePayload, 400);
    const { deliveryId, eventId, kind, excerpt } = input.data;
    const { data, error } = await c.var.liveClient!.rpc('record_outreach_inbound', {
      scope_id: c.var.roleContext.workspaceId!, target_delivery: deliveryId,
      external_event: eventId, event_kind: kind, excerpt: excerpt ?? null,
    });
    if (error || !data) return databaseFailure(c, error);
    if (data.state === 'unmatched') return c.json(pipelineNotFound, 404);
    return c.json({ data }, data.state === 'duplicate' ? 200 : 201);
  });
  for (const mode of ['relay', 'resend'] as const) {
    routes.post(`/outreach/webhooks/${mode}`, bodyLimit({ maxSize: 32_768 }), async (c) => {
      const env = typeof process === 'undefined' ? undefined : process.env;
      const relaySecret = c.env?.OUTREACH_WEBHOOK_SECRET ?? env?.OUTREACH_WEBHOOK_SECRET;
      const secret = mode === 'resend' ? (c.env?.RESEND_WEBHOOK_SECRET ?? env?.RESEND_WEBHOOK_SECRET ?? relaySecret) : relaySecret;
      if (!secret) return c.json({ error: { code: 'WEBHOOK_UNAVAILABLE' } }, 503);
      const event = await decodeOutreachWebhook(mode, secret, c.req.raw.headers, await c.req.text());
      if (event === 'unauthorized') return c.json({ error: { code: 'INVALID_SIGNATURE' } }, 401);
      if (event === 'invalid') return c.json(invalidPipelinePayload, 400);
      if (event === 'ignored') return c.json({ data: { state: 'ignored' } });
      const client = createAdminSupabaseClient(c.env);
      if (!client) return databaseFailure(c);
      const { data, error } = await client.rpc('ingest_outreach_webhook', {
        provider_key: event.provider, provider_id: event.providerMessageId, event_source: mode,
        external_event: event.eventId, event_kind: event.kind, excerpt: event.excerpt ?? null, recipient: event.recipient,
      });
      // A provider event can arrive before the worker commits the provider's ID.
      if (error || !data || data.state === 'unmatched') return databaseFailure(c, error);
      return c.json({ data });
    });
  }
  routes.post('/outreach/drafts', withRole, requireLiveWorkspace, sales, writePipeline(drafts));
  routes.patch('/outreach/drafts/:id', withRole, requireLiveWorkspace, sales, writePipeline(drafts));
  routes.post('/outreach/recipient-reviews', withRole, requireLiveWorkspace, pipelineWrite(canManageTeam), async (c) => {
    const input = recipientReviewSchema.safeParse(await c.req.json().catch(() => undefined));
    if (!input.success) return c.json(invalidPipelinePayload, 400);
    const { contactId, subscriber, legalBasis, evidence } = input.data;
    const sender = process.env.OUTREACH_FROM_EMAIL?.trim();
    const { data, error } = await c.var.liveClient!.rpc(sender ? 'review_workflow_recipient' : 'review_outreach_recipient', {
      scope_id: c.var.roleContext.workspaceId!, target_contact_id: contactId,
      subscriber, legal_basis: legalBasis, review_evidence: evidence, ...(sender ? { sender } : {}),
    });
    if (error?.code === '23514') return c.json({ error: { code: 'RECIPIENT_REVIEW_CONFLICT',
      message: 'Record the recipient’s email and provenance and review the subscriber type and lawful basis.' } }, 409);
    if (error || !data) return databaseFailure(c, error);
    return c.json({ data: sender ? data : { id: data } }, 201);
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
