import { canManageTeam, canWrite, dataSourceConfigSchema, discoveryRunSchema, evaluateDiscoveryEligibility,
  icpFiltersSchema, liveJobPauseSchema, liveJobStartSchema, liveLeadSchema, liveSourceSchema } from '@kodnexus/shared';
import { Hono } from 'hono';
import { databaseFailure, requireLiveWorkspace } from '../lib/live-workspace.js';
import { invalidPipelinePayload, leadRead, pipelineWrite, readPipeline, writePipeline } from '../lib/pipeline-persistence.js';
import { parseUuid } from '../middleware/role-context.js';
import { roleContext, type ResolveActor, type RoleContextEnv } from '../middleware/role-context.js';

export function createDiscoveryRoutes(resolveActor?: ResolveActor) {
  const withRole = roleContext(resolveActor);
  const routes = new Hono<RoleContextEnv>();
  const operator = pipelineWrite();
  const managers = pipelineWrite(canManageTeam);
  const source = { table: 'data_sources', schema: liveSourceSchema, immutable: ['providerKey'] };
  const lead = { table: 'leads', schema: liveLeadSchema };
  const sourceColumns = 'id,provider_key,name,geo_scope,is_enabled,quota_used,quota_limit';

  routes.get('/discovery', withRole, requireLiveWorkspace, readPipeline({
    sources: { table: 'data_sources', columns: sourceColumns },
    jobs: { table: 'discovery_jobs', newestBy: 'updated_at', columns: 'id,campaign_id,status,current_stage,progress_pct,is_paused_manually,error_message,next_attempt_at,strategy:config_snapshot_json->>discoveryStrategy' },
    campaigns: { table: 'campaigns', columns: 'id,name,status,icp_id,offering_id,discovery_mode,discovery_strategy,is_paused_manually' },
    leads: leadRead,
  }));
  routes.post('/discovery/sources', withRole, requireLiveWorkspace, managers, writePipeline(source));
  routes.patch('/discovery/sources/:id', withRole, requireLiveWorkspace, managers, writePipeline(source));
  routes.post('/discovery/leads', withRole, requireLiveWorkspace, operator, writePipeline(lead));
  routes.patch('/discovery/leads/:id', withRole, requireLiveWorkspace, operator, writePipeline(lead));
  routes.patch('/discovery/jobs/:id', withRole, requireLiveWorkspace, operator,
    writePipeline({ table: 'discovery_jobs', schema: liveJobPauseSchema }));

  routes.post('/discovery/jobs', withRole, requireLiveWorkspace, operator, async (c) => {
    const requested = liveJobStartSchema.safeParse(await c.req.json().catch(() => undefined));
    if (!requested.success) return c.json(invalidPipelinePayload, 400);
    const campaignId = parseUuid(requested.data.campaignId)!;
    const client = c.var.liveClient!;
    const workspaceId = c.var.roleContext.workspaceId!;
    const [campaign, settings, sources] = await Promise.all([
      client.from('campaigns').select('id,icp_id,offering_id,discovery_mode,status,is_paused_manually,daily_target')
        .eq('workspace_id', workspaceId).eq('id', campaignId).maybeSingle(),
      client.from('workspaces').select('exclude_india_default').eq('id', workspaceId).maybeSingle(),
      client.from('data_sources').select(sourceColumns).eq('workspace_id', workspaceId),
    ]);
    const error = campaign.error ?? settings.error ?? sources.error;
    if (error) return databaseFailure(c, error);
    if (!campaign.data || !settings.data || campaign.data.status !== 'Active' || campaign.data.is_paused_manually) {
      return c.json({ error: { code: 'CAMPAIGN_NOT_ACTIVE', message: 'Select an active campaign in this workspace' } }, 409);
    }
    const [icp, offering] = await Promise.all([
      client.from('icp_profiles').select('filters_json').eq('workspace_id', workspaceId).eq('id', campaign.data.icp_id).maybeSingle(),
      client.from('company_offerings').select('id,is_active').eq('workspace_id', workspaceId).eq('id', campaign.data.offering_id).maybeSingle(),
    ]);
    if (icp.error || offering.error) return databaseFailure(c, icp.error ?? offering.error);
    const filters = icpFiltersSchema.strip().safeParse(icp.data?.filters_json);
    if (!filters.success || !offering.data?.is_active) {
      return c.json({ error: { code: 'CAMPAIGN_LINKAGE', message: 'The campaign needs a valid ICP and active offering' } }, 409);
    }
    const sourceConfigs = dataSourceConfigSchema.array().safeParse((sources.data ?? []).map((row) => ({
      providerKey: row.provider_key, name: row.name, geoScope: row.geo_scope, isEnabled: row.is_enabled,
      quotaUsed: row.quota_used, quotaLimit: row.quota_limit,
    })));
    if (!sourceConfigs.success) return databaseFailure(c);
    const eligibility = evaluateDiscoveryEligibility({ countries: filters.data.countries, sources: sourceConfigs.data,
      excludeIndiaDefault: settings.data.exclude_india_default, excludeIndia: icp.data?.filters_json.excludeIndia });
    if (!eligibility.eligible) return c.json({ error: { code: eligibility.code, message: eligibility.message } }, 400);
    const result = await client.from('discovery_jobs').insert({ workspace_id: workspaceId, campaign_id: campaignId,
      trigger_type: 'manual', config_snapshot_json: { ...filters.data, excludeIndia: eligibility.excludeIndia,
        excludeIndiaDefault: settings.data.exclude_india_default, countries: eligibility.effectiveCountries,
        usableSources: eligibility.usableSources, discoveryMode: campaign.data.discovery_mode,
        icpId: campaign.data.icp_id, offeringId: campaign.data.offering_id, dailyTarget: campaign.data.daily_target } }).select('id').maybeSingle();
    if (result.error || !result.data) return databaseFailure(c, result.error);
    return c.json({ data: result.data }, 201);
  });

  return routes.post(
    '/discovery/validate-run',
    roleContext(resolveActor),
    async (c) => {
      const { actorId, workspaceId, role } = c.var.roleContext;
      if (!actorId || !workspaceId || !canWrite(role)) {
        return c.json(
          { error: { code: 'FORBIDDEN', message: 'Discovery validation requires workspace write access' } },
          403,
        );
      }

      const payload = await c.req.json<unknown>().catch(() => undefined);
      const run = discoveryRunSchema.safeParse(payload);
      if (!run.success) {
        return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid discovery run payload' } }, 400);
      }

      const eligibility = evaluateDiscoveryEligibility(run.data);
      if (!eligibility.eligible) {
        const { code, message } = eligibility;
        return c.json({ error: { code, message } }, 400);
      }

      return c.json({ data: eligibility });
    },
  );
}
