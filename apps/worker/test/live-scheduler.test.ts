import { expect, it, vi } from 'vitest';
import { StaleLease, type Rpc } from '../src/live-discovery.js';
import { executeWorkerRun, runScheduler, WorkerConfigurationError } from '../src/live-scheduler.js';

it('uses the database lease before work and resumes deferred jobs at later ticks', async () => {
  const rpc = vi.fn<Rpc>()
    .mockResolvedValueOnce({ state: 'waiting' })
    .mockResolvedValueOnce({ state: 'claimed', token: 'lease' })
    .mockResolvedValueOnce({ allowed: true }).mockResolvedValueOnce({ state: 'queued' }).mockResolvedValueOnce({});
  const job = vi.fn((client: Rpc) => client('existing_worker_rpc', { scope_id: 'workspace' }));
  expect((await executeWorkerRun('workspace', 'discovery', 'scheduled', rpc, job)).state).toBe('waiting');
  expect(job).not.toHaveBeenCalled();
  expect((await executeWorkerRun('workspace', 'discovery', 'scheduled', rpc, job)).state).toBe('deferred');
  expect(rpc.mock.calls.map(([name]) => name)).toEqual([
    'claim_worker_run', 'claim_worker_run', 'renew_worker_run', 'existing_worker_rpc', 'finish_worker_run',
  ]);
});

it('runs delivery recovery using the lease and never invokes the sending callback', async () => {
  const rpc = vi.fn<Rpc>().mockResolvedValueOnce({ state: 'claimed', token: 'lease', action: 'reconcile' })
    .mockResolvedValueOnce({ allowed: true }).mockResolvedValueOnce({ state: 'reconciled', recovered: 1 }).mockResolvedValueOnce({});
  const send = vi.fn();
  await expect(executeWorkerRun('workspace', 'delivery', 'scheduled', rpc, send))
    .resolves.toMatchObject({ state: 'reconciled', failure: 'delivery_needs_review' });
  expect(send).not.toHaveBeenCalled();
  expect(rpc.mock.calls[2]?.[0]).toBe('reconcile_scheduled_delivery');
});

it.each(['stale', 'kill_switch'])('stops before the worker RPC on %s', async (condition) => {
  const rpc = vi.fn<Rpc>().mockResolvedValueOnce({ state: 'claimed', token: 'lease' });
  if (condition === 'stale') rpc.mockRejectedValueOnce(new StaleLease());
  else rpc.mockResolvedValueOnce({ allowed: false }).mockResolvedValueOnce({});
  const result = await executeWorkerRun('workspace', 'research', 'scheduled', rpc, (client) => client('claim_research_work', {}));
  expect(result.state).toBe(condition === 'stale' ? 'interrupted' : 'paused');
  expect(rpc.mock.calls.map(([name]) => name)).not.toContain('claim_research_work');
});

it('records a worker failure and lets other due workers keep running', async () => {
  const rpc = vi.fn<Rpc>((route, args) => Promise.resolve(route === 'claim_worker_run'
    ? { state: 'claimed', token: 'lease', action: args.task === 'delivery' ? 'reconcile' : 'run' }
    : route === 'renew_worker_run' ? { allowed: true } : route === 'reconcile_scheduled_delivery' ? { state: 'reconciled' } : {}));
  const report = vi.fn();
  await runScheduler('workspace', rpc, {
    discovery: async () => { throw new WorkerConfigurationError('missing'); },
    research: async () => ({ claimed: 1, completed: 1 }),
    draft: async () => ({ claimed: 0 }),
  }, { once: true, signal: new AbortController().signal, report });
  expect(report.mock.calls.map(([record]) => record)).toEqual([
    { task: 'discovery', state: 'failed', failure: 'configuration_missing' },
    { task: 'research', state: 'completed' }, { task: 'draft', state: 'idle' }, { task: 'delivery', state: 'reconciled' },
  ]);
});
