import { beforeEach, describe, expect, it, vi } from 'vitest';
import app from '../src/app.js';
import { createAdminSupabaseClient, createPublicSupabaseClient, createUserSupabaseClient, isSupabaseConfigured } from '../src/lib/supabase.js';

vi.mock('../src/lib/supabase.js', () => ({
  createUserSupabaseClient: vi.fn(), createPublicSupabaseClient: vi.fn(), createAdminSupabaseClient: vi.fn(), isSupabaseConfigured: vi.fn(),
}));

const workspaceId = '00000000-0000-4000-8000-000000000001';
const actorId = '00000000-0000-4000-8000-000000000002';
const recordId = '00000000-0000-4000-8000-000000000003';
const from = vi.fn();
const rpc = vi.fn();
const getUser = vi.fn();
const signInWithOtp = vi.fn();

function query(data: unknown, error: { code: string } | null = null) {
  const result = { data, error };
  const promise = Promise.resolve(result);
  const builder = { select: vi.fn(), eq: vi.fn(), is: vi.fn(), order: vi.fn(), limit: vi.fn(), insert: vi.fn(), update: vi.fn(),
    maybeSingle: vi.fn().mockResolvedValue(result), then: promise.then.bind(promise) };
  for (const method of [builder.select, builder.eq, builder.is, builder.order, builder.limit, builder.insert, builder.update]) {
    method.mockReturnValue(builder);
  }
  return builder;
}

function request(path: string, method = 'GET', body?: unknown, extraHeaders: Record<string, string> = {}) {
  return app.request(`/api/v1/${path}`, { method, headers: { Authorization: 'Bearer fixture-token',
    'x-workspace-id': workspaceId, 'Content-Type': 'application/json', ...extraHeaders },
  body: body === undefined ? undefined : JSON.stringify(body) });
}

let membership: ReturnType<typeof query>;
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(isSupabaseConfigured).mockReturnValue(true);
  vi.mocked(createUserSupabaseClient).mockReturnValue({ auth: { getUser }, from, rpc } as never);
  vi.mocked(createPublicSupabaseClient).mockReturnValue({ auth: { signInWithOtp } } as never);
  signInWithOtp.mockResolvedValue({ error: null });
  getUser.mockResolvedValue({ data: { user: { id: actorId } }, error: null });
  membership = query({ role: 'Founder' });
  from.mockReturnValueOnce(membership);
});

describe('live workspace persistence', () => {
  it('loads scoped settings, members, and database audit events through the verified client', async () => {
    const settings = query({ exclude_india_default: true, daily_send_cap: 0, emergency_kill_switch: false });
    const members = query([{ id: recordId, email: 'founder@example.test', role: 'Founder', status: 'active', user_id: actorId }]);
    const audit = query([{ action: 'workspace.member_invited', actor_role: 'Founder' }]);
    from.mockReturnValueOnce(settings).mockReturnValueOnce(members).mockReturnValueOnce(audit);
    const response = await request('foundation');
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ data: { members: [{ email: 'founder@example.test', role: 'Founder' }],
      audit: [{ summary: 'workspace.member_invited', actor: 'Founder' }] } });
    expect(getUser).toHaveBeenCalledExactlyOnceWith('fixture-token');
    expect(membership.eq.mock.calls).toEqual([['workspace_id', workspaceId], ['user_id', actorId], ['status', 'active']]);
    expect(settings.eq).toHaveBeenCalledWith('id', workspaceId);
    expect(members.eq).toHaveBeenCalledWith('workspace_id', workspaceId);
    expect(audit.eq).toHaveBeenCalledWith('workspace_id', workspaceId);
    expect(createAdminSupabaseClient).not.toHaveBeenCalled();
  });

  it('persists invited memberships and leaves audit writes to the database trigger', async () => {
    const invitations = query(null);
    from.mockReturnValueOnce(invitations);
    const response = await request('foundation/invites', 'POST', { email: 'NEW@example.test', role: 'Viewer' });
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ data: { status: 'invited', emailDelivery: 'requested' } });
    expect(invitations.insert).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      workspace_id: workspaceId, email: 'new@example.test', role: 'Viewer',
    }));
    expect(from.mock.calls).toEqual([['workspace_members'], ['workspace_members']]);
    expect(signInWithOtp).toHaveBeenCalledExactlyOnceWith({ email: 'new@example.test' });
    expect(createAdminSupabaseClient).not.toHaveBeenCalled();
  });

  it('keeps a failed email invitation pending and lets a manager resend after checking the scope', async () => {
    signInWithOtp.mockResolvedValueOnce({ error: {
      code: 'email_address_not_authorized', status: 403, message: 'PRIVATE_PROVIDER_MESSAGE',
    } });
    from.mockReturnValueOnce(query(null));
    const invited = await request('foundation/invites', 'POST', { email: 'new@example.test', role: 'Viewer' });
    const result = await invited.json();
    expect(result).toMatchObject({ data: { status: 'invited', emailDelivery: 'failed', emailDeliveryError: {
      code: 'email_address_not_authorized', message: expect.stringContaining('Configure custom SMTP in Supabase Auth'),
    } } });
    expect(JSON.stringify(result)).not.toContain('PRIVATE_PROVIDER_MESSAGE');
    const pending = query({ email: 'new@example.test', role: 'Viewer' });
    from.mockReturnValueOnce(membership).mockReturnValueOnce(pending);
    const resent = await request(`foundation/invites/${recordId}/resend`, 'POST');
    expect(await resent.json()).toMatchObject({ data: { emailDelivery: 'requested' } });
    expect(pending.eq.mock.calls).toEqual([['workspace_id', workspaceId], ['id', recordId], ['status', 'invited']]);
    expect(pending.is).toHaveBeenCalledWith('user_id', null);
  });

  it.each([
    [{ code: 'over_email_send_rate_limit', status: 429 }, 'over_email_send_rate_limit', 'Rate Limits'],
    [{ code: 'signup_disabled', status: 422 }, 'signup_disabled', 'disabled new signups'],
    [{ code: 'unexpected_failure', status: 500 }, 'auth_email_request_failed', 'Auth Logs'],
  ])('returns a safe resend diagnosis for %j', async (error, code, hint) => {
    const pending = query({ email: 'new@example.test', role: 'Viewer' });
    from.mockReturnValueOnce(pending);
    signInWithOtp.mockResolvedValueOnce({ error: { ...error, message: 'PRIVATE_PROVIDER_MESSAGE' } });
    const response = await request(`foundation/invites/${recordId}/resend`, 'POST');
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({ data: { status: 'invited', emailDelivery: 'failed', emailDeliveryError: {
      code, message: expect.stringContaining(hint),
    } } });
    expect(JSON.stringify(body)).not.toContain('PRIVATE_PROVIDER_MESSAGE');
  });

  it('persists workspace settings on the live settings endpoint', async () => {
    const settings = query({ id: workspaceId });
    from.mockReturnValueOnce(settings);
    expect((await request('foundation/settings', 'POST', {
      excludeIndiaDefault: false, dailySendCap: 7, emergencyKillSwitch: true,
    })).status).toBe(200);
    expect(settings.update).toHaveBeenCalledExactlyOnceWith({
      exclude_india_default: false, daily_send_cap: 7, emergency_kill_switch: true,
    });
    expect(settings.eq).toHaveBeenCalledWith('id', workspaceId);
    expect(createAdminSupabaseClient).not.toHaveBeenCalled();
  });

  it('loads the four live company relations using workspace filters', async () => {
    const profile = query({ website_url: 'https://sample.example', summary: 'Company', target_markets: [],
      capabilities: [], opportunities: [], approved_by: null, approved_at: null });
    const offerings = query([]);
    const icps = query([{ id: recordId, name: 'ICP', filters_json: {}, min_opportunity_score: 50, min_confidence_score: 70 }]);
    const campaigns = query([]);
    from.mockReturnValueOnce(profile).mockReturnValueOnce(offerings).mockReturnValueOnce(icps).mockReturnValueOnce(campaigns);
    const response = await request('company-intelligence');
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ data: { profile: { websiteUrl: 'https://sample.example' },
      icps: [{ excludeIndia: true, minConfidenceScore: 70 }] } });
    for (const relation of [profile, offerings, icps, campaigns]) {
      expect(relation.eq).toHaveBeenCalledExactlyOnceWith('workspace_id', workspaceId);
    }
  });

  it('saves and approves a profile through the same caller-scoped client', async () => {
    const existing = query(null);
    const profile = query({ id: recordId });
    from.mockReturnValueOnce(existing).mockReturnValueOnce(profile);
    expect((await request('company-intelligence/profile', 'PUT', { websiteUrl: 'https://sample.example', summary: 'Company' })).status).toBe(200);
    expect(profile.insert).toHaveBeenCalledWith(expect.objectContaining({ workspace_id: workspaceId, website_url: 'https://sample.example' }));
    from.mockReturnValueOnce(membership);
    rpc.mockResolvedValue({ data: true, error: null });
    const updatedAt = '2026-01-01T12:00:00+00:00';
    expect((await request('company-intelligence/profile/approve', 'POST', { updatedAt })).status).toBe(200);
    expect(rpc).toHaveBeenCalledExactlyOnceWith('approve_company_profile', {
      target_workspace_id: workspaceId, expected_updated_at: updatedAt,
    });
    expect(createAdminSupabaseClient).not.toHaveBeenCalled();
  });

  it('persists linked offerings, ICPs, and campaigns and surfaces database scope conflicts', async () => {
    const profile = query({ id: recordId });
    const offering = query({ id: recordId });
    from.mockReturnValueOnce(profile).mockReturnValueOnce(offering);
    expect((await request('company-intelligence/offerings', 'POST', { name: 'Service', category: 'Design', description: 'Fixture' })).status).toBe(201);
    expect(offering.insert).toHaveBeenCalledWith(expect.objectContaining({ workspace_id: workspaceId, company_profile_id: recordId }));
    const icp = query({ id: recordId });
    from.mockReturnValueOnce(membership).mockReturnValueOnce(icp);
    expect((await request('company-intelligence/icps', 'POST', { name: 'ICP', minOpportunityScore: 0, minConfidenceScore: 0 })).status).toBe(201);
    expect(icp.insert).toHaveBeenCalledWith(expect.objectContaining({ workspace_id: workspaceId, filters_json: expect.objectContaining({ excludeIndia: true }) }));
    const campaign = query(null, { code: '23503' });
    from.mockReturnValueOnce(membership).mockReturnValueOnce(campaign);
    expect((await request('company-intelligence/campaigns', 'POST', {
      name: 'Campaign', icpId: recordId, offeringId: recordId, discoveryMode: 'Automatic', dailyTarget: 5,
    })).status).toBe(409);
    expect(campaign.insert).toHaveBeenCalledWith(expect.objectContaining({ workspace_id: workspaceId, status: 'Draft' }));
    expect(createAdminSupabaseClient).not.toHaveBeenCalled();
  });

  it('rejects unverified requests and forged role claims before persistence', async () => {
    expect((await request('foundation', 'GET', undefined, { Authorization: '' })).status).toBe(401);
    expect((await request('foundation/invites', 'POST', { email: 'new@example.test', role: 'Viewer' }, {
      'x-actor-role': 'Admin',
    })).status).toBe(403);
    expect(from.mock.calls).toEqual([['workspace_members']]);
    expect(signInWithOtp).not.toHaveBeenCalled();
  });
});
