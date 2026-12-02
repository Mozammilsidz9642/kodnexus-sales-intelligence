import { beforeEach, expect, it, vi } from 'vitest';
import app from '../src/app.js';
import { createAdminSupabaseClient, createPublicSupabaseClient } from '../src/lib/supabase.js';

vi.mock('../src/lib/supabase.js', () => ({
  createAdminSupabaseClient: vi.fn(), createPublicSupabaseClient: vi.fn(),
}));

const verifyOtp = vi.fn();
const rpc = vi.fn();
const userId = '00000000-0000-4000-8000-000000000005';
const credentials = { email: 'Member@example.test', token: '012345' };
const session = { access_token: 'access-fixture', refresh_token: 'refresh-fixture' };

function verify(body = credentials) {
  return app.request('/api/v1/workspaces/invitations/verify', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(createPublicSupabaseClient).mockReturnValue({ auth: { verifyOtp } } as never);
  vi.mocked(createAdminSupabaseClient).mockReturnValue({ rpc } as never);
  verifyOtp.mockResolvedValue({ data: { user: { id: userId }, session }, error: null });
  rpc.mockResolvedValue({ data: true, error: null });
});

it('exchanges the code and activates only the returned Auth identity before providing a session', async () => {
  const response = await verify();
  expect(response.status).toBe(200);
  expect(response.headers.get('Cache-Control')).toBe('no-store');
  expect(await response.json()).toEqual(session);
  expect(verifyOtp).toHaveBeenCalledExactlyOnceWith({ email: 'member@example.test', token: '012345', type: 'email' });
  expect(rpc).toHaveBeenCalledExactlyOnceWith('accept_workspace_invitations', { verified_user_id: userId });
  expect(verifyOtp.mock.invocationCallOrder[0]).toBeLessThan(rpc.mock.invocationCallOrder[0]!);
});

it('rejects malformed or expired codes before attempting to activate any membership', async () => {
  expect((await verify({ ...credentials, token: '123' })).status).toBe(400);
  expect(verifyOtp).not.toHaveBeenCalled();
  verifyOtp.mockResolvedValue({ data: { user: null, session: null }, error: { status: 403 } });
  expect((await verify()).status).toBe(401);
  expect(rpc).not.toHaveBeenCalled();
});

it('withholds the session from an uninvited or revoked account even after a valid email code', async () => {
  rpc.mockResolvedValue({ data: false, error: null });
  const response = await verify();
  expect(response.status).toBe(403);
  expect(await response.json()).toEqual({ error: expect.objectContaining({ code: 'NO_WORKSPACE_ACCESS' }) });
});

it('distinguishes a missing activation RPC from failure to send or verify the code', async () => {
  rpc.mockResolvedValue({ data: null, error: { code: 'PGRST202', message: 'PRIVATE_DATABASE_MESSAGE' } });
  const response = await verify();
  expect(response.status).toBe(503);
  const body = await response.json();
  expect(body).toEqual({ error: { code: 'INVITATION_ACTIVATION_UNAVAILABLE', message: expect.stringContaining('migration 0015') } });
  expect(JSON.stringify(body)).not.toContain('PRIVATE_DATABASE_MESSAGE');
});
