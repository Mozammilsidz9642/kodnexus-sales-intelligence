import { useEffect, useRef, useState } from 'react';
import type { WorkspaceSession } from './AuthWorkspaceGate.js';

type Resource = 'foundation' | 'company-intelligence' | 'discovery' | 'research' | 'crm' | 'outreach' | 'worker-schedules';
export const workspaceAccessLostEvent = 'kodnexus:workspace-access-lost';

export async function requestWorkspace<T>(session: Pick<WorkspaceSession, 'accessToken' | 'workspaceId'>, path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(`/api/v1/${path}`, {
    cache: 'no-store',
    ...init,
    headers: { Authorization: `Bearer ${session.accessToken}`, 'x-workspace-id': session.workspaceId,
      ...(init.body ? { 'Content-Type': 'application/json' } : {}) },
  });
  const payload = await response.json().catch(() => null);
  if (response.status === 403 && payload?.error?.message === 'Active workspace membership is required') {
    window.dispatchEvent(new CustomEvent(workspaceAccessLostEvent, { detail: session.workspaceId }));
  }
  if (!response.ok || !payload?.data) throw new Error(payload?.error?.message ?? 'Workspace data is unavailable.');
  return payload.data as T;
}

export function useLiveData<T>(session: WorkspaceSession, resource: Resource, pollWhile?: (data: T) => boolean,
  pollInterval = 4_000, maxPolls = 30) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  const writing = useRef(false);
  const polls = useRef(0);
  const { workspaceId, accessToken, actorId, actorRole } = session;

  useEffect(() => {
    const abort = new AbortController();
    void requestWorkspace<T>({ workspaceId, accessToken }, resource, { signal: abort.signal })
      .then((value) => { if (!abort.signal.aborted) setData(value); })
      .catch(() => {
        if (!abort.signal.aborted) {
          setData(undefined);
          setError('Could not load workspace data.');
        }
      });
    return () => abort.abort();
  }, [workspaceId, accessToken, actorId, actorRole, resource, revision]);

  useEffect(() => {
    if (data === undefined || !pollWhile?.(data) || busy || polls.current >= maxPolls) return;
    const timer = window.setTimeout(() => {
      polls.current++;
      setRevision((value) => value + 1);
    }, pollInterval);
    return () => window.clearTimeout(timer);
  }, [data, busy, pollWhile, pollInterval, maxPolls]);

  async function save(method: string, path: string, body?: unknown, onSaved?: (result: unknown) => void) {
    if (writing.current) return false;
    writing.current = true;
    setBusy(true);
    setError('');
    try {
      const result = await requestWorkspace(session, `${resource}/${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body) });
      onSaved?.(result);
      polls.current = 0;
      try {
        setData(await requestWorkspace<T>(session, resource));
      } catch {
        setData(undefined);
        setError('The change was saved. Reload to display the latest workspace data.');
      }
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not save the workspace data.');
      return false;
    } finally {
      writing.current = false;
      setBusy(false);
    }
  }

  return { data, error, busy, save, reload: () => { polls.current = 0; setError(''); setRevision((value) => value + 1); } };
}
