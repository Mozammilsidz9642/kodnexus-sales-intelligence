import type { Context } from 'hono';
import { createMiddleware } from 'hono/factory';
import type { RoleContextEnv } from '../middleware/role-context.js';

export const requireLiveWorkspace = createMiddleware<RoleContextEnv>(async (c, next) => {
  c.header('Cache-Control', 'no-store');
  if (!c.req.header('Authorization')) return c.json({ error: { code: 'UNAUTHORIZED', message: 'A Bearer token is required' } }, 401, { 'WWW-Authenticate': 'Bearer' });
  if (!c.var.liveClient || !c.var.roleContext.workspaceId) {
    return c.json({ error: { code: 'LIVE_WORKSPACE_REQUIRED', message: 'A verified live workspace is required' } }, 403);
  }
  await next();
});

export function databaseFailure(c: Context<RoleContextEnv>, error?: { code?: string } | null) {
  switch (error?.code) {
    case '42501': return c.json({ error: { code: 'FORBIDDEN', message: 'This action is not allowed in this workspace' } }, 403);
    case '23505': return c.json({ error: { code: 'CONFLICT', message: 'A matching record already exists' } }, 409);
    case '40P01':
    case '40001': return c.json({ error: { code: 'CONFLICT', message: 'The record changed concurrently. Reload and try again' } }, 409);
    case '23514':
    case '23503': return c.json({ error: { code: 'CONFLICT', message: 'The change conflicts with a workspace rule or related record' } }, 409);
    default: return c.json({ error: { code: 'DATABASE_UNAVAILABLE', message: 'Workspace data is temporarily unavailable' } }, 503);
  }
}

export function crmReviewPayload(data: Record<string, Record<string, unknown>[]>) {
  const research = new Map(data.research?.map((row) => [row.lead_id, row]));
  const jobs = new Map(data.researchJobs?.map((row) => [row.lead_id, row]));
  const reviews = new Map(data.recipientReviews?.map((row) => [row.contact_id, row]));
  const assessmentRequired = new Set<unknown>();
  const contacts = (data.contacts ?? []).map((contact) => {
    const review = reviews.get(contact.id);
    const email = typeof contact.email === 'string' ? contact.email.trim().toLowerCase() : '';
    const current = Boolean(contact.source_ref && review?.reviewed_by && review.source_ref === contact.source_ref && review.email === email);
    const recipientCompliance = !email ? null : !current ? 'Requires eligibility assessment'
      : review?.basis === 'consent' || review?.basis === 'legitimate_interests' ? 'Cleared by reviewer' : 'Blocked';
    if (recipientCompliance === 'Requires eligibility assessment') assessmentRequired.add(contact.lead_id);
    const mxStatus = contact.mx_status === 'available' || contact.mx_status === 'unavailable' ? contact.mx_status : 'unverified';
    return { ...contact, mxStatus, recipientCompliance };
  });
  const leads = (data.leads ?? []).map((lead) => {
    const qualification = research.get(lead.id)?.qualification_status;
    const reviewStatus = qualification === 'below_threshold' ? 'Below Threshold'
      : lead.pipeline_stage === 'Contact Pending' ? 'Contact Pending'
      : jobs.get(lead.id)?.error_code === 'no_evidence' || qualification !== 'qualified' || assessmentRequired.has(lead.id)
        ? 'Needs Review' : 'Qualified';
    return { ...lead, reviewStatus, contactAssessmentRequired: assessmentRequired.has(lead.id) };
  });
  return { ...data, leads, contacts };
}
