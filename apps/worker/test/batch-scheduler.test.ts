import { describe, expect, it, vi } from 'vitest';
import {
  computeRetryBackoffMs,
  runScheduledBatch,
  TransientBatchError,
  type ScheduledCampaign,
} from '../src/batch-scheduler.js';

function campaign(id: string, overrides: Partial<ScheduledCampaign> = {}): ScheduledCampaign {
  return { workspaceId: 'workspace-1', campaignId: id, status: 'Active', isPausedManually: false, ...overrides };
}

describe('computeRetryBackoffMs', () => {
  it('doubles the delay and caps large attempts', () => {
    const options = { baseDelayMs: 100, maxDelayMs: 500 };
    expect([1, 2, 3, 4, 10_000].map((attempt) => computeRetryBackoffMs(attempt, options)))
      .toEqual([100, 200, 400, 500, 500]);
    expect(() => computeRetryBackoffMs(0)).toThrow(RangeError);
  });
});

describe('runScheduledBatch', () => {
  it('skips manually paused and non-Active campaigns and takes the first eligible items in order', async () => {
    const first = campaign('b');
    const second = campaign('c');
    const laterWorkspace = campaign('a', { workspaceId: 'workspace-2' });
    const processCampaign = vi.fn();
    const summary = await runScheduledBatch([
      laterWorkspace,
      campaign('draft', { status: 'Draft' }),
      second,
      campaign('manual', { isPausedManually: true }),
      campaign('paused', { status: 'Paused' }),
      first,
      campaign('archived', { status: 'Archived' }),
    ], { processCampaign, batchSize: 2 });

    expect(processCampaign.mock.calls).toEqual([[first, 1], [second, 1]]);
    expect(summary).toMatchObject({ processed: 2, skippedManualPause: 1, skippedInactive: 3, deferredByLimit: 1 });
  });

  it('leaves the quota-blocked item and remaining batch work pending', async () => {
    const processCampaign = vi.fn()
      .mockResolvedValueOnce({ shouldPauseJob: false })
      .mockResolvedValueOnce({ shouldPauseJob: true });
    const wait = vi.fn();
    const summary = await runScheduledBatch(
      [campaign('a'), campaign('b'), campaign('c'), campaign('d')],
      { processCampaign, batchSize: 3, wait },
    );

    expect(processCampaign).toHaveBeenCalledTimes(2);
    expect(wait).not.toHaveBeenCalled();
    expect(summary).toMatchObject({ processed: 1, pausedQuota: 2, deferredByLimit: 1, retried: 0, failed: 0 });
  });

  it('backs off between transient attempts, reports exhausted failures, and continues the batch', async () => {
    const failing = campaign('a', { jobId: 'job-1' });
    const successful = campaign('b');
    const processCampaign = vi.fn()
      .mockRejectedValueOnce(new TransientBatchError())
      .mockRejectedValueOnce(new TransientBatchError())
      .mockRejectedValueOnce(new TransientBatchError())
      .mockResolvedValueOnce(undefined);
    const wait = vi.fn().mockResolvedValue(undefined);
    const summary = await runScheduledBatch([failing, successful], {
      processCampaign, maxAttempts: 3, backoff: { baseDelayMs: 10 }, wait,
    });

    expect(processCampaign.mock.calls).toEqual([[failing, 1], [failing, 2], [failing, 3], [successful, 1]]);
    expect(wait.mock.calls).toEqual([[10], [20]]);
    expect(summary).toMatchObject({
      processed: 1,
      retried: 2,
      failed: 1,
      failures: [{ workspaceId: 'workspace-1', campaignId: 'a', jobId: 'job-1', attempts: 3, reason: 'retry_exhausted' }],
    });
  });

  it('counts a successful retry and reports permanent errors without retrying them', async () => {
    const processCampaign = vi.fn()
      .mockRejectedValueOnce(new TransientBatchError())
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('permanent'));
    const wait = vi.fn().mockResolvedValue(undefined);
    const summary = await runScheduledBatch([campaign('a'), campaign('b')], { processCampaign, wait });

    expect(wait).toHaveBeenCalledTimes(1);
    expect(summary).toMatchObject({
      processed: 1,
      retried: 1,
      failed: 1,
      failures: [{ campaignId: 'b', attempts: 1, reason: 'permanent_failure' }],
    });
  });
});
