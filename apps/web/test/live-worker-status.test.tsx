import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { LiveWorkerStatus } from '../src/components/LiveWorkerStatus.js';

it('renders durable worker times, failures and the live-send hold for a Viewer', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const mount = document.createElement('div');
  document.body.append(mount);
  const root = createRoot(mount);
  const time = '2026-12-01T00:00:00Z';
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ data: { schedules: [{
    worker_kind: 'delivery', enabled: true, interval_seconds: 600, next_run_at: time,
    last_started_at: time, last_finished_at: time, last_outcome: 'reconciled',
    last_failure_code: 'delivery_needs_review', last_failure_at: time, lease_until: null, consecutive_failures: 0,
  }] } }));
  vi.stubGlobal('fetch', fetcher);
  try {
    await act(async () => root.render(<LiveWorkerStatus session={{ workspaceId: 'scope', actorId: 'viewer', actorRole: 'Viewer', accessToken: 'token' }} />));
    expect(fetcher).toHaveBeenCalledWith('/api/v1/worker-schedules', expect.objectContaining({
      headers: { Authorization: 'Bearer token', 'x-workspace-id': 'scope' },
    }));
    expect(mount.textContent).toContain('Automatic live email sending is disabled.');
    expect(mount.textContent).toContain('Delivery requires review');
    expect(mount.querySelectorAll('time')).toHaveLength(4);
    expect(mount.querySelector('form')).toBeNull();
  } finally {
    act(() => root.unmount());
    mount.remove();
    vi.unstubAllGlobals();
  }
});
