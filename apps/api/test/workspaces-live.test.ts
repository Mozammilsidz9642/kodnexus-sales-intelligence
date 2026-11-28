import { beforeEach, describe, expect, it, vi } from 'vitest';
import app from '../src/app.js';
import { createAdminSupabaseClient, createUserSupabaseClient, isSupabaseConfigured } from '../src/lib/supabase.js';

vi.mock('../src/lib/supabase.js', () => ({
  createAdminSupabaseClient: vi.fn(), createUserSupabaseClient: vi.fn(), isSupabaseConfigured: vi.fn(),
}));

const userId = '00000000-0000-4000-8000-000000000001';
const workspaceId = '00000000-0000-4000-8000-000000000002';
const memberId = '00000000-0000-4000-8000-000000000003';
const workspace = { id: workspaceId, name: 'Fixture workspace', slug: 'fixture-workspace' };
const entry = {
  workspace,
  membership: { id: memberId, workspaceId, userId, role: 'Founder', status: 'active' },
};
const path = '/api/v1/workspaces';
const headers = { Authorization: 'Bearer fixture-token', 'Content-Type': 'application/json' };
const body = { name: workspace.name, slug: workspace.slug };
const getUser = vi.fn();
const from = vi.fn();
const select = vi.fn();
const eq = vi.fn();
const order = vi.fn();
const rpc = vi.fn();

function post(payload: object = body, requestHeaders: HeadersInit = headers) {
  return app.request(path, { method: 'POST', headers: requestHeaders, body: JSON.stringify(payload) });
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(isSupabaseConfigured).mockReturnValue(true);
  vi.mocked(createUserSupabaseClient).mockReturnValue({ auth: { getUser }, from } as never);
  vi.mocked(createAdminSupabaseClient).mockReturnValue({ rpc } as never);
  getUser.mockResolvedValue({ data: { user: { id: userId, email: 'founder@example.test' } }, error: null });
  from.mockReturnValue({ select });
  select.mockReturnValue({ eq });
  eq.mockReturnValue({ eq, order });
  order.mockResolvedValue({ data: [], error: null });
  rpc.mockResolvedValue({ data: entry, error: null });
});

describe('live workspace onboarding', () => {
  it('requires a Bearer token for both endpoints', async () => {
    expect((await app.request(path)).status).toBe(401);
    expect((await post(body, {})).status).toBe(401);
    expect(getUser).not.toHaveBeenCalled();
  });

  it('reports unconfigured mode without opening a client', async () => {
    vi.mocked(isSupabaseConfigured).mockReturnValue(false);
    expect((await app.request(path, { headers })).status).toBe(503);
    expect(vi.mocked(createUserSupabaseClient)).not.toHaveBeenCalled();
  });

  it('lists only the verified user’s active memberships using the RLS client', async () => {
    order.mockResolvedValue({ data: [{
      workspace, id: memberId, workspace_id: workspaceId, user_id: userId, role: 'Founder', status: 'active',
    }], error: null });
    const response = await app.request(path, { headers });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ workspaces: [entry] });
    expect(getUser).toHaveBeenCalledWith('fixture-token');
    expect(from).toHaveBeenCalledWith('workspace_members');
    expect(eq.mock.calls).toEqual([['user_id', userId], ['status', 'active']]);
    expect(createAdminSupabaseClient).not.toHaveBeenCalled();
  });

  it('returns an empty list for a verified user without active memberships', async () => {
    const response = await app.request(path, { headers });
    expect(await response.json()).toEqual({ workspaces: [] });
  });

  it('rejects an invalid token before accessing a table or RPC', async () => {
    getUser.mockResolvedValue({ data: { user: null }, error: { status: 401 } });
    expect((await post()).status).toBe(401);
    expect(from).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
  });

  it('rejects an invalid slug and caller-supplied Founder attributes', async () => {
    expect((await post({ ...body, slug: 'Invalid Slug' })).status).toBe(400);
    expect((await post({ ...body, founder_user_id: memberId })).status).toBe(400);
    expect(createAdminSupabaseClient).not.toHaveBeenCalled();
  });

  it('uses one service RPC to provision the workspace, active Founder, and audit event', async () => {
    const response = await post();
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual(entry);
    expect(rpc).toHaveBeenCalledExactlyOnceWith('create_workspace_with_founder', {
      workspace_name: workspace.name, workspace_slug: workspace.slug,
      founder_user_id: userId, founder_email: 'founder@example.test',
    });
    expect(from).not.toHaveBeenCalled();
  });

  it('returns 409 for an existing slug', async () => {
    rpc.mockResolvedValue({ data: null, error: { code: '23505' } });
    expect((await post()).status).toBe(409);
  });
});
