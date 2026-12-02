import {
  workspaceAccessSchema, workspaceCreateSchema, workspaceListSchema, type WorkspaceAccess,
} from '@kodnexus/shared';
import type { Session, SupabaseClient } from '@supabase/supabase-js';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { InvitationSignIn } from './InvitationSignIn.js';
import { workspaceAccessLostEvent } from './live-workspace-data.js';

export type WorkspaceSession = {
  workspaceId: string;
  actorId: string;
  actorRole: WorkspaceAccess['membership']['role'];
  accessToken: string;
};

type GateProps = {
  client: SupabaseClient;
  onPreview: () => void;
  themeControl: ReactNode;
  children: (context: WorkspaceSession, name: string, signOut: () => void) => ReactNode;
};

function GatePanel({ title, children, onPreview, themeControl }: {
  title: string; children: ReactNode; onPreview?: () => void; themeControl: ReactNode;
}) {
  return (
    <main className="auth-gate">
      <section className="auth-card" aria-labelledby="auth-title">
        <div className="auth-card-header"><p className="auth-brand">Kodnexus Sales Intelligence</p>{themeControl}</div>
        <h1 id="auth-title">{title}</h1>
        {children}
        {onPreview && <button type="button" className="button button-quiet" onClick={onPreview}>Continue in Local Preview</button>}
      </section>
    </main>
  );
}

function SignIn({ client, onPreview, onSession, onInvitation, themeControl }: {
  client: SupabaseClient; onPreview: () => void; onSession: (session: Session) => void;
  onInvitation: () => void; themeControl: ReactNode;
}) {
  const [signUp, setSignUp] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const title = signUp ? 'Sign Up' : 'Sign In';

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const form = new FormData(event.currentTarget);
    const credentials = { email: String(form.get('email')).trim(), password: String(form.get('password')) };
    setPending(true);
    setError('');
    setNotice('');
    try {
      const result = signUp
        ? await client.auth.signUp(credentials)
        : await client.auth.signInWithPassword(credentials);
      if (result.error) setError(result.error.message);
      else if (result.data.session) onSession(result.data.session);
      else if (signUp) setNotice('Check your email to confirm your account, then sign in.');
    } catch {
      setError('Authentication is unavailable. Try again.');
    } finally {
      setPending(false);
    }
  }

  return (
    <GatePanel title={title} onPreview={onPreview} themeControl={themeControl}>
      <form className="auth-form" onSubmit={submit}>
        <label>Email<input name="email" type="email" autoComplete="email" required /></label>
        <label>Password<input name="password" type="password" autoComplete={signUp ? 'new-password' : 'current-password'} required /></label>
        {error && <p role="alert">{error}</p>}
        {notice && <p role="status">{notice}</p>}
        <button type="submit" className="button button-primary" disabled={pending}>{title}</button>
      </form>
      <button type="button" className="button button-quiet" disabled={pending} onClick={() => {
        setSignUp(!signUp);
        setError('');
        setNotice('');
      }}>{signUp ? 'Sign In instead' : 'Create an account'}</button>
      <button type="button" className="button button-quiet" disabled={pending} onClick={onInvitation}>Sign in with an email code</button>
    </GatePanel>
  );
}

async function workspaceRequest(accessToken: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${accessToken}`);
  if (init.body) headers.set('Content-Type', 'application/json');
  const response = await fetch('/api/v1/workspaces', { ...init, headers });
  if (response.status === 409) throw new Error('That workspace slug is already in use.');
  if (!response.ok) throw new Error('Could not reach your workspace. Try again.');
  return response.json() as Promise<unknown>;
}

function SignedInWorkspace({ session, onPreview, signOut, children, themeControl }: {
  session: Session; onPreview: () => void; signOut: () => void; children: GateProps['children']; themeControl: ReactNode;
}) {
  const [workspaces, setWorkspaces] = useState<WorkspaceAccess[]>();
  const [selectedId, setSelectedId] = useState('');
  const [loadError, setLoadError] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [error, setError] = useState('');
  const [creating, setCreating] = useState(false);
  const [accessLost, setAccessLost] = useState(false);
  const workspaceVersion = useRef(0);
  const activeWorkspace = useRef<string>(undefined);
  const { access_token: accessToken, user: { id: actorId } } = session;

  useEffect(() => {
    const controller = new AbortController();
    let checking = false;
    async function refresh() {
      if (checking) return;
      checking = true;
      const version = workspaceVersion.current;
      const isCurrent = () => !controller.signal.aborted && version === workspaceVersion.current;
      await workspaceRequest(accessToken, { signal: controller.signal })
      .then((payload) => workspaceListSchema.parse(payload))
      .then(({ workspaces: entries }) => {
        if (!isCurrent()) return;
        const active = entries.filter(({ membership }) => membership.userId === actorId);
        if (activeWorkspace.current && !active.some(({ workspace }) => workspace.id === activeWorkspace.current)) setAccessLost(true);
        setWorkspaces(active);
        setLoadError(false);
      })
      .catch(() => { if (isCurrent()) setLoadError(true); })
      .finally(() => { checking = false; });
    }
    function loseAccess(event: Event) {
      const workspaceId: string = (event as CustomEvent<string>).detail;
      workspaceVersion.current++;
      setAccessLost(true);
      setWorkspaces((current) => current?.filter(({ workspace }) => workspace.id !== workspaceId));
      setLoadAttempt((attempt) => attempt + 1);
    }
    void refresh();
    const interval = window.setInterval(refresh, 30_000);
    window.addEventListener('focus', refresh);
    window.addEventListener(workspaceAccessLostEvent, loseAccess);
    return () => {
      controller.abort();
      window.clearInterval(interval);
      window.removeEventListener('focus', refresh);
      window.removeEventListener(workspaceAccessLostEvent, loseAccess);
    };
  }, [accessToken, actorId, loadAttempt]);

  async function createWorkspace(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (creating) return;
    const fields = new FormData(event.currentTarget);
    const input = workspaceCreateSchema.safeParse({ name: fields.get('name'), slug: fields.get('slug') });
    if (!input.success) {
      setError('Enter a name and a slug with lowercase letters, numbers, and single hyphens.');
      return;
    }

    setCreating(true);
    setError('');
    try {
      const payload = await workspaceRequest(accessToken, { method: 'POST', body: JSON.stringify(input.data) });
      const created = workspaceAccessSchema.parse(payload);
      if (created.membership.userId !== actorId || created.membership.role !== 'Founder') {
        throw new Error('Could not confirm the new workspace membership.');
      }
      workspaceVersion.current++;
      setWorkspaces((current) => [...(current ?? []).filter(({ workspace }) => workspace.id !== created.workspace.id), created]);
      setSelectedId(created.workspace.id);
      setLoadError(false);
    } catch (cause) {
      setError(cause instanceof Error && cause.message === 'That workspace slug is already in use.'
        ? cause.message : 'Could not create the workspace. Try again.');
    } finally {
      setCreating(false);
    }
  }

  const selected = workspaces?.find(({ workspace }) => workspace.id === selectedId) ?? workspaces?.[0];
  useEffect(() => { activeWorkspace.current = selected?.workspace.id; }, [selected?.workspace.id]);
  if (selected && !loadError) {
    return (
      <>
        {workspaces && workspaces.length > 1 && (
          <label className="workspace-switcher">Active workspace
            <select value={selected.workspace.id} onChange={(event) => setSelectedId(event.target.value)}>
              {workspaces.map(({ workspace }) => <option key={workspace.id} value={workspace.id}>{workspace.name}</option>)}
            </select>
          </label>
        )}
        {children({ workspaceId: selected.workspace.id, actorId, actorRole: selected.membership.role, accessToken }, selected.workspace.name, signOut)}
      </>
    );
  }

  return (
    <GatePanel title={workspaces && !loadError ? 'Create your workspace' : 'Your workspaces'} onPreview={onPreview} themeControl={themeControl}>
      {accessLost && <p role="status">Your access to the previous workspace has ended.</p>}
      {loadError ? (
        <>
          <p role="alert">Could not load your workspaces.</p>
          <button type="button" className="button button-primary" onClick={() => {
            setLoadError(false);
            setWorkspaces(undefined);
            setLoadAttempt((current) => current + 1);
          }}>Try again</button>
        </>
      ) : !workspaces ? <p role="status">Loading workspaces…</p> : (
        <form className="auth-form" onSubmit={createWorkspace}>
          <label>Workspace name<input name="name" maxLength={120} required /></label>
          <label>Workspace slug<input name="slug" maxLength={63} placeholder="my-workspace" required /></label>
          {error && <p role="alert">{error}</p>}
          <button type="submit" className="button button-primary" disabled={creating}>Create workspace</button>
        </form>
      )}
      <button type="button" className="button button-quiet" onClick={signOut}>Sign Out</button>
    </GatePanel>
  );
}

export function AuthWorkspaceGate({ client, onPreview, children, themeControl }: GateProps) {
  const [session, setSession] = useState<Session | null>();
  const [error, setError] = useState('');
  const [invitation, setInvitation] = useState(() => new URLSearchParams(window.location.search).get('invite') === '1');

  function closeInvitation() {
    const url = new URL(window.location.href);
    if (url.searchParams.has('invite')) {
      url.searchParams.delete('invite');
      window.history.replaceState(window.history.state, '', url);
    }
    setInvitation(false);
  }

  useEffect(() => {
    const { data: { subscription } } = client.auth.onAuthStateChange((_event, nextSession) => {
      setSession(nextSession);
      setError('');
    });
    return () => subscription.unsubscribe();
  }, [client]);

  async function signOut() {
    try {
      const result = await client.auth.signOut();
      if (result.error) setError('Could not sign out. Try again.');
      else setSession(null);
    } catch {
      setError('Could not sign out. Try again.');
    }
  }

  if (invitation) return <GatePanel title="Verify your email" onPreview={onPreview} themeControl={themeControl}>
    <InvitationSignIn client={client} onBack={closeInvitation} onSession={(verified) => {
      setSession(verified);
      closeInvitation();
    }} />
  </GatePanel>;
  if (session === undefined) return <GatePanel title="Sign In" onPreview={onPreview} themeControl={themeControl}><p role="status">Checking session…</p></GatePanel>;
  if (!session) return <SignIn client={client} onPreview={onPreview} onSession={setSession} onInvitation={() => setInvitation(true)} themeControl={themeControl} />;
  return (
    <>
      {error && <p className="auth-error" role="alert">{error}</p>}
      <SignedInWorkspace key={session.user.id} session={session} onPreview={onPreview} signOut={() => { void signOut(); }} themeControl={themeControl}>
        {children}
      </SignedInWorkspace>
    </>
  );
}
