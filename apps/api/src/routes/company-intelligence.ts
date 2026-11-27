import {
  campaignSchema,
  canManageTeam,
  canWrite,
  companyOfferingSchema,
  companyProfileSchema,
  icpProfileSchema,
  type Role,
} from '@kodnexus/shared';
import { Hono, type Context } from 'hono';
import { createMiddleware } from 'hono/factory';
import { extractPageSummaryFromHtml, validatePublicTargetUrl } from '../lib/safe-url.js';
import { roleContext, type ResolveActor, type RoleContextEnv } from '../middleware/role-context.js';

export type CompanyIntelligenceOptions = {
  resolveActor?: ResolveActor;
  /** Supplies local fixture HTML for previews. The default app has no network loader. */
  getPreviewHtml?: (websiteUrl: string) => string | null | Promise<string | null>;
};

function requireWriter(allowed?: (role: Role) => boolean) {
  return createMiddleware<RoleContextEnv>(async (c, next) => {
    const actor = c.var.roleContext;
    if (
      !actor.actorId ||
      !actor.workspaceId ||
      !canWrite(actor.role) ||
      (allowed && !allowed(actor.role))
    ) {
      return c.json(
        { error: { code: 'FORBIDDEN', message: 'This action requires workspace write access' } },
        403,
      );
    }

    await next();
  });
}

type DraftSchema = typeof companyOfferingSchema | typeof icpProfileSchema | typeof campaignSchema;

function validateDraft(schema: DraftSchema) {
  return async (c: Context<RoleContextEnv>) => {
    const payload = await c.req.json<unknown>().catch(() => undefined);
    const result = schema.safeParse(payload);
    if (!result.success) {
      return c.json(
        { error: { code: 'VALIDATION_ERROR', message: 'Invalid company intelligence payload' } },
        400,
      );
    }

    return c.json({ data: result.data });
  };
}

export function createCompanyIntelligenceRoutes({
  resolveActor,
  getPreviewHtml,
}: CompanyIntelligenceOptions) {
  const routes = new Hono<RoleContextEnv>();
  const withRole = roleContext(resolveActor);
  const planCampaigns = requireWriter((role) => canManageTeam(role) || role === 'Business Developer');

  routes.post('/company-profile/analyze', withRole, requireWriter(), async (c) => {
    const payload = await c.req.json<{ websiteUrl?: unknown }>().catch(() => undefined);
    const input = companyProfileSchema.shape.websiteUrl.safeParse(payload?.websiteUrl);
    const target = input.success ? validatePublicTargetUrl(input.data) : null;
    if (!target) {
      return c.json(
        {
          error: {
            code: 'VALIDATION_ERROR',
            message: 'A public HTTP or HTTPS websiteUrl is required',
          },
        },
        400,
      );
    }

    const websiteUrl = target.href;
    const html = await getPreviewHtml?.(websiteUrl);
    const signals = typeof html === 'string' ? extractPageSummaryFromHtml(html, target) : null;
    return c.json({ data: { websiteUrl, fetched: false, signals } });
  });

  routes.post(
    '/company-offerings',
    withRole,
    requireWriter(canManageTeam),
    validateDraft(companyOfferingSchema),
  );
  routes.post('/icp-profiles', withRole, planCampaigns, validateDraft(icpProfileSchema));
  routes.post('/campaigns', withRole, planCampaigns, validateDraft(campaignSchema));

  return routes;
}
