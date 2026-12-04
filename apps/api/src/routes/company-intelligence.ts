import {
  campaignSchema,
  canManageTeam,
  canWrite,
  companyOfferingSchema,
  companyProfileFieldsSchema,
  companyProfileSchema,
  icpProfileSchema,
  icpFiltersSchema,
  type Role,
} from '@kodnexus/shared';
import { Hono, type Context } from 'hono';
import { createMiddleware } from 'hono/factory';
import { databaseFailure, requireLiveWorkspace } from '../lib/live-workspace.js';
import { extractPageSummaryFromHtml, validatePublicTargetUrl } from '../lib/safe-url.js';
import { parseUuid, roleContext, type ResolveActor, type RoleContextEnv } from '../middleware/role-context.js';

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

const profileColumns = 'id, website_url, summary, target_markets, capabilities, opportunities, approved_by, approved_at, updated_at';
const profileRevisionSchema = companyProfileSchema.shape.approvedAt.removeDefault().unwrap();
const invalidPayload = { error: { code: 'VALIDATION_ERROR', message: 'Invalid company intelligence payload' } };
const storedIcpFiltersSchema = icpFiltersSchema.strip();

const resources = {
  offerings: { table: 'company_offerings', schema: companyOfferingSchema,
    columns: 'id, name, category, description, target_industries, is_active',
    fields: (input: unknown) => {
      const { targetIndustries, isActive, ...fields } = companyOfferingSchema.parse(input);
      return { ...fields, target_industries: targetIndustries, is_active: isActive };
    } },
  icps: { table: 'icp_profiles', schema: icpProfileSchema,
    columns: 'id, name, filters_json, min_opportunity_score, min_confidence_score',
    fields: (input: unknown) => {
      const { name, minOpportunityScore, minConfidenceScore, ...filters } = icpProfileSchema.parse(input);
      return { name, min_opportunity_score: minOpportunityScore, min_confidence_score: minConfidenceScore, filters_json: filters };
    } },
  campaigns: { table: 'campaigns', schema: campaignSchema,
    columns: 'id, name, icp_id, offering_id, discovery_mode, discovery_strategy, web_first_locality, daily_target, status',
    fields: (input: unknown) => {
      const { name, icpId, offeringId, discoveryMode, discoveryStrategy, webFirstLocality, dailyTarget, status } = campaignSchema.parse(input);
      return { name, icp_id: icpId, offering_id: offeringId, discovery_mode: discoveryMode, daily_target: dailyTarget, status,
        ...(discoveryStrategy !== undefined && { discovery_strategy: discoveryStrategy }),
        ...(webFirstLocality !== undefined && { web_first_locality: webFirstLocality }) };
    } },
} as const;

function saveResource(resource: keyof typeof resources, update = false) {
  return async (c: Context<RoleContextEnv>) => {
    const { table, schema, fields } = resources[resource];
    const result = schema.safeParse(await c.req.json<unknown>().catch(() => undefined));
    const id = update ? parseUuid(c.req.param('id')) : undefined;
    if (!result.success || (update && !id)) return c.json(invalidPayload, 400);
    const client = c.var.liveClient;
    if (!client) return c.json({ data: result.data });
    const { workspaceId } = c.var.roleContext;

    const values = fields(result.data);
    let companyProfileId: string | undefined;
    if (!id && resource === 'offerings') {
      const parent = await client.from('company_profiles').select('id').eq('workspace_id', workspaceId).maybeSingle();
      if (parent.error) return databaseFailure(c, parent.error);
      if (!parent.data) return c.json({ error: { code: 'PROFILE_REQUIRED', message: 'Save a company profile before creating an offering' } }, 409);
      companyProfileId = parent.data.id;
    }
    const relation = client.from(table);
    const query = id
      ? relation.update(values).eq('workspace_id', workspaceId).eq('id', id)
      : relation.insert({ ...values, workspace_id: workspaceId, ...(companyProfileId ? { company_profile_id: companyProfileId } : {}) });
    const saved = await query.select('id').maybeSingle();
    if (saved.error) return databaseFailure(c, saved.error);
    if (!saved.data) return c.json({ error: { code: 'NOT_FOUND', message: 'Record not found in this workspace' } }, 404);
    return c.json({ data: { ...result.data, id: saved.data.id } }, id ? 200 : 201);
  };
}

export function createCompanyIntelligenceRoutes({
  resolveActor,
  getPreviewHtml,
}: CompanyIntelligenceOptions) {
  const routes = new Hono<RoleContextEnv>();
  const withRole = roleContext(resolveActor);
  const planCampaigns = requireWriter((role) => canManageTeam(role) || role === 'Business Developer');
  const managers = requireWriter(canManageTeam);

  routes.get('/company-intelligence', withRole, requireLiveWorkspace, async (c) => {
    const client = c.var.liveClient!;
    const { workspaceId } = c.var.roleContext;
    const [profile, offerings, icps, campaigns] = await Promise.all([
      client.from('company_profiles').select(profileColumns).eq('workspace_id', workspaceId).maybeSingle(),
      client.from(resources.offerings.table).select(resources.offerings.columns).eq('workspace_id', workspaceId).order('name'),
      client.from(resources.icps.table).select(resources.icps.columns).eq('workspace_id', workspaceId).order('name'),
      client.from(resources.campaigns.table).select(resources.campaigns.columns).eq('workspace_id', workspaceId).order('name'),
    ]);
    const error = profile.error ?? offerings.error ?? icps.error ?? campaigns.error;
    if (error) return databaseFailure(c, error);
    const savedIcps = [];
    for (const item of icps.data ?? []) {
      const filters = storedIcpFiltersSchema.safeParse(item.filters_json);
      if (!filters.success) return databaseFailure(c);
      savedIcps.push({ id: item.id, name: item.name, ...filters.data,
        minOpportunityScore: item.min_opportunity_score, minConfidenceScore: item.min_confidence_score });
    }
    const row = profile.data;
    return c.json({ data: {
      profile: row ? { websiteUrl: row.website_url, summary: row.summary, targetMarkets: row.target_markets,
        capabilities: row.capabilities, opportunities: row.opportunities, approvedBy: row.approved_by, approvedAt: row.approved_at } : null,
      profileUpdatedAt: row?.updated_at ?? null,
      offerings: (offerings.data ?? []).map((item) => ({ id: item.id, name: item.name, category: item.category,
        description: item.description, targetIndustries: item.target_industries, isActive: item.is_active })),
      icps: savedIcps,
      campaigns: (campaigns.data ?? []).map((item) => ({ id: item.id, name: item.name, icpId: item.icp_id,
        offeringId: item.offering_id, discoveryMode: item.discovery_mode, dailyTarget: item.daily_target, status: item.status,
        ...(item.discovery_strategy !== undefined && { discoveryStrategy: item.discovery_strategy }),
        ...(item.web_first_locality !== undefined && { webFirstLocality: item.web_first_locality }) })),
    } });
  });

  routes.put('/company-intelligence/profile', withRole, requireLiveWorkspace, managers, async (c) => {
    const input = companyProfileFieldsSchema.safeParse(await c.req.json().catch(() => undefined));
    if (!input.success) return c.json(invalidPayload, 400);
    const { workspaceId } = c.var.roleContext;
    const client = c.var.liveClient!;
    const existing = await client.from('company_profiles').select('id').eq('workspace_id', workspaceId).maybeSingle();
    if (existing.error) return databaseFailure(c, existing.error);
    const { websiteUrl, summary, targetMarkets, capabilities, opportunities } = input.data;
    const values = { website_url: websiteUrl, summary, target_markets: targetMarkets, capabilities, opportunities };
    const relation = client.from('company_profiles');
    const query = existing.data
      ? relation.update(values).eq('workspace_id', workspaceId).eq('id', existing.data.id)
      : relation.insert({ ...values, workspace_id: workspaceId });
    const saved = await query.select('id').maybeSingle();
    if (saved.error) return databaseFailure(c, saved.error);
    if (!saved.data) return c.json({ error: { code: 'NOT_FOUND', message: 'Company profile is unavailable' } }, 404);
    return c.json({ data: { id: saved.data.id } });
  });

  routes.post('/company-intelligence/profile/approve', withRole, requireLiveWorkspace, managers, async (c) => {
    const payload = await c.req.json<{ updatedAt?: unknown }>().catch(() => undefined);
    const revision = profileRevisionSchema.safeParse(payload?.updatedAt);
    if (!revision.success) return c.json(invalidPayload, 400);
    const { data, error } = await c.var.liveClient!.rpc('approve_company_profile', {
      target_workspace_id: c.var.roleContext.workspaceId, expected_updated_at: revision.data,
    });
    if (error) return databaseFailure(c, error);
    if (data !== true) return c.json({ error: { code: 'PROFILE_NOT_PENDING', message: 'Reload the company profile and review its current version before approval' } }, 409);
    return c.json({ data: { approved: true } });
  });

  for (const name of ['offerings', 'icps', 'campaigns'] as const) {
    const authorize = name === 'offerings' ? managers : planCampaigns;
    routes.post(`/company-intelligence/${name}`, withRole, requireLiveWorkspace, authorize, saveResource(name));
    routes.patch(`/company-intelligence/${name}/:id`, withRole, requireLiveWorkspace, authorize, saveResource(name, true));
  }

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
    saveResource('offerings'),
  );
  routes.post('/icp-profiles', withRole, planCampaigns, saveResource('icps'));
  routes.post('/campaigns', withRole, planCampaigns, saveResource('campaigns'));

  return routes;
}
