import { describe, expect, it } from 'vitest';
import { deduplicateCompanies, normalizeDomain } from '../src/dedup.js';
import { DiscoveryJobEngine, InMemoryDiscoveryJobStore } from '../src/job-engine.js';

const scope = {
  workspaceId: '00000000-0000-4000-8000-000000000001',
  campaignId: '00000000-0000-4000-8000-000000000002',
};
const otherWorkspace = { ...scope, workspaceId: '00000000-0000-4000-8000-000000000003' };
const otherCampaign = { ...scope, campaignId: '00000000-0000-4000-8000-000000000004' };

function setup() {
  const store = new InMemoryDiscoveryJobStore();
  let time = 10_000;
  const makeEngine = () => new DiscoveryJobEngine(store, { now: () => time, leaseDurationMs: 100 });
  return {
    engine: makeEngine(),
    makeEngine,
    store,
    elapse: (duration: number) => { time += duration; },
  };
}

describe('company domain deduplication', () => {
  it.each([
    ['https://www.Example.com/path', 'example.com'],
    ['WWW.Example.com.', 'example.com'],
    ['https://careers.example.com:443', 'careers.example.com'],
    ['https://bücher.example', 'xn--bcher-kva.example'],
    ['https://user:pass@example.com', null],
    ['ftp://example.com', null],
    ['https://127.0.0.1', null],
    ['https://[2001:db8::1]/', null],
    ['unknown', null],
  ])('normalizes %s to %s', (input, expected) => {
    expect(normalizeDomain(input)).toBe(expected);
  });

  it('deduplicates provided companies within each workspace and keeps domainless rows', () => {
    const candidates = [
      { workspaceId: scope.workspaceId, companyName: 'One', websiteUrl: 'https://www.example.com/path' },
      { workspaceId: scope.workspaceId, companyName: 'Duplicate', normalizedDomain: 'EXAMPLE.COM' },
      { workspaceId: otherWorkspace.workspaceId, companyName: 'Other workspace', websiteUrl: 'https://example.com' },
      { workspaceId: scope.workspaceId, companyName: 'Already saved', websiteUrl: 'https://old.example' },
      { workspaceId: scope.workspaceId, companyName: 'No domain A' },
      { workspaceId: scope.workspaceId, companyName: 'No domain B', websiteUrl: null },
    ];

    const unique = deduplicateCompanies(candidates, [
      { workspaceId: scope.workspaceId, normalizedDomain: 'old.example' },
    ]);
    expect(unique.map(({ companyName, normalizedDomain }) => [companyName, normalizedDomain])).toEqual([
      ['One', 'example.com'],
      ['Other workspace', 'example.com'],
      ['No domain A', null],
      ['No domain B', null],
    ]);
    expect(candidates[0]).not.toHaveProperty('normalizedDomain');
  });
});

describe('discovery job engine', () => {
  it('atomically prevents duplicate active jobs per workspace and campaign', async () => {
    const { engine, makeEngine, store } = setup();
    const results = await Promise.allSettled([
      engine.enqueue(scope, { triggerType: 'manual' }),
      makeEngine().enqueue(scope, { triggerType: 'scheduled' }),
    ]);
    expect(results.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
    expect(results.find(({ status }) => status === 'rejected')).toMatchObject({
      reason: { code: 'ACTIVE_JOB_EXISTS' },
    });
    const jobs = await store.transact(scope, (state) => state.jobs);
    expect(jobs).toHaveLength(1);
    const job = jobs[0]!;
    const claims = await Promise.allSettled([
      engine.claim(scope, job.id),
      makeEngine().claim(scope, job.id),
    ]);
    expect(claims.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
    await expect(engine.enqueue(scope, { triggerType: 'manual' })).rejects.toMatchObject({
      code: 'ACTIVE_JOB_EXISTS',
    });
    await expect(engine.enqueue(otherWorkspace, { triggerType: 'scheduled' })).resolves.toMatchObject({
      status: 'queued',
    });
    await expect(engine.enqueue(otherCampaign, { triggerType: 'scheduled' })).resolves.toMatchObject({
      status: 'queued',
    });
    await expect(engine.claim(otherWorkspace, job.id)).rejects.toMatchObject({ code: 'JOB_NOT_FOUND' });
  });

  it('never lets a scheduled trigger clear the manual campaign pause', async () => {
    const { engine, store } = setup();
    const queued = await engine.enqueue(scope, { triggerType: 'scheduled' });
    await store.transact(scope, (state) => { state.isPausedManually = true; });
    await expect(engine.claim(scope, queued.id)).rejects.toMatchObject({ code: 'CAMPAIGN_PAUSED' });
    await expect(engine.pause(scope, queued.id)).resolves.toMatchObject({
      status: 'paused',
      isPausedManually: true,
    });
    await engine.cancel(scope, queued.id);
    await expect(engine.enqueue(scope, { triggerType: 'scheduled' })).rejects.toMatchObject({
      code: 'CAMPAIGN_PAUSED',
    });
    expect(await store.transact(scope, (state) => state.isPausedManually)).toBe(true);
    await expect(engine.enqueue(scope, { triggerType: 'manual' })).resolves.toMatchObject({
      status: 'queued',
      isPausedManually: false,
    });
  });

  it('stores progress atomically and makes replay of the same checkpoint idempotent', async () => {
    const { engine, makeEngine } = setup();
    const queued = await engine.enqueue(scope, {
      triggerType: 'scheduled',
      configSnapshot: { excludeIndiaDefault: false, sourceKeys: ['registry'] },
    });
    const running = await engine.claim(scope, queued.id);
    const token = running.lease!.token;
    const update = {
      expectedRevision: running.revision,
      currentStage: 'collecting',
      progressPct: 40.5,
      checkpoint: { cursor: 'start-next-page' },
    };
    const advanced = await engine.advance(scope, queued.id, token, update);
    expect(advanced).toMatchObject({
      currentStage: update.currentStage,
      progressPct: update.progressPct,
      checkpoint: update.checkpoint,
      configSnapshot: queued.configSnapshot,
    });
    expect(await makeEngine().advance(scope, queued.id, token, update)).toEqual(advanced);
    await expect(engine.advance(scope, queued.id, token, {
      ...update,
      checkpoint: { cursor: 'stale' },
    })).rejects.toMatchObject({ code: 'STALE_CHECKPOINT' });
    await expect(engine.advance(scope, queued.id, token, {
      ...update,
      expectedRevision: advanced.revision,
      progressPct: 10,
    })).rejects.toMatchObject({ code: 'PROGRESS_REGRESSION' });
  });

  it('recovers expired runs and fences the previous worker after resume and claim', async () => {
    const { engine, makeEngine, elapse } = setup();
    const queued = await engine.enqueue(scope, { triggerType: 'manual' });
    const running = await engine.claim(scope, queued.id);
    const token = running.lease!.token;
    const update = {
      expectedRevision: running.revision,
      currentStage: 'collecting',
      progressPct: 25,
      checkpoint: { cursor: 'resume-here' },
    };
    await engine.advance(scope, queued.id, token, update);
    const restarted = makeEngine();
    await expect(restarted.recoverInterrupted(scope, queued.id)).rejects.toMatchObject({
      code: 'LEASE_ACTIVE',
    });
    elapse(100);
    await expect(restarted.recoverInterrupted(scope, queued.id)).resolves.toMatchObject({
      status: 'paused',
      currentStage: 'collecting',
      progressPct: 25,
      checkpoint: { cursor: 'resume-here' },
      isPausedManually: false,
      lease: null,
    });
    await expect(restarted.enqueue(scope, { triggerType: 'scheduled' })).rejects.toMatchObject({
      code: 'ACTIVE_JOB_EXISTS',
    });
    await restarted.resume(scope, queued.id);
    const reclaimed = await restarted.claim(scope, queued.id);
    expect(reclaimed.lease?.token).not.toBe(token);
    await expect(engine.advance(scope, queued.id, token, update)).rejects.toMatchObject({
      code: 'STALE_LEASE',
    });
  });

  it('supports pause, explicit resume, retry after failure, and cancellation', async () => {
    const { engine } = setup();
    const queued = await engine.enqueue(scope, { triggerType: 'manual' });
    const running = await engine.claim(scope, queued.id);
    const token = running.lease!.token;
    await engine.advance(scope, queued.id, token, {
      expectedRevision: running.revision,
      currentStage: 'collecting',
      progressPct: 50,
      checkpoint: { nextPage: 2 },
    });
    const paused = await engine.pause(scope, queued.id);
    expect(paused).toMatchObject({
      status: 'paused',
      checkpoint: { nextPage: 2 },
      isPausedManually: true,
      lease: null,
    });
    expect(await engine.pause(scope, queued.id)).toEqual(paused);
    const resumed = await engine.resume(scope, queued.id);
    expect(resumed).toMatchObject({
      status: 'queued',
      isPausedManually: false,
      progressPct: 50,
      checkpoint: { nextPage: 2 },
    });
    const secondRun = await engine.claim(scope, queued.id);
    await engine.fail(scope, queued.id, secondRun.lease!.token, 'Temporary provider error');
    const retry = await engine.retry(scope, queued.id);
    expect(retry).toMatchObject({
      id: queued.id,
      status: 'queued',
      triggerType: 'retry',
      currentStage: 'collecting',
      progressPct: 50,
      checkpoint: { nextPage: 2 },
      errorMessage: null,
    });
    const cancelled = await engine.cancel(scope, queued.id);
    expect(cancelled).toMatchObject({ status: 'cancelled', lease: null });
    expect(await engine.cancel(scope, queued.id)).toEqual(cancelled);
    await expect(engine.retry(scope, queued.id)).rejects.toMatchObject({ code: 'INVALID_TRANSITION' });
  });
});
