import { canWrite, type Role } from '@kodnexus/shared';
import type { Context } from 'hono';
import { createMiddleware } from 'hono/factory';
import { parseUuid, type RoleContextEnv } from '../middleware/role-context.js';
import { databaseFailure } from './live-workspace.js';

export type PipelineContext = Context<RoleContextEnv>;
type InputSchema = { safeParse(input: unknown): { success: true; data: object } | { success: false } };
type ReadResource = { table: string; columns: string; newestBy?: string };
type WriteResource = {
  table: string; schema: InputSchema; immutable?: readonly string[];
  fields?: Record<string, string>;
  additional?: (c: PipelineContext) => Promise<Record<string, unknown> | null>;
};

export const invalidPipelinePayload = { error: { code: 'VALIDATION_ERROR', message: 'Invalid pipeline data' } };
export const pipelineNotFound = { error: { code: 'NOT_FOUND', message: 'Record not found in this workspace' } };
export const pipelineWrite = (allowed: (role: Role) => boolean = canWrite) =>
  createMiddleware<RoleContextEnv>(async (c, next) => {
    if (!allowed(c.var.roleContext.role)) return databaseFailure(c, { code: '42501' });
    await next();
  });

export const canManageSales = (role: Role) => role === 'Founder' || role === 'Admin' || role === 'Business Developer';

export const leadRead = { table: 'leads', newestBy: 'updated_at', columns: 'id, campaign_id, company_name, website_url, normalized_domain, country, industry, pipeline_stage, assigned_to_member_id, archived, opted_out, lead_approved, legal_eligibility' };

export function readPipeline(resources: Record<string, ReadResource>,
  present: (data: Record<string, Record<string, unknown>[]>) => object = (data) => data) {
  return async (c: PipelineContext) => {
    const client = c.var.liveClient!;
    const workspaceId = c.var.roleContext.workspaceId!;
    const results = await Promise.all(Object.entries(resources).map(async ([name, resource]) => {
      const query = client.from(resource.table).select(resource.columns).eq('workspace_id', workspaceId);
      if (resource.newestBy) query.order(resource.newestBy, { ascending: false });
      const result = await query.order('id').limit(100);
      const rows: unknown = result.data;
      const data = Array.isArray(rows) ? rows.filter((row): row is Record<string, unknown> =>
        typeof row === 'object' && row !== null && !Array.isArray(row)) : [];
      return { name, data, error: result.error };
    }));
    const failure = results.find(({ error }) => error);
    if (failure) return databaseFailure(c, failure.error);
    return c.json({ data: present(Object.fromEntries(results.map(({ name, data }) => [name, data ?? []]))) });
  };
}

export function writePipeline(resource: WriteResource) {
  return async (c: PipelineContext) => {
    const update = c.req.method === 'PATCH';
    const id = update ? parseUuid(c.req.param('id')) : undefined;
    const payload: unknown = await c.req.json().catch(() => undefined);
    const input = resource.schema.safeParse(payload);
    if (!input.success || (update && !id)) return c.json(invalidPipelinePayload, 400);
    const workspaceId = c.var.roleContext.workspaceId!;
    const entries = Object.entries(input.data).filter(([key]) => !update || (
      !resource.immutable?.includes(key) && typeof payload === 'object' && payload !== null && Object.hasOwn(payload, key)
    ));
    if (!entries.length) return c.json(invalidPipelinePayload, 400);
    const fields = Object.fromEntries(entries.map(([key, value]) => [resource.fields?.[key] ?? key.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`), value]));
    const extra = await resource.additional?.(c);
    if (extra === null) return databaseFailure(c, { code: '42501' });
    const table = c.var.liveClient!.from(resource.table);
    const mutation = id ? table.update({ ...fields, ...extra }).eq('workspace_id', workspaceId).eq('id', id)
      : table.insert({ ...fields, ...extra, workspace_id: workspaceId });
    const { data, error } = await mutation.select('id').maybeSingle();
    if (error) return databaseFailure(c, error);
    if (!data) return c.json(pipelineNotFound, 404);
    return c.json({ data }, update ? 200 : 201);
  };
}
