import { beforeEach, describe, expect, it, vi } from 'vitest';
import app from '../src/app.js';
import { createAdminSupabaseClient, createUserSupabaseClient, isSupabaseConfigured } from '../src/lib/supabase.js';

vi.mock('../src/lib/supabase.js', () => ({
  createUserSupabaseClient: vi.fn(), createAdminSupabaseClient: vi.fn(), isSupabaseConfigured: vi.fn(),
}));

const workspaceId = '00000000-0000-4000-8000-000000000001';
const actorId = '00000000-0000-4000-8000-000000000002';
const leadId = '00000000-0000-4000-8000-000000000003';
const recordId = '00000000-0000-4000-8000-000000000004';
const from = vi.fn();
const rpc = vi.fn();
const getUser = vi.fn();

function query(data: unknown, error: { code: string } | null = null) {
  const promise = Promise.resolve({ data, error });
  const builder = { select: vi.fn(), eq: vi.fn(), order: vi.fn(), limit: vi.fn(), insert: vi.fn(), update: vi.fn(), delete: vi.fn(),
    maybeSingle: vi.fn().mockReturnValue(promise), then: promise.then.bind(promise) };
  for (const method of [builder.select, builder.eq, builder.order, builder.limit, builder.insert, builder.update, builder.delete]) {
    method.mockReturnValue(builder);
  }
  return builder;
}

function request(path: string, method = 'GET', body?: unknown, authorized = true) {
  return app.request(`/api/v1/${path}`, { method, headers: { ...(authorized ? { Authorization: 'Bearer fixture-token' } : {}),
    'x-workspace-id': workspaceId, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(isSupabaseConfigured).mockReturnValue(true);
  vi.mocked(createUserSupabaseClient).mockReturnValue({ auth: { getUser }, from, rpc } as never);
  getUser.mockResolvedValue({ data: { user: { id: actorId } }, error: null });
  from.mockReturnValueOnce(query({ role: 'Founder' }));
});

describe('live pipeline persistence', () => {
  it.each([
    ['discovery', ['data_sources', 'discovery_jobs', 'campaigns', 'leads']],
    ['research', ['leads', 'company_research_findings', 'company_research', 'research_jobs', 'ai_provider_quotas', 'lead_contacts']],
    ['crm', ['leads', 'workspace_members', 'lead_notes', 'lead_tags', 'lead_activity_events', 'approval_records', 'company_research',
      'lead_source_records', 'research_jobs', 'lead_contacts', 'outreach_recipient_reviews', 'email_drafts_and_queue']],
    ['outreach', ['leads', 'approval_records', 'email_drafts_and_queue', 'outreach_draft_compliance', 'lead_contacts', 'outreach_recipient_reviews',
      'outreach_draft_jobs', 'outbound_deliveries', 'outreach_inbound_events', 'email_replies', 'suppression_entries', 'follow_up_tasks', 'meetings', 'deals']],
  ])('scopes every %s read to the verified workspace', async (path, tables) => {
    const reads = tables.map(() => query([]));
    for (const read of reads) from.mockReturnValueOnce(read);
    expect((await request(path)).status).toBe(200);
    expect(getUser).toHaveBeenCalledExactlyOnceWith('fixture-token');
    expect(from.mock.calls.map(([table]) => table)).toEqual(['workspace_members', ...tables]);
    for (const read of reads) expect(read.eq).toHaveBeenCalledExactlyOnceWith('workspace_id', workspaceId);
    expect(createAdminSupabaseClient).not.toHaveBeenCalled();
  });

  it('exposes scoped CRM research and distinguishes MX from human recipient assessment', async () => {
    const source = 'https://fixture.com/team';
    const grounding = { claims: [{ evidenceId: 'website-1', quote: 'Public website mentions: software.' }],
      missingEvidence: ['No independently verified company metrics were supplied.'] };
    const research = query([{ lead_id: leadId, verified_website_url: 'https://fixture.com', service_fit_score: 83,
      qualification_status: 'qualified', grounding, officer_provenance: [{ external_id: '00000123' }] },
    { lead_id: recordId, qualification_status: 'below_threshold' }]);
    const contacts = query([{ id: recordId, lead_id: leadId, source_ref: source, email: 'office@fixture.com',
      mx_status: 'available', mailbox_confirmed: false, public_source_evidence: { source, contactCategory: 'generic_business' } }]);
    const reviews = query([{ contact_id: recordId, email: 'office@fixture.com', source_ref: source, reviewed_by: null, basis: 'blocked' }]);
    const leads = query([{ id: leadId, pipeline_stage: 'Researched' }, { id: recordId, pipeline_stage: 'Contact Pending' }]);
    const reads = new Map([['leads', leads], ['company_research', research], ['lead_contacts', contacts], ['outreach_recipient_reviews', reviews]]);
    from.mockImplementation((table) => reads.get(String(table)) ?? query([]));
    const response = await request('crm');
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(research.select).toHaveBeenCalledWith(expect.stringContaining('grounding:raw_evidence_json->grounding'));
    expect(research.select).toHaveBeenCalledWith(expect.stringContaining('evidence_sources:raw_evidence_json->sources'));
    expect(leads.select).toHaveBeenCalledWith(expect.stringContaining('city,region_state'));
    expect(reviews.select).not.toHaveBeenCalledWith(expect.stringContaining(',evidence'));
    expect(await response.json()).toMatchObject({ data: {
      leads: [
        { id: leadId, reviewStatus: 'Needs Review', contactAssessmentRequired: true },
        { id: recordId, reviewStatus: 'Below Threshold', contactAssessmentRequired: false },
      ],
      research: [{ lead_id: leadId, verified_website_url: 'https://fixture.com', service_fit_score: 83,
        qualification_status: 'qualified', grounding, officer_provenance: [{ external_id: '00000123' }] },
      { lead_id: recordId, qualification_status: 'below_threshold' }],
      contacts: [{ lead_id: leadId, mxStatus: 'available', mailbox_confirmed: false,
        recipientCompliance: 'Requires eligibility assessment', public_source_evidence: { source } }],
    } });
  });

  it('uses the server-configured sender for Stage A and recipient clearance auto-drafting', async () => {
    vi.stubEnv('OUTREACH_FROM_EMAIL', ' sender@fixture.com ');
    try {
      const result = { id: recordId, draftQueued: true };
      rpc.mockResolvedValue({ data: result, error: null });
      const approval = await request('crm/approvals', 'POST', { stage: 'lead_approval', leadId });
      expect(approval.status).toBe(201);
      expect(await approval.json()).toEqual({ data: result });
      from.mockReturnValueOnce(query({ role: 'Founder' }));
      const clearance = await request('outreach/recipient-reviews', 'POST', {
        contactId: recordId, subscriber: 'corporate', legalBasis: 'legitimate_interests', evidence: 'Public business contact, reviewed',
      });
      expect(clearance.status).toBe(201);
      expect(await clearance.json()).toEqual({ data: result });
      expect(rpc.mock.calls).toEqual([
        ['approve_workflow_lead', { scope_id: workspaceId, target_lead_id: leadId, sender: 'sender@fixture.com' }],
        ['review_workflow_recipient', { scope_id: workspaceId, target_contact_id: recordId, subscriber: 'corporate',
          legal_basis: 'legitimate_interests', review_evidence: 'Public business contact, reviewed', sender: 'sender@fixture.com' }],
      ]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('queues discovery with stored campaign links, usable sources, and the effective India default', async () => {
    const campaign = query({ status: 'Active', icp_id: recordId, offering_id: leadId, discovery_mode: 'Automatic', is_paused_manually: false });
    const settings = query({ exclude_india_default: true });
    const source = query([{ provider_key: 'osm', name: 'OSM', geo_scope: ['worldwide'], is_enabled: true, quota_used: 0, quota_limit: null }]);
    const icp = query({ filters_json: { countries: ['India', 'Canada'] } });
    const offering = query({ id: leadId, is_active: true });
    const job = query({ id: recordId });
    for (const result of [campaign, settings, source, icp, offering, job]) from.mockReturnValueOnce(result);
    expect((await request('discovery/jobs', 'POST', { campaignId: recordId })).status).toBe(201);
    expect(icp.eq).toHaveBeenCalledWith('workspace_id', workspaceId);
    expect(offering.eq).toHaveBeenCalledWith('workspace_id', workspaceId);
    expect(job.insert).toHaveBeenCalledWith(expect.objectContaining({ workspace_id: workspaceId, campaign_id: recordId,
      config_snapshot_json: expect.objectContaining({ countries: ['Canada'], excludeIndia: true, offeringId: leadId }) }));
  });

  it('records findings and scopes quota updates without writing usage counters', async () => {
    const finding = query({ id: recordId });
    from.mockReturnValueOnce(finding);
    expect((await request('research/findings', 'POST', { leadId, providerUsed: 'gemini', businessSummary: 'Evidence from research',
      opportunityScore: 40, serviceFitScore: 50, confidenceScore: 60, contactQualityScore: 70 })).status).toBe(201);
    expect(finding.insert).toHaveBeenCalledWith(expect.objectContaining({ workspace_id: workspaceId, lead_id: leadId, evidence_json: [] }));
    const quota = query({ id: recordId });
    from.mockReturnValueOnce(query({ role: 'Admin' })).mockReturnValueOnce(quota);
    expect((await request(`research/quotas/${recordId}`, 'PATCH', { provider: 'gemini', windowType: 'day', requestsLimit: 10 })).status).toBe(200);
    expect(quota.update).toHaveBeenCalledExactlyOnceWith({ requests_limit: 10 });
    expect(quota.eq.mock.calls).toEqual([['workspace_id', workspaceId], ['id', recordId]]);
  });

  it('delegates both approvals to a caller-scoped database transaction and surfaces stage conflicts', async () => {
    rpc.mockResolvedValueOnce({ data: recordId, error: null });
    expect((await request('crm/approvals', 'POST', { stage: 'lead_approval', leadId })).status).toBe(201);
    from.mockReturnValueOnce(query({ role: 'Founder' }));
    rpc.mockResolvedValueOnce({ data: null, error: { code: '23514' } });
    const hash = 'a'.repeat(64);
    expect((await request('crm/approvals', 'POST', { stage: 'email_approval', leadId, draftId: recordId, snapshotHash: hash })).status).toBe(409);
    expect(rpc.mock.calls).toEqual([
      ['record_pipeline_approval', { scope_id: workspaceId, target_lead_id: leadId, approval_stage: 'lead_approval' }],
      ['record_pipeline_approval', { scope_id: workspaceId, target_lead_id: leadId, approval_stage: 'email_approval', target_draft_id: recordId, expected_hash: hash }],
    ]);
    expect(createAdminSupabaseClient).not.toHaveBeenCalled();
  });

  it('queues AI research through the caller-scoped RPC and rejects Viewer mutations', async () => {
    rpc.mockResolvedValueOnce({ data: { id: recordId, status: 'queued' }, error: null });
    expect((await request('research/jobs', 'POST', { leadId })).status).toBe(202);
    expect(rpc).toHaveBeenCalledExactlyOnceWith('enqueue_research_job', { scope_id: workspaceId, target_lead_id: leadId });
    expect(createAdminSupabaseClient).not.toHaveBeenCalled();
    from.mockReturnValueOnce(query({ role: 'Viewer' }));
    expect((await request('research/jobs', 'POST', { leadId })).status).toBe(403);
    expect(rpc).toHaveBeenCalledOnce();
  });

  it('delegates generation, recipient review and Stage B only to caller-scoped RPCs', async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { code: '23514', details: 'stage_a_required' } });
    const blocked = await request('outreach/draft-jobs', 'POST', { contactId: recordId, senderEmail: 'sender@example.test' });
    expect(blocked.status).toBe(409);
    expect(await blocked.json()).toMatchObject({ error: { reason: 'stage_a_required' } });
    expect(rpc).toHaveBeenLastCalledWith('enqueue_outreach_draft', {
      scope_id: workspaceId, target_contact_id: recordId, sender: 'sender@example.test',
    });
    from.mockReturnValueOnce(query({ role: 'Founder' }));
    expect((await request('outreach/recipient-reviews', 'POST', {
      contactId: recordId, subscriber: 'individual', legalBasis: 'legitimate_interests', evidence: 'Fixture',
    })).status).toBe(400);
    expect(rpc).toHaveBeenCalledTimes(1);
    from.mockReturnValueOnce(query({ role: 'Founder' }));
    rpc.mockResolvedValueOnce({ data: recordId, error: null });
    expect((await request('outreach/approvals', 'POST', { stage: 'email_approval', leadId, draftId: recordId, snapshotHash: 'a'.repeat(64) })).status).toBe(201);
    expect(rpc).toHaveBeenLastCalledWith('record_pipeline_approval', expect.objectContaining({ approval_stage: 'email_approval', target_draft_id: recordId }));
    expect(createAdminSupabaseClient).not.toHaveBeenCalled();
  });

  it('records inbound events with verified caller scope and blocks Viewer submissions', async () => {
    const input = { deliveryId: leadId, eventId: recordId, kind: 'hard_bounce', excerpt: 'Fixture' };
    rpc.mockResolvedValueOnce({ data: { state: 'recorded', id: recordId }, error: null });
    expect((await request('outreach/inbound', 'POST', input)).status).toBe(201);
    expect(rpc).toHaveBeenCalledExactlyOnceWith('record_outreach_inbound', {
      scope_id: workspaceId, target_delivery: leadId, external_event: recordId, event_kind: 'hard_bounce', excerpt: 'Fixture',
    });
    from.mockReturnValueOnce(query({ role: 'Viewer' }));
    expect((await request('outreach/inbound', 'POST', input)).status).toBe(403);
    expect(rpc).toHaveBeenCalledOnce();
    expect(createAdminSupabaseClient).not.toHaveBeenCalled();
  });

  it('scopes scheduler status to the workspace and restricts schedule edits to managers', async () => {
    const reads = query([{ worker_kind: 'delivery', enabled: true, interval_seconds: 600 }]);
    from.mockReturnValueOnce(reads);
    const status = await request('worker-schedules');
    expect(status.status).toBe(200);
    expect(await status.json()).toMatchObject({ data: { automaticDelivery: false } });
    expect(reads.eq).toHaveBeenCalledWith('workspace_id', workspaceId);
    from.mockReturnValueOnce(query({ role: 'Admin' }));
    rpc.mockResolvedValueOnce({ data: true, error: null });
    expect((await request('worker-schedules/research', 'PATCH', { intervalSeconds: 600, enabled: false })).status).toBe(200);
    expect(rpc).toHaveBeenCalledWith('configure_worker_schedule', { scope_id: workspaceId, task: 'research', seconds: 600, active: false });
    from.mockReturnValueOnce(query({ role: 'Viewer' }));
    expect((await request('worker-schedules/research', 'PATCH', { intervalSeconds: 600, enabled: true })).status).toBe(403);
    expect(rpc).toHaveBeenCalledOnce();
  });

  it('writes drafts and deals with caller scope and leaves trusted audit writes to database triggers', async () => {
    const drafts = query({ id: recordId });
    from.mockReturnValueOnce(drafts);
    const draft = { leadId, senderEmail: 'sender@example.test', recipientEmail: 'recipient@example.test', subject: 'Updated', body: 'Edited draft' };
    expect((await request(`outreach/drafts/${recordId}`, 'PATCH', draft)).status).toBe(200);
    expect(drafts.update).toHaveBeenCalledExactlyOnceWith({ sender_email: draft.senderEmail,
      recipient_email: draft.recipientEmail, subject: draft.subject, body: draft.body });
    const deals = query({ id: recordId });
    from.mockReturnValueOnce(query({ role: 'Business Developer' })).mockReturnValueOnce(deals);
    expect((await request('outreach/deals', 'POST', { leadId, clientName: 'Client', projectTitle: 'Project', currency: 'USD' })).status).toBe(201);
    expect(deals.insert).toHaveBeenCalledWith(expect.objectContaining({ workspace_id: workspaceId, lead_id: leadId, collected_revenue: 0 }));
    expect(from.mock.calls.map(([table]) => table)).toEqual(['workspace_members', 'email_drafts_and_queue', 'workspace_members', 'deals']);
    expect(createAdminSupabaseClient).not.toHaveBeenCalled();
  });

  it('denies unauthenticated live reads and prevents Viewer writes', async () => {
    expect((await request('research', 'GET', undefined, false)).status).toBe(401);
    from.mockReset().mockReturnValueOnce(query({ role: 'Viewer' }));
    expect((await request('outreach/deals', 'POST', { leadId })).status).toBe(403);
    expect(from.mock.calls).toEqual([['workspace_members']]);
  });

  it('queues only through the workspace-scoped compliance transaction', async () => {
    rpc.mockResolvedValue({ data: true, error: null });
    expect((await request(`outreach/drafts/${recordId}/queue`, 'POST')).status).toBe(200);
    expect(rpc).toHaveBeenCalledExactlyOnceWith('request_pipeline_dispatch', {
      scope_id: workspaceId, target_draft_id: recordId, command: 'queue',
    });
    expect(createAdminSupabaseClient).not.toHaveBeenCalled();
  });
});
