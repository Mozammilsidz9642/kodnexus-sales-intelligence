import { useEffect, useRef, useState } from 'react';
import type { WorkspaceSession } from './AuthWorkspaceGate.js';

type Resource = 'foundation' | 'company-intelligence' | 'discovery' | 'research' | 'crm' | 'outreach';

async function requestWorkspace<T>(session: Pick<WorkspaceSession, 'accessToken' | 'workspaceId'>, path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(`/api/v1/${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${session.accessToken}`, 'x-workspace-id': session.workspaceId,
      ...(init.body ? { 'Content-Type': 'application/json' } : {}) },
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload?.data) throw new Error(payload?.error?.message ?? 'Workspace data is unavailable.');
  return payload.data as T;
}

export function useLiveData<T>(session: WorkspaceSession, resource: Resource) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  const writing = useRef(false);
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

  async function save(method: string, path: string, body?: unknown) {
    if (writing.current) return false;
    writing.current = true;
    setBusy(true);
    setError('');
    try {
      await requestWorkspace(session, `${resource}/${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body) });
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

  return { data, error, busy, save, reload: () => { setError(''); setRevision((value) => value + 1); } };
}
