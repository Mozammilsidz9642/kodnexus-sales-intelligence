import { expect, it, vi } from 'vitest';
import { createDiscoveryRpc, StaleLease, type Rpc } from '../src/live-discovery.js';
import { executeWorkerRun, runScheduler, WorkerConfigurationError } from '../src/live-scheduler.js';
import { runLiveResearch } from '../src/live-research.js';
import type { EvidenceReport } from '../src/web-researcher.js';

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

it('accepts the real scalar PostgREST completion response for all four scheduler tasks', async () => {
  const fetcher = vi.fn<typeof fetch>(async (url, init) => {
    const route = String(url).split('/').at(-1);
    switch (route) {
      case 'claim_worker_run': {
        const { task } = JSON.parse(String(init?.body));
        return Response.json({ state: 'claimed', token: 'lease', action: task === 'delivery' ? 'reconcile' : 'run' });
      }
      case 'renew_worker_run': return Response.json({ allowed: true });
      case 'reconcile_scheduled_delivery': return Response.json({ state: 'reconciled', recovered: 0 });
      case 'finish_worker_run': return Response.json(true);
      default: throw new Error('Unexpected test route');
    }
  });
  const report = vi.fn();
  await runScheduler('workspace', createDiscoveryRpc('https://project.example.test', 'sb_secret_fixture', fetcher), {
    discovery: async () => ({ state: 'failed', reason: 'unsupported_icp' }),
    research: async () => ({ claimed: 1, completed: 1 }),
    draft: async () => ({ claimed: 0 }),
  }, { once: true, signal: new AbortController().signal, report });
  expect(report.mock.calls.map(([result]) => result)).toEqual([
    { task: 'discovery', state: 'failed', failure: 'worker_failed', reason: 'unsupported_icp' },
    { task: 'research', state: 'completed' }, { task: 'draft', state: 'idle' }, { task: 'delivery', state: 'reconciled' },
  ]);
});

it('reports the failed RPC and safe error code without exposing the response details', async () => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
    code: 'PGRST202', message: 'fixture-private-response',
  }, { status: 404 }));
  const job = vi.fn();
  const report = vi.fn();
  await runScheduler('workspace', createDiscoveryRpc('https://project.example.test', 'sb_secret_fixture', fetcher), {
    discovery: job, research: job, draft: job,
  }, { once: true, signal: new AbortController().signal, report });
  expect(job).not.toHaveBeenCalled();
  expect(report).toHaveBeenNthCalledWith(1, { task: 'discovery', state: 'database_unavailable',
    operation: 'claim_worker_run', databaseCode: 'PGRST202', httpStatus: 404 });
  expect(JSON.stringify(report.mock.calls)).not.toContain('fixture-private-response');
});

it('hands off during one scheduler cycle and continues research after a lead needs review', async () => {
  const first = '00000000-0000-4000-8000-000000000001';
  const second = '00000000-0000-4000-8000-000000000002';
  const visits: string[] = [];
  const researchQueue: string[] = [];
  const verified = 'https://qualified.com';
  const claims = [{ kind: 'summary' as const, evidenceId: 'website-1', quote: 'Public website mentions: software.' }];
  const rpc: Rpc = async (operation, args) => {
    switch (operation) {
      case 'claim_worker_run': return { state: 'claimed', token: 'scheduler-token', action: args.task === 'delivery' ? 'reconcile' : 'run' };
      case 'renew_worker_run': return { allowed: true };
      case 'finish_worker_run': return {};
      case 'claim_research_work': {
        const jobId = researchQueue.shift();
        return jobId ? { state: 'running', jobId, leaseToken: jobId, companyName: jobId, registry: [],
          offering: { name: 'Software' }, icp: {}, websiteUrl: jobId === second ? verified : null } : { state: 'idle' };
      }
      case 'finish_research_without_evidence':
        expect(args.target_job_id).toBe(first);
        visits.push('contact-pending');
        return { state: 'completed', routing: 'needs_review' };
      case 'reserve_research_quota':
        expect(args.target_job_id).toBe(second);
        return { state: 'reserved' };
      case 'persist_research_result':
        expect(args).toMatchObject({ target_job_id: second, evidence: {
          domainMail: { mxStatus: 'available', mailboxExistenceVerified: false },
          workflow: { website: verified, contacts: [{ email: 'office@qualified.com' }] },
        } });
        visits.push('researched');
        return { state: 'completed', routing: 'qualified' };
      case 'reconcile_scheduled_delivery':
        visits.push('reconcile');
        return { state: 'reconciled' };
      default: throw new Error(`Unexpected operation: ${operation}`);
    }
  };
  const report = vi.fn();
  await runScheduler('workspace', rpc, {
    discovery: async () => {
      researchQueue.push(first, second);
      visits.push('discovery');
      return { state: 'completed' };
    },
    research: (client) => runLiveResearch('workspace', 3, [{ provider: 'gemini', key: 'fixture', model: 'fixture' }], {
      rpc: client,
      collect: async ({ websiteUrl }): Promise<EvidenceReport> => websiteUrl ? {
        verifiedWebsite: verified, coverage: 'website_only',
        sources: [{ id: 'website-1', kind: 'website', url: `${verified}/services`, excerpt: 'Software' }],
        contacts: [{ email: 'office@qualified.com', source: `${verified}/contact`,
          excerpt: 'office@qualified.com', retrievedAt: '2026-12-04T08:00:00.000Z',
          contactCategory: 'generic_business', verificationStatus: 'public_source_unverified' }],
      } : { coverage: 'none', sources: [] },
      checkMail: async (website) => ({ domain: website ? 'qualified.com' : null, checkedAt: null,
        mxStatus: website ? 'available' : 'unverified', mailboxExistenceVerified: false }),
      complete: async () => ({ model: 'fixture', result: { summary: claims[0]!.quote,
        painPoints: [], techStackSignals: [], buyingTriggers: [], recommendedAngle: 'Fixture', targetPersonas: [],
        serviceFitScore: 90, opportunityScore: 80, confidenceScore: 85, evidenceIds: ['website-1'],
        grounding: { claims, missingEvidence: [] } } }),
    }),
    draft: async () => {
      visits.push('check-drafts');
      return { claimed: 0 };
    },
  }, { once: true, signal: new AbortController().signal, report });
  expect(visits).toEqual(['discovery', 'contact-pending', 'researched', 'check-drafts', 'reconcile']);
  expect(report).toHaveBeenCalledWith({ task: 'research', state: 'completed', reviewRequired: 1 });
  expect(report).toHaveBeenCalledWith({ task: 'draft', state: 'idle' });
});
