import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import app from '../src/index.js';
import {
  createAdminSupabaseClient,
  createUserSupabaseClient,
  isSupabaseConfigured,
} from '../src/lib/supabase.js';
import { roleContext, type RoleContextEnv } from '../src/middleware/role-context.js';

const { createClient, getUser, from, select, eq, maybeSingle } = vi.hoisted(() => ({
  createClient: vi.fn(),
  getUser: vi.fn(),
  from: vi.fn(),
  select: vi.fn(),
  eq: vi.fn(),
  maybeSingle: vi.fn(),
}));

vi.mock('@supabase/supabase-js', () => ({ createClient }));

const env = {
  SUPABASE_URL: 'https://supabase.example.test',
  SUPABASE_ANON_KEY: 'test-anon-key',
  SUPABASE_SERVICE_ROLE_KEY: 'test-service-role-key',
};
const actorId = '00000000-0000-4000-8000-000000000002';
const workspaceId = '00000000-0000-4000-8000-000000000001';
const token = 'test-token';
const healthPath = '/api/v1/health';
const headers = {
  Authorization: `Bearer ${token}`,
  'Content-Type': 'application/json',
  'x-workspace-id': workspaceId,
};

function configureEnv() {
  for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
}

function postSettings(extraHeaders: Record<string, string> = {}) {
  return app.request('/api/v1/workspace/settings', {
    method: 'POST',
    headers: { ...headers, ...extraHeaders },
    body: JSON.stringify({ dailySendCap: 5, emergencyKillSwitch: false }),
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  for (const key of Object.keys(env)) vi.stubEnv(key, undefined);

  createClient.mockReturnValue({ auth: { getUser }, from });
  getUser.mockResolvedValue({ data: { user: { id: actorId } }, error: null });
  const query = { select, eq, maybeSingle };
  from.mockReturnValue(query);
  select.mockReturnValue(query);
  eq.mockReturnValue(query);
  maybeSingle.mockResolvedValue({ data: { role: 'Admin' }, error: null });
});

afterEach(() => vi.unstubAllEnvs());

describe('Supabase live wiring', () => {
  it('reports an incomplete environment and lazily skips client creation', () => {
    expect(isSupabaseConfigured()).toBe(false);
    expect(createUserSupabaseClient(token)).toBeNull();
    expect(createAdminSupabaseClient()).toBeNull();
    configureEnv();
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', '  ');
    expect(isSupabaseConfigured()).toBe(false);
    expect(createClient).not.toHaveBeenCalled();
  });

  it('reports a configured environment and keeps the admin client separate', () => {
    configureEnv();
    expect(isSupabaseConfigured()).toBe(true);
    expect(createAdminSupabaseClient()).not.toBeNull();
    expect(createClient).toHaveBeenCalledExactlyOnceWith(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
      auth: { autoRefreshToken: false, detectSessionInUrl: false, persistSession: false },
    });
  });

  it('reports configuration on versioned health without exposing settings', async () => {
    const baseline = { ok: true, service: 'kodnexus-api', phase: 1 };
    const unconfigured = await app.request(healthPath);
    expect(unconfigured.status).toBe(200);
    expect(await unconfigured.json()).toEqual({ ...baseline, supabaseConfigured: false });

    const configured = await app.request(healthPath, undefined, env);
    expect(configured.status).toBe(200);
    expect(await configured.json()).toEqual({ ...baseline, supabaseConfigured: true });
    expect(createClient).not.toHaveBeenCalled();
  });

  it('attaches verified Auth and active membership using the caller-scoped client', async () => {
    const testApp = new Hono<RoleContextEnv>().get('/', roleContext(), (c) => c.json(c.var.roleContext));
    const response = await testApp.request('/', { headers }, env);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ workspaceId, actorId, role: 'Admin', actorRole: 'Admin' });
    expect(createClient).toHaveBeenCalledExactlyOnceWith(env.SUPABASE_URL, env.SUPABASE_ANON_KEY, {
      auth: { autoRefreshToken: false, detectSessionInUrl: false, persistSession: false },
      global: { headers: { Authorization: `Bearer ${token}` } },
    });
    expect(getUser).toHaveBeenCalledExactlyOnceWith(token);
    expect(from).toHaveBeenCalledExactlyOnceWith('workspace_members');
    expect(select).toHaveBeenCalledExactlyOnceWith('role');
    expect(eq.mock.calls).toEqual([['workspace_id', workspaceId], ['user_id', actorId], ['status', 'active']]);
  });

  it('lets a verified Admin use a real mounted route', async () => {
    configureEnv();
    expect((await postSettings()).status).toBe(200);
  });

  it('returns 401 for invalid tokens before checking membership', async () => {
    configureEnv();
    getUser.mockResolvedValue({ data: { user: null }, error: { status: 401 } });
    const response = await postSettings();

    expect(response.status).toBe(401);
    expect(response.headers.get('www-authenticate')).toBe('Bearer');
    expect(from).not.toHaveBeenCalled();
  });

  it('returns 403 when no active membership matches the caller and workspace', async () => {
    configureEnv();
    maybeSingle.mockResolvedValue({ data: null, error: null });
    expect((await postSettings()).status).toBe(403);
  });

  it('blocks self-asserted elevation over the role from membership', async () => {
    configureEnv();
    maybeSingle.mockResolvedValue({ data: { role: 'Viewer' }, error: null });
    expect((await postSettings({ 'x-actor-role': 'Admin' })).status).toBe(403);
  });

  it('fails closed on membership lookup errors without exposing service details', async () => {
    configureEnv();
    maybeSingle.mockResolvedValue({ data: null, error: { message: 'private lookup details' } });
    const response = await postSettings();

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: {
      code: 'AUTH_UNAVAILABLE', message: 'Workspace authentication is unavailable',
    } });
  });
});
