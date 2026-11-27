import { describe, expect, it, vi } from 'vitest';
import app, { createApp } from '../src/index.js';
import type { ResolveActor } from '../src/middleware/role-context.js';

const workspaceId = '00000000-0000-4000-8000-000000000001';
const actorId = '00000000-0000-4000-8000-000000000002';
const memberId = '00000000-0000-4000-8000-000000000003';
const otherWorkspaceId = '00000000-0000-4000-8000-000000000004';
const settingsPath = '/api/v1/workspace/settings';
const roleCheckPath = '/api/v1/team/role-check';
const settings = { dailySendCap: 5, emergencyKillSwitch: false };

const viewer: ResolveActor = () => ({ workspaceId, actorId, role: 'Viewer' });
const admin: ResolveActor = () => ({ workspaceId, actorId, role: 'Admin' });
const founder: ResolveActor = () => ({ workspaceId, actorId, role: 'Founder' });

function post(body: object, headers: Record<string, string> = {}): RequestInit {
  return {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-workspace-id': workspaceId, ...headers },
    body: JSON.stringify(body),
  };
}

describe('Phase 1 API', () => {
  it('returns public health information', async () => {
    const response = await app.request('/health');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, service: 'kodnexus-api', phase: 1 });
  });

  it('denies workspace settings to a verified Viewer', async () => {
    const response = await createApp({ resolveActor: viewer }).request(settingsPath, post(settings));
    expect(response.status).toBe(403);
  });

  it('denies elevation through unverified caller headers', async () => {
    const response = await app.request(
      settingsPath,
      post(settings, { 'x-actor-role': 'Founder', 'x-actor-id': actorId }),
    );
    expect(response.status).toBe(403);
  });

  it.each([
    { name: 'x-workspace-id', value: otherWorkspaceId },
    { name: 'x-workspace-id', value: 'invalid' },
    { name: 'x-actor-id', value: memberId },
    { name: 'x-actor-role', value: 'Founder' },
  ])('denies access when $name is $value outside verified context', async ({ name, value }) => {
    const response = await createApp({ resolveActor: admin }).request(
      settingsPath,
      post(settings, { [name]: value }),
    );
    expect(response.status).toBe(403);
  });

  it('rejects a negative daily send cap for a verified Admin', async () => {
    const response = await createApp({ resolveActor: admin }).request(
      settingsPath,
      post({ ...settings, dailySendCap: -1 }),
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: 'VALIDATION_ERROR' } });
  });

  it('validates workspace settings and returns the shared schema default', async () => {
    const response = await createApp({ resolveActor: admin }).request(settingsPath, post(settings));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { ...settings, excludeIndiaDefault: true } });
  });

  it('blocks an Admin from promoting a member to Founder', async () => {
    const resolveMemberRoleState = vi.fn();
    const response = await createApp({ resolveActor: admin, resolveMemberRoleState }).request(
      roleCheckPath,
      post({ role: 'Founder' }, { 'x-target-member-id': memberId }),
    );
    expect(response.status).toBe(403);
    expect(resolveMemberRoleState).not.toHaveBeenCalled();
  });

  it('rejects unknown roles in the role-check body', async () => {
    const response = await createApp({ resolveActor: founder }).request(
      roleCheckPath,
      post({ role: 'Owner' }),
    );
    expect(response.status).toBe(400);
  });

  it.each([
    { activeFounderCount: 1, expectedStatus: 403 },
    { activeFounderCount: 2, expectedStatus: 200 },
  ])('checks Founder demotion with $activeFounderCount active Founder(s)', async ({
    activeFounderCount,
    expectedStatus,
  }) => {
    const resolveMemberRoleState = vi.fn(() => ({
      member: { role: 'Founder', status: 'active' } as const,
      activeFounderCount,
    }));
    const response = await createApp({ resolveActor: founder, resolveMemberRoleState }).request(
      roleCheckPath,
      post({ role: 'Admin' }, { 'x-target-member-id': memberId }),
    );
    expect(response.status).toBe(expectedStatus);
    expect(resolveMemberRoleState).toHaveBeenCalledWith(workspaceId, memberId);
  });
});
