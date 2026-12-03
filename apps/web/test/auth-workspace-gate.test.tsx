import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../src/App.js';

const { createClient, onAuthStateChange, unsubscribe, signInWithPassword, signUp, signOut, setSession } = vi.hoisted(() => ({
  createClient: vi.fn(), onAuthStateChange: vi.fn(), unsubscribe: vi.fn(),
  signInWithPassword: vi.fn(), signUp: vi.fn(), signOut: vi.fn(),
  setSession: vi.fn(),
}));
vi.mock('@supabase/supabase-js', () => ({ createClient }));
Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);

const actorId = '00000000-0000-4000-8000-000000000001';
const workspaceId = '00000000-0000-4000-8000-000000000002';
const session = { access_token: 'fixture-session-token', user: { id: actorId } };
const workspace = { id: workspaceId, name: 'Live fixture', slug: 'live-fixture' };
const fetchWorkspaces = vi.fn();
let container: HTMLDivElement;
let root: Root;

function configure() {
  vi.stubEnv('VITE_SUPABASE_URL', 'https://supabase.example.test');
  vi.stubEnv('VITE_SUPABASE_PUBLISHABLE_KEY', 'sb_publishable_fixture');
}

async function render() {
  await act(async () => root.render(<App />));
}

async function submit(fields: Record<string, string>) {
  const form = container.querySelector('form')!;
  for (const [name, value] of Object.entries(fields)) {
    form.querySelector<HTMLInputElement>(`[name="${name}"]`)!.value = value;
  }
  await act(async () => { form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
}

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
  for (const key of ['VITE_SUPABASE_URL', 'VITE_SUPABASE_ANON_KEY', 'VITE_SUPABASE_PUBLISHABLE_KEY']) vi.stubEnv(key, '');
  vi.stubGlobal('fetch', fetchWorkspaces);
  createClient.mockReturnValue({ auth: { onAuthStateChange, signInWithPassword, signUp, signOut, setSession } });
  onAuthStateChange.mockImplementation((callback) => {
    callback('INITIAL_SESSION', null);
    return { data: { subscription: { unsubscribe } } };
  });
  signOut.mockResolvedValue({ error: null });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  window.history.replaceState(null, '', '/');
  delete document.documentElement.dataset.theme;
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('workspace authentication gate', () => {
  it('starts live sign-in in light mode and saves a charcoal dark mode preference', async () => {
    configure();
    await render();
    expect(document.documentElement.dataset.theme).toBe('light');
    act(() => container.querySelector<HTMLButtonElement>('[aria-label="Switch to dark theme"]')!.click());
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(localStorage.getItem('kodnexus_web_theme')).toBe('dark');
    const stylesheet = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../src/index.css'), 'utf8');
    expect(stylesheet).toMatch(/:root\[data-theme="dark"\]\s*\{[^}]*--canvas: #09090b;[^}]*--surface: #141416;/);
  });

  it('verifies the code from an invite link and closes the live shell when access is revoked', async () => {
    configure();
    window.history.replaceState(null, '', '/?invite=1');
    setSession.mockResolvedValue({ data: { session }, error: null });
    let revoked = false;
    fetchWorkspaces.mockImplementation(async (url: string) => {
      if (url.endsWith('/invitations/verify')) return Response.json({ access_token: session.access_token, refresh_token: 'fixture-refresh' });
      if (url.endsWith('/workspaces')) return Response.json({ workspaces: revoked ? [] : [{
        workspace, membership: { id: actorId, workspaceId, userId: actorId, status: 'active', role: 'Researcher' },
      }] });
      if (revoked) return Response.json({ error: { code: 'FORBIDDEN', message: 'Active workspace membership is required' } }, { status: 403 });
      return Response.json({ data: url.endsWith('/worker-schedules') ? { schedules: [] } : {} });
    });
    await render();
    expect(container.querySelector('h1')?.textContent).toBe('Verify your email');
    await submit({ email: 'Member@example.test', token: '012345' });
    expect(fetchWorkspaces).toHaveBeenCalledWith('/api/v1/workspaces/invitations/verify', expect.objectContaining({
      body: JSON.stringify({ email: 'member@example.test', token: '012345' }),
    }));
    expect(setSession).toHaveBeenCalledWith({ access_token: session.access_token, refresh_token: 'fixture-refresh' });
    expect(container.textContent).toContain('Signed in as Researcher');
    expect(window.location.search).toBe('');

    revoked = true;
    await act(async () => { container.querySelector<HTMLButtonElement>('#workspace-navigation [aria-label="Lead Discovery"]')!.click(); });
    expect(container.querySelector('.workspace-shell')).toBeNull();
    expect(container.textContent).toContain('Your access to the previous workspace has ended.');
  });

  it('renders the existing preview without Supabase configuration', async () => {
    await render();
    expect(container.querySelector('h1')?.textContent).toBe('Overview');
    expect(container.querySelector('[aria-label="Preview role"]')).not.toBeNull();
    expect(createClient).not.toHaveBeenCalled();
    expect(fetchWorkspaces).not.toHaveBeenCalled();
  });

  it.each([200, 503])('recovers the signed-in workspace after a wake-up response with HTTP %i', async (status) => {
    configure();
    onAuthStateChange.mockImplementation((callback) => {
      callback('INITIAL_SESSION', session);
      return { data: { subscription: { unsubscribe } } };
    });
    fetchWorkspaces.mockResolvedValueOnce(new Response('<html>Service waking up</html>', {
      status, headers: { 'content-type': 'text/html' },
    }));
    fetchWorkspaces.mockImplementation(async (url: string) => {
      if (url === '/api/v1/workspaces') return Response.json({ workspaces: [{
        workspace, membership: { id: actorId, workspaceId, userId: actorId, status: 'active', role: 'Viewer' },
      }] });
      return Response.json({ data: url.endsWith('/worker-schedules') ? { schedules: [] } : {} });
    });

    await render();
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('Could not load your workspaces.');
    expect(container.querySelector('.workspace-shell')).toBeNull();
    expect(fetchWorkspaces).toHaveBeenCalledTimes(1);

    const retry = Array.from(container.querySelectorAll('button')).find((button) => button.textContent === 'Try again');
    expect(retry).toBeDefined();
    await act(async () => retry!.click());

    expect(container.querySelector('h1')?.textContent).toBe(workspace.name);
    expect(container.textContent).toContain('Signed in as Viewer');
    expect(signInWithPassword).not.toHaveBeenCalled();
    const workspaceRequests = fetchWorkspaces.mock.calls.filter(([url]) => url === '/api/v1/workspaces');
    expect(workspaceRequests.map(([, init]) => [init.method ?? 'GET', init.headers.get('Authorization')])).toEqual([
      ['GET', 'Bearer fixture-session-token'],
      ['GET', 'Bearer fixture-session-token'],
    ]);
  });

  it('signs in, creates the first workspace, and enters the shell as the verified Founder', async () => {
    configure();
    signInWithPassword.mockResolvedValue({ data: { session }, error: null });
    fetchWorkspaces.mockResolvedValueOnce(Response.json({ workspaces: [] }));
    fetchWorkspaces.mockResolvedValueOnce(Response.json({ workspace, membership: {
      id: '00000000-0000-4000-8000-000000000003', workspaceId, userId: actorId, status: 'active', role: 'Founder',
    } }, { status: 201 }));
    await render();
    expect(container.querySelector('h1')?.textContent).toBe('Sign In');
    await submit({ email: 'founder@example.test', password: 'fixture-password' });
    expect(signInWithPassword).toHaveBeenCalledWith({ email: 'founder@example.test', password: 'fixture-password' });
    expect(container.querySelector('h1')?.textContent).toBe('Create your workspace');
    await submit({ name: workspace.name, slug: workspace.slug });
    expect(fetchWorkspaces.mock.calls.slice(0, 2).map(([url, init]) => [url, init.method ?? 'GET', init.headers.get('Authorization')])).toEqual([
      ['/api/v1/workspaces', 'GET', 'Bearer fixture-session-token'],
      ['/api/v1/workspaces', 'POST', 'Bearer fixture-session-token'],
    ]);
    expect(JSON.parse(fetchWorkspaces.mock.calls[1]![1].body)).toEqual({ name: workspace.name, slug: workspace.slug });
    expect(container.querySelector('h1')?.textContent).toBe(workspace.name);
    expect(container.querySelector('[aria-label="Preview role"]')).toBeNull();
    expect(container.textContent).toContain('Signed in as Founder');
    expect(container.textContent).toContain('Live Supabase');
    const pipelineLead = { id: '00000000-0000-4000-8000-000000000010', company_name: 'Pipeline fixture', pipeline_stage: 'Qualified' };
    fetchWorkspaces.mockImplementation((url: string) => {
      if (url === '/api/v1/foundation/invites') return Promise.resolve(Response.json({ data: {
        status: 'invited', emailDelivery: 'failed',
        emailDeliveryError: { code: 'email_address_not_authorized', message: 'Configure custom SMTP in Supabase Auth.' },
      } }, { status: 201 }));
      const dataByPath: Record<string, object> = {
        '/api/v1/foundation': { members: [], audit: [], settings: {
          excludeIndiaDefault: true, dailySendCap: 0, emergencyKillSwitch: false,
        } },
        '/api/v1/company-intelligence': { profile: null, offerings: [], icps: [], campaigns: [] },
        '/api/v1/discovery': { leads: [pipelineLead], sources: [], jobs: [], campaigns: [] },
        '/api/v1/research': { leads: [pipelineLead], findings: [], contacts: [], quotas: [] },
        '/api/v1/crm': { leads: [pipelineLead], notes: [], tags: [], approvals: [], activities: [], drafts: [] },
        '/api/v1/outreach': { leads: [pipelineLead], drafts: [], suppressions: [], tasks: [], meetings: [], deals: [] },
      };
      return Promise.resolve(Response.json({ data: dataByPath[url] ?? {} }));
    });
    const liveControls: Record<string, string> = {
      'Lead Discovery': 'companyName', Research: 'businessSummary', CRM: 'pipelineStage',
      'Outreach & Sales': 'clientName',
    };
    const overviewRequests = fetchWorkspaces.mock.calls.slice(2).map(([url, init]) => [url, init.headers['x-workspace-id'], init.headers.Authorization]);
    expect(overviewRequests).toEqual([
      ['/api/v1/discovery', workspaceId, 'Bearer fixture-session-token'],
      ['/api/v1/research', workspaceId, 'Bearer fixture-session-token'],
      ['/api/v1/outreach', workspaceId, 'Bearer fixture-session-token'],
      ['/api/v1/worker-schedules', workspaceId, 'Bearer fixture-session-token'],
    ]);
    for (const name of ['Company & Campaigns', 'Lead Discovery', 'Research', 'CRM', 'Outreach & Sales', 'Team & Audit']) {
      const tab = container.querySelector<HTMLButtonElement>(`#workspace-navigation button[aria-label="${name}"]`);
      expect(tab, name).not.toBeNull();
      await act(async () => tab!.click());
      expect(tab?.getAttribute('aria-current')).toBe('page');
      expect(container.querySelector('main h1')).not.toBeNull();
      expect(container.querySelector('[aria-label="Workflow Guide"]')).not.toBeNull();
      const controlName = liveControls[name];
      if (controlName) {
        const control = container.querySelector(`[name="${controlName}"]`);
        expect(control).not.toBeNull();
        expect(control?.matches(':disabled')).toBe(false);
        expect(container.textContent).not.toContain('Read-only preview');
      }
    }
    expect(fetchWorkspaces.mock.calls.slice(2 + overviewRequests.length).map(([url, init]) => [url, init.headers['x-workspace-id'], init.headers.Authorization])).toEqual([
      ['/api/v1/company-intelligence', workspaceId, 'Bearer fixture-session-token'],
      ['/api/v1/discovery', workspaceId, 'Bearer fixture-session-token'],
      ['/api/v1/research', workspaceId, 'Bearer fixture-session-token'],
      ['/api/v1/crm', workspaceId, 'Bearer fixture-session-token'],
      ['/api/v1/outreach', workspaceId, 'Bearer fixture-session-token'],
      ['/api/v1/foundation', workspaceId, 'Bearer fixture-session-token'],
    ]);
    await submit({ fullName: 'Fixture Member', email: 'member@example.test' });
    expect(fetchWorkspaces).toHaveBeenCalledWith('/api/v1/foundation/invites', expect.objectContaining({ method: 'POST',
      body: JSON.stringify({ fullName: 'Fixture Member', email: 'member@example.test', role: 'Viewer' }),
    }));
    expect(container.querySelector('[role="alert"]')?.textContent)
      .toBe('This invitation is pending. Configure custom SMTP in Supabase Auth.');
    const companyTab = container.querySelector<HTMLButtonElement>('#workspace-navigation button[aria-label="Company & Campaigns"]');
    await act(async () => companyTab!.click());
    await submit({ websiteUrl: 'https://company.example.test', summary: 'Fixture summary' });
    expect(fetchWorkspaces).toHaveBeenCalledWith('/api/v1/company-intelligence/profile', expect.objectContaining({ method: 'PUT',
      body: JSON.stringify({ websiteUrl: 'https://company.example.test', summary: 'Fixture summary', targetMarkets: [], capabilities: [], opportunities: [] }),
    }));
    const button = [...container.querySelectorAll('button')].find(({ textContent }) => textContent === 'Sign Out');
    await act(async () => button!.click());
    expect(signOut).toHaveBeenCalledOnce();
    expect(container.querySelector('h1')?.textContent).toBe('Sign In');
  });

  it('offers a local preview escape hatch when configured', async () => {
    configure();
    await render();
    const button = [...container.querySelectorAll('button')].find(({ textContent }) => textContent === 'Continue in Local Preview');
    await act(async () => button!.click());
    expect(container.querySelector('h1')?.textContent).toBe('Overview');
    expect(fetchWorkspaces).not.toHaveBeenCalled();
  });

  it('prompts for email confirmation when sign-up has no session', async () => {
    configure();
    signUp.mockResolvedValue({ data: { session: null }, error: null });
    await render();
    const button = [...container.querySelectorAll('button')].find(({ textContent }) => textContent === 'Create an account');
    await act(async () => button!.click());
    await submit({ email: 'founder@example.test', password: 'fixture-password' });
    expect(signUp).toHaveBeenCalledWith({ email: 'founder@example.test', password: 'fixture-password' });
    expect(container.querySelector('[role="status"]')?.textContent).toContain('confirm your account');
    expect(fetchWorkspaces).not.toHaveBeenCalled();
  });
});
