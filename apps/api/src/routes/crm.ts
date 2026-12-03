import {
  assigneeCandidateSchema,
  canManageTeam,
  canWrite,
  createEmailSnapshotHash,
  discoveredLeadSchema,
  emailSnapshotSchema,
  evaluateApprovalState,
  leadAssignmentCriteriaSchema,
  leadTagSchema,
  liveApprovalSchema,
  liveLeadUpdateSchema,
  liveNoteSchema,
  selectBestAssignee,
  snapshotHashSchema,
  workflowReviewSchema,
} from '@kodnexus/shared';
import { Hono } from 'hono';
import { createMiddleware } from 'hono/factory';
import { crmReviewPayload, databaseFailure, requireLiveWorkspace } from '../lib/live-workspace.js';
import { canManageSales, invalidPipelinePayload, leadRead, pipelineWrite, readPipeline, writePipeline } from '../lib/pipeline-persistence.js';
import { roleContext, type ResolveActor, type RoleContextEnv } from '../middleware/role-context.js';

const assignmentPayloadSchema = leadAssignmentCriteriaSchema.pick({}).extend({
  candidates: assigneeCandidateSchema.array(),
  leadContext: leadAssignmentCriteriaSchema,
});

const flagSchema = discoveredLeadSchema.shape.archived.removeDefault();
const approvalPayloadSchema = emailSnapshotSchema.partial().extend({
  leadApproved: flagSchema,
  archived: flagSchema,
  doNotContact: flagSchema,
  emailApproved: flagSchema,
  approvedSnapshotHash: snapshotHashSchema.nullish(),
});

const requireWriter = createMiddleware<RoleContextEnv>(async (c, next) => {
  const { actorId, workspaceId, role } = c.var.roleContext;
  if (!actorId || !workspaceId || !canWrite(role)) {
    return c.json(
      { error: { code: 'FORBIDDEN', message: 'CRM evaluation requires workspace write access' } },
      403,
    );
  }
  await next();
});

export function createCrmRoutes(resolveActor?: ResolveActor) {
  const routes = new Hono<RoleContextEnv>();
  const withRole = roleContext(resolveActor);
  const operator = pipelineWrite();

  routes.get('/crm', withRole, requireLiveWorkspace, readPipeline({
    leads: { ...leadRead, columns: `${leadRead.columns},city,region_state` },
    members: { table: 'workspace_members', columns: 'id,full_name,email,role,status' },
    notes: { table: 'lead_notes', newestBy: 'created_at', columns: 'id,lead_id,body,author_member_id,created_at' },
    tags: { table: 'lead_tags', columns: 'id,lead_id,tag_label' },
    activities: { table: 'lead_activity_events', newestBy: 'created_at', columns: 'id,lead_id,description,event_type,created_at' },
    approvals: { table: 'approval_records', newestBy: 'decided_at', columns: 'id,entity_id,draft_id,stage,decision,snapshot_hash,decided_at,invalidated_at' },
    research: { table: 'company_research', newestBy: 'updated_at', columns: 'id,lead_id,summary,recommended_angle,opportunity_score,service_fit_score,confidence_score,verified_website_url,qualification_status,source_urls,grounding:raw_evidence_json->grounding,evidence_sources:raw_evidence_json->sources,officer_provenance:raw_evidence_json->registry,domain_mail:raw_evidence_json->domainMail' },
    registrySources: { table: 'lead_source_records', columns: 'id,lead_id,provider_key,external_id,source_url,sic_codes:metadata_json->sicCodes' },
    researchJobs: { table: 'research_jobs', newestBy: 'updated_at', columns: 'id,lead_id,status,error_code,next_attempt_at' },
    contacts: { table: 'lead_contacts', newestBy: 'created_at', columns: 'id,lead_id,full_name,designation,email,source_ref,verification_status,mailbox_confirmed,mx_status,mx_checked_at,public_source_evidence' },
    recipientReviews: { table: 'outreach_recipient_reviews', newestBy: 'reviewed_at', columns: 'id,lead_id,contact_id,email,source_ref,subscriber_type,basis,reviewed_by,reviewed_at' },
    drafts: { table: 'email_drafts_and_queue', newestBy: 'created_at', columns: 'id,lead_id,contact_id,sender_email,recipient_email,subject,body,scheduled_for,status,content_hash,email_approved' },
  }, crmReviewPayload));
  routes.patch('/crm/leads/:id', withRole, requireLiveWorkspace, operator,
    writePipeline({ table: 'leads', schema: liveLeadUpdateSchema }));
  routes.post('/crm/notes', withRole, requireLiveWorkspace, operator, writePipeline({
    table: 'lead_notes', schema: liveNoteSchema, additional: async (c) => {
      const actor = c.var.roleContext;
      const member = await c.var.liveClient!.from('workspace_members').select('id').eq('workspace_id', actor.workspaceId!)
        .eq('user_id', actor.actorId!).eq('status', 'active').maybeSingle();
      return member.data && !member.error ? { author_member_id: member.data.id } : null;
    },
  }));
  routes.post('/crm/tags', withRole, requireLiveWorkspace, pipelineWrite(canManageSales),
    writePipeline({ table: 'lead_tags', schema: leadTagSchema }));
  routes.post('/crm/workflow-review', withRole, requireLiveWorkspace, pipelineWrite(canManageTeam), async (c) => {
    const input = workflowReviewSchema.safeParse(await c.req.json().catch(() => undefined));
    if (!input.success) return c.json(invalidPipelinePayload, 400);
    const { action, items } = input.data;
    if (new Set(items.map(({ id }) => id)).size !== items.length) return c.json(invalidPipelinePayload, 400);
    const { data, error } = await c.var.liveClient!.rpc('review_workflow_items', {
      scope_id: c.var.roleContext.workspaceId, action_name: action, items,
      sender: process.env.OUTREACH_FROM_EMAIL?.trim() || null,
    });
    if (error || !data) return databaseFailure(c, error);
    return c.json({ data });
  });
  routes.post('/crm/approvals', withRole, requireLiveWorkspace, pipelineWrite(canManageTeam), async (c) => {
    const input = liveApprovalSchema.safeParse(await c.req.json().catch(() => undefined));
    if (!input.success) return c.json(invalidPipelinePayload, 400);
    const value = input.data;
    const sender = value.stage === 'lead_approval' ? process.env.OUTREACH_FROM_EMAIL?.trim() : undefined;
    if (sender) {
      const result = await c.var.liveClient!.rpc('approve_workflow_lead', {
        scope_id: c.var.roleContext.workspaceId, target_lead_id: value.leadId, sender,
      });
      if (result.error?.code === '23514') return c.json({ error: { code: 'APPROVAL_CONFLICT',
        message: 'Review the current lead before granting Stage A.' } }, 409);
      if (result.error || !result.data) return databaseFailure(c, result.error);
      return c.json({ data: result.data }, 201);
    }
    const { data, error } = await c.var.liveClient!.rpc('record_pipeline_approval', {
      scope_id: c.var.roleContext.workspaceId, target_lead_id: value.leadId, approval_stage: value.stage,
      ...(value.stage === 'email_approval' ? { target_draft_id: value.draftId, expected_hash: value.snapshotHash } : {}),
    });
    if (error?.code === '23514') return c.json({ error: { code: 'APPROVAL_CONFLICT',
      message: 'Review the current lead and draft. Stage A must be current before Stage B.' } }, 409);
    if (error || !data) return databaseFailure(c, error);
    return c.json({ data: { id: data } }, 201);
  });

  return routes
    .use('/crm/*', roleContext(resolveActor), requireWriter)
    .post('/crm/assign-lead', async (c) => {
      const payload = await c.req.json<unknown>().catch(() => undefined);
      const assignment = assignmentPayloadSchema.safeParse(payload);
      if (!assignment.success) {
        return c.json(
          { error: { code: 'VALIDATION_ERROR', message: 'Invalid lead assignment payload' } },
          400,
        );
      }

      const { candidates, leadContext } = assignment.data;
      const assignee = selectBestAssignee(candidates, leadContext) ?? null;
      return c.json({ data: { assignee } });
    })
    .post('/crm/approvals/evaluate', async (c) => {
      const payload = await c.req.json<unknown>().catch(() => undefined);
      const approval = approvalPayloadSchema.safeParse(payload);
      if (!approval.success) {
        return c.json(
          { error: { code: 'VALIDATION_ERROR', message: 'Invalid approval evaluation payload' } },
          400,
        );
      }

      const { leadApproved, archived, doNotContact, emailApproved, approvedSnapshotHash, ...email } =
        approval.data;
      if (emailApproved && !approvedSnapshotHash) {
        return c.json(
          { error: { code: 'VALIDATION_ERROR', message: 'An approved email requires an approvedSnapshotHash' } },
          400,
        );
      }

      let currentHash: string | null = null;
      if (Object.values(email).some((field) => field != null)) {
        const snapshot = emailSnapshotSchema.safeParse(email);
        if (!snapshot.success) {
          return c.json(
            { error: { code: 'VALIDATION_ERROR', message: 'Provide all critical email fields together' } },
            400,
          );
        }
        currentHash = await createEmailSnapshotHash(snapshot.data);
      }

      // The flags describe a proposed state. They do not create or authenticate review records.
      const decision = { decision: 'approved', decidedAt: '1970-01-01T00:00:00Z', invalidatedAt: null } as const;
      const state = evaluateApprovalState({
        pipelineStage: doNotContact ? 'Do Not Contact' : 'Qualified',
        archived,
        leadApproval: leadApproved ? { ...decision, stage: 'lead_approval' } : null,
        emailApproval: emailApproved && approvedSnapshotHash
          ? { ...decision, stage: 'email_approval', snapshotHash: approvedSnapshotHash }
          : null,
        currentHash,
      });

      return c.json({ data: { ...state, currentHash } });
    });
}
