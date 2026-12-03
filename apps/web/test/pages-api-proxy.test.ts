// @vitest-environment node
import { createHmac } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createApp } from '../../api/src/app.js';
import { onRequest } from '../../../functions/api/v1/[[path]].js';

const base = 'https://kodnexus.pages.dev';
const env = { RENDER_API_ORIGIN: 'https://kodnexus-api.onrender.com' };
const fetchUpstream = vi.fn<typeof fetch>();

function connectHono(app = createApp(), bindings: Record<string, string> = {}) {
  fetchUpstream.mockImplementation(async (target, init) => {
    // Node requires duplex for a streamed request body. The Pages runtime does not.
    const options = { ...init, duplex: 'half' } as const;
    return app.fetch(new Request(target, options), bindings);
  });
}

beforeEach(() => {
  fetchUpstream.mockReset();
  vi.stubGlobal('fetch', fetchUpstream);
});
afterEach(() => vi.unstubAllGlobals());

it('proxies the method, query, exact body and API headers to the configured HTTPS origin', async () => {
  fetchUpstream.mockResolvedValueOnce(Response.json({ data: { id: 'saved' } }, { status: 201 }));
  const payload = '{ "message": "Søme text & spaces" }\n';
  const response = await onRequest({
    request: new Request(`${base}/api/v1/outreach/webhooks/resend?source=a%2Fb&count=2`, {
      method: 'POST', body: payload, headers: {
        'Authorization': 'Bearer fixture-token',
        'Content-Type': 'application/json',
        'x-workspace-id': 'fixture-workspace',
        'svix-id': 'fixture-delivery',
        'svix-timestamp': '1800000000',
        'svix-signature': 'v1,fixture',
        'Cookie': 'browser-only=1',
        'X-Forwarded-Host': 'other.example',
      },
    }),
    env,
  });
  expect(fetchUpstream).toHaveBeenCalledOnce();
  const [target, init] = fetchUpstream.mock.calls[0]!;
  expect(String(target)).toBe(`${env.RENDER_API_ORIGIN}/api/v1/outreach/webhooks/resend?source=a%2Fb&count=2`);
  expect(init).toMatchObject({ method: 'POST', redirect: 'manual', cache: 'no-store' });
  expect(await new Response(init?.body).text()).toBe(payload);
  expect(Object.fromEntries(new Headers(init?.headers))).toEqual({
    authorization: 'Bearer fixture-token',
    'content-type': 'application/json',
    'x-workspace-id': 'fixture-workspace',
    'svix-id': 'fixture-delivery',
    'svix-timestamp': '1800000000',
    'svix-signature': 'v1,fixture',
  });
  expect(response.status).toBe(201);
  expect(response.headers.get('Cache-Control')).toBe('no-store');
  expect(await response.json()).toEqual({ data: { id: 'saved' } });
});

it('passes through authentication and retry headers while dropping upstream CORS, cookies, and cache overrides', async () => {
  fetchUpstream.mockResolvedValueOnce(Response.json({ error: { code: 'UNAUTHORIZED' } }, {
    status: 401, headers: {
      'WWW-Authenticate': 'Bearer', 'Retry-After': '30',
      'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Credentials': 'true',
      'Set-Cookie': 'session=origin-only; Secure',
      'Cache-Control': 'public, max-age=3600', 'Cloudflare-CDN-Cache-Control': 'max-age=3600',
    },
  }));
  const response = await onRequest({ request: new Request(`${base}/api/v1/workspaces`), env });
  expect(fetchUpstream.mock.calls[0]?.[1]).toMatchObject({ method: 'GET', body: null });
  expect(response.status).toBe(401);
  expect(response.headers.get('WWW-Authenticate')).toBe('Bearer');
  expect(response.headers.get('Retry-After')).toBe('30');
  expect(response.headers.get('Cache-Control')).toBe('no-store');
  for (const name of ['Access-Control-Allow-Origin', 'Access-Control-Allow-Credentials', 'Set-Cookie', 'Cloudflare-CDN-Cache-Control']) {
    expect(response.headers.has(name)).toBe(false);
  }
  expect(await response.json()).toEqual({ error: { code: 'UNAUTHORIZED' } });
});

it('passes workspace and role headers to Hono while leaving verified actor checks in charge', async () => {
  const workspaceId = '00000000-0000-4000-8000-000000000001';
  const actorId = '00000000-0000-4000-8000-000000000002';
  const targetMemberId = '00000000-0000-4000-8000-000000000003';
  const resolveMemberRoleState = vi.fn(() => ({
    member: { role: 'Viewer', status: 'active' } as const, activeFounderCount: 1,
  }));
  connectHono(createApp({
    resolveActor: (request, workspace) => {
      expect(request.headers.has('Origin')).toBe(false);
      return request.headers.get('Authorization') === 'Bearer fixture-token' && workspace === workspaceId
        ? { actorId, workspaceId, role: 'Admin' } : null;
    },
    resolveMemberRoleState,
  }));
  const check = (claimedRole: string) => onRequest({
    request: new Request(`${base}/api/v1/team/role-check`, {
      method: 'POST', body: JSON.stringify({ role: 'Researcher' }),
      headers: {
        Authorization: 'Bearer fixture-token', 'Content-Type': 'application/json', Origin: base,
        'x-workspace-id': workspaceId, 'x-actor-id': actorId, 'x-actor-role': claimedRole,
        'x-target-member-id': targetMemberId,
      },
    }),
    env,
  });

  const accepted = await check('Admin');
  expect(accepted.status).toBe(200);
  expect(await accepted.json()).toEqual({ data: { allowed: true } });
  expect((await check('Founder')).status).toBe(403);
  expect(resolveMemberRoleState).toHaveBeenCalledExactlyOnceWith(workspaceId, targetMemberId);
});

it.each(['resend', 'relay'] as const)('keeps the %s webhook bytes and signature valid through Hono', async (mode) => {
  const key = 'fixture-webhook-key-for-local-tests-only';
  const delivery = 'evt_fixture';
  const time = String(Math.floor(Date.now() / 1000));
  const raw = '{ "type": "email.sent", "label": "Søme spaces" }\n';
  const signedInput = mode === 'resend' ? `${delivery}.${time}.${raw}` : `${time}.${raw}`;
  const signature = createHmac('sha256', key).update(signedInput);
  const headers: HeadersInit = mode === 'resend' ? {
    'Content-Type': 'application/json', 'svix-id': delivery, 'svix-timestamp': time,
    'svix-signature': `v1,${signature.digest('base64')}`,
  } : {
    'Content-Type': 'application/json', 'x-outreach-timestamp': time,
    'x-outreach-signature': `sha256=${signature.digest('hex')}`,
  };
  connectHono(createApp(), {
    RESEND_WEBHOOK_SECRET: `whsec_${Buffer.from(key).toString('base64')}`,
    OUTREACH_WEBHOOK_SECRET: key,
  });
  const post = (body: string) => onRequest({
    request: new Request(`${base}/api/v1/outreach/webhooks/${mode}`, { method: 'POST', body, headers }), env,
  });

  // Resend ignores this event, and the relay reaches payload validation. Neither mutates data.
  const valid = await post(raw);
  expect(valid.status).toBe(mode === 'resend' ? 200 : 400);
  const changed = await post(raw.trimEnd());
  expect(changed.status).toBe(401);
  expect(await changed.json()).toEqual({ error: { code: 'INVALID_SIGNATURE' } });
});

it('routes unauthenticated OTP verification and leaves direct browser CORS disabled on Hono', async () => {
  const app = createApp();
  connectHono(app);
  const response = await onRequest({
    request: new Request(`${base}/api/v1/workspaces/invitations/verify`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'fixture@example.test', token: 'short' }),
    }),
    env,
  });
  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({ error: { code: 'VALIDATION_ERROR' } });

  const preflight = await app.request(`${env.RENDER_API_ORIGIN}/api/v1/workspaces`, {
    method: 'OPTIONS', headers: {
      Origin: base, 'Access-Control-Request-Method': 'GET', 'Access-Control-Request-Headers': 'authorization,x-workspace-id',
    },
  });
  expect(preflight.status).toBe(404);
  expect(preflight.headers.has('Access-Control-Allow-Origin')).toBe(false);
});

it.each([undefined, 'http://api.onrender.com', 'https://api.onrender.com/api/v1', 'https://user@api.onrender.com', base])(
  'fails closed for an invalid or recursive origin %s', async (origin) => {
    const response = await onRequest({ request: new Request(`${base}/api/v1/health`), env: { RENDER_API_ORIGIN: origin } });
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: { code: 'API_PROXY_NOT_CONFIGURED' } });
    expect(fetchUpstream).not.toHaveBeenCalled();
  },
);

it('leaves static routes outside the proxy and rejects redirect and network failures safely', async () => {
  const routes = JSON.parse(await readFile(new URL('../public/_routes.json', import.meta.url), 'utf8'));
  expect(routes).toEqual({ version: 1, include: ['/api/v1', '/api/v1/*'], exclude: [] });
  const staticRequest = new Request(`${base}/assets/index.js`);
  expect((await onRequest({ request: staticRequest, env })).status).toBe(404);
  expect(fetchUpstream).not.toHaveBeenCalled();

  const request = new Request(`${base}/api/v1/health`);
  fetchUpstream.mockResolvedValueOnce(Response.redirect('https://other.example/', 307));
  const redirected = await onRequest({ request, env });
  expect(redirected.status).toBe(502);
  expect(redirected.headers.get('Location')).toBeNull();
  expect(await redirected.json()).toMatchObject({ error: { code: 'API_PROXY_REDIRECT' } });
  expect(fetchUpstream).toHaveBeenCalledOnce();

  fetchUpstream.mockRejectedValueOnce(new Error('private infrastructure details'));
  const failed = await onRequest({ request, env });
  expect(failed.status).toBe(502);
  expect(await failed.json()).toEqual({ error: { code: 'API_PROXY_UNAVAILABLE', message: 'The API origin could not be reached. Try again shortly.' } });
});
