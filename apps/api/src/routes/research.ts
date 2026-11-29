import {
  aiProviderQuotaSchema,
  aiProviderSchema,
  canWrite,
  canManageTeam,
  dnsMxCheckSchema,
  researchFindingSchema,
  researchScoresSchema,
  liveContactSchema,
  liveQuotaSchema,
} from '@kodnexus/shared';
import { Hono } from 'hono';
import { createMiddleware } from 'hono/factory';
import { requireLiveWorkspace } from '../lib/live-workspace.js';
import { leadRead, pipelineWrite, readPipeline, writePipeline } from '../lib/pipeline-persistence.js';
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
  const routes = new Hono<RoleContextEnv>();
  const withRole = roleContext(resolveActor);
  const operator = pipelineWrite();
  const manager = pipelineWrite(canManageTeam);
  const finding = { table: 'company_research_findings', schema: researchFindingSchema,
    immutable: ['leadId'], fields: { detectedGaps: 'detected_gaps_json', evidence: 'evidence_json' } };
  const quota = { table: 'ai_provider_quotas', schema: liveQuotaSchema, immutable: ['provider', 'windowType'] };
  const contact = { table: 'lead_contacts', schema: liveContactSchema, immutable: ['leadId', 'email'] };

  routes.get('/research', withRole, requireLiveWorkspace, readPipeline({
    leads: leadRead,
    findings: { table: finding.table, newestBy: 'created_at', columns: 'id,lead_id,provider_used,business_summary,opportunity_score,service_fit_score,confidence_score,contact_quality_score,detected_gaps_json,recommended_service_id,evidence_json' },
    quotas: { table: quota.table, columns: 'id,provider,window_type,requests_used,requests_limit,tokens_used,resets_at' },
    contacts: { table: contact.table, newestBy: 'created_at', columns: 'id,lead_id,full_name,designation,email,mx_valid,mailbox_confirmed,verification_status,source_ref' },
  }));
  routes.post('/research/findings', withRole, requireLiveWorkspace, operator, writePipeline(finding));
  routes.patch('/research/findings/:id', withRole, requireLiveWorkspace, operator, writePipeline(finding));
  routes.post('/research/quotas', withRole, requireLiveWorkspace, manager, writePipeline(quota));
  routes.patch('/research/quotas/:id', withRole, requireLiveWorkspace, manager, writePipeline(quota));
  routes.post('/research/contacts', withRole, requireLiveWorkspace, operator, writePipeline(contact));
  routes.patch('/research/contacts/:id', withRole, requireLiveWorkspace, operator, writePipeline(contact));

  return routes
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
