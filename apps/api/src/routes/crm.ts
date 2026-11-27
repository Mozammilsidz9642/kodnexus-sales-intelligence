import {
  assigneeCandidateSchema,
  canWrite,
  createEmailSnapshotHash,
  discoveredLeadSchema,
  emailSnapshotSchema,
  evaluateApprovalState,
  leadAssignmentCriteriaSchema,
  selectBestAssignee,
  snapshotHashSchema,
} from '@kodnexus/shared';
import { Hono } from 'hono';
import { createMiddleware } from 'hono/factory';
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
  return new Hono<RoleContextEnv>()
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
