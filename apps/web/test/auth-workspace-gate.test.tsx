import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../src/App.js';

const { createClient, onAuthStateChange, unsubscribe, signInWithPassword, signUp, signOut } = vi.hoisted(() => ({
  createClient: vi.fn(), onAuthStateChange: vi.fn(), unsubscribe: vi.fn(),
  signInWithPassword: vi.fn(), signUp: vi.fn(), signOut: vi.fn(),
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
  for (const key of ['VITE_SUPABASE_URL', 'VITE_SUPABASE_ANON_KEY', 'VITE_SUPABASE_PUBLISHABLE_KEY']) vi.stubEnv(key, '');
  vi.stubGlobal('fetch', fetchWorkspaces);
  createClient.mockReturnValue({ auth: { onAuthStateChange, signInWithPassword, signUp, signOut } });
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
  delete document.documentElement.dataset.theme;
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('workspace authentication gate', () => {
  it('renders the existing preview without Supabase configuration', async () => {
    await render();
    expect(container.querySelector('h1')?.textContent).toBe('Overview');
    expect(container.querySelector('[aria-label="Preview role"]')).not.toBeNull();
    expect(createClient).not.toHaveBeenCalled();
    expect(fetchWorkspaces).not.toHaveBeenCalled();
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
    expect(fetchWorkspaces.mock.calls.map(([url, init]) => [url, init.method ?? 'GET', init.headers.get('Authorization')])).toEqual([
      ['/api/v1/workspaces', 'GET', 'Bearer fixture-session-token'],
      ['/api/v1/workspaces', 'POST', 'Bearer fixture-session-token'],
    ]);
    expect(JSON.parse(fetchWorkspaces.mock.calls[1]![1].body)).toEqual({ name: workspace.name, slug: workspace.slug });
    expect(container.querySelector('h1')?.textContent).toBe(workspace.name);
    expect(container.querySelector('[aria-label="Preview role"]')).toBeNull();
    expect(container.textContent).toContain('Signed in as Founder');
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
