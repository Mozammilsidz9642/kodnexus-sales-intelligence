import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { LiveDiscovery } from '../src/components/pipeline/LivePipelineViews.js';

const session = { workspaceId: 'fixture-workspace', workspaceName: 'Fixture', actorId: 'fixture-actor',
  actorRole: 'Founder' as const, accessToken: 'fixture-token' };

it('polls a running live job and stops once it completes', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const mount = document.createElement('div');
  document.body.append(mount);
  const root = createRoot(mount);
  const result = (status: string, progress_pct: number) =>
    Response.json({ data: { jobs: [{ id: 'job', status, progress_pct }], campaigns: [], leads: [], sources: [] } });
  const request = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(result('running', 33))
    .mockResolvedValueOnce(result('completed', 100));
  vi.stubGlobal('fetch', request);
  try {
    await act(async () => root.render(<LiveDiscovery session={session} onManageCampaigns={() => {}} />));
    expect(mount.textContent).toContain('running · 33%');
    await act(async () => { await vi.advanceTimersByTimeAsync(4_000); });
    expect(mount.textContent).toContain('completed · 100%');
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(request).toHaveBeenCalledTimes(2);
    expect(request).toHaveBeenLastCalledWith('/api/v1/discovery', expect.objectContaining({
      headers: { Authorization: 'Bearer fixture-token', 'x-workspace-id': 'fixture-workspace' },
    }));
  } finally {
    act(() => root.unmount());
    mount.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
