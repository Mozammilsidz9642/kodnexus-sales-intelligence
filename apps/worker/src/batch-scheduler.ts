import { setTimeout as sleep } from 'node:timers/promises';
import type { Campaign, DiscoveryJob } from '@kodnexus/shared';
import type { CampaignScope } from './job-engine.js';

type BackoffOptions = {
  baseDelayMs?: number;
  maxDelayMs?: number;
};

export type ScheduledCampaign = CampaignScope &
  Pick<Campaign, 'status'> &
  Pick<DiscoveryJob, 'isPausedManually'> & { jobId?: string };

type ProcessResult = { shouldPauseJob: boolean } | void;

type BatchOptions = {
  processCampaign: (
    campaign: ScheduledCampaign,
    attempt: number,
  ) => ProcessResult | Promise<ProcessResult>;
  batchSize?: number;
  maxAttempts?: number;
  backoff?: BackoffOptions;
  wait?: (delayMs: number) => Promise<unknown>;
};

type BatchFailure = CampaignScope & {
  jobId?: string;
  attempts: number;
  reason: 'permanent_failure' | 'retry_exhausted';
};

export type BatchRunSummary = {
  processed: number;
  skippedManualPause: number;
  skippedInactive: number;
  deferredByLimit: number;
  pausedQuota: number;
  retried: number;
  failed: number;
  failures: BatchFailure[];
};

/** Processors throw this for failures that are safe to retry. */
export class TransientBatchError extends Error {}

function requirePositiveInteger(value: number, name: string): void {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new RangeError(`${name} must be a positive safe integer.`);
  }
}

/** The first retry uses attempt 1 and waits for baseDelayMs, up to the cap. */
export function computeRetryBackoffMs(
  attempt: number,
  { baseDelayMs = 1_000, maxDelayMs = 30_000 }: BackoffOptions = {},
): number {
  requirePositiveInteger(attempt, 'attempt');
  requirePositiveInteger(baseDelayMs, 'baseDelayMs');
  requirePositiveInteger(maxDelayMs, 'maxDelayMs');
  if (maxDelayMs > 2_147_483_647) {
    throw new RangeError('maxDelayMs exceeds the Node.js timer limit.');
  }
  return Math.min(maxDelayMs, baseDelayMs * 2 ** (attempt - 1));
}

function compareIds(first: string, second: string): number {
  if (first === second) return 0;
  return first < second ? -1 : 1;
}

/** Runs one bounded batch. A quota pause counts the current item and the rest of that batch. */
export async function runScheduledBatch(
  campaigns: readonly ScheduledCampaign[],
  { processCampaign, batchSize = 20, maxAttempts = 3, backoff, wait = sleep }: BatchOptions,
): Promise<BatchRunSummary> {
  requirePositiveInteger(batchSize, 'batchSize');
  requirePositiveInteger(maxAttempts, 'maxAttempts');
  computeRetryBackoffMs(1, backoff);

  const summary: BatchRunSummary = {
    processed: 0,
    skippedManualPause: 0,
    skippedInactive: 0,
    deferredByLimit: 0,
    pausedQuota: 0,
    retried: 0,
    failed: 0,
    failures: [],
  };
  const eligible = campaigns.filter((campaign) => {
    if (campaign.isPausedManually) {
      summary.skippedManualPause++;
      return false;
    }
    if (campaign.status !== 'Active') {
      summary.skippedInactive++;
      return false;
    }
    return true;
  });
  eligible.sort(
    (first, second) =>
      compareIds(first.workspaceId, second.workspaceId) ||
      compareIds(first.campaignId, second.campaignId) ||
      compareIds(first.jobId ?? '', second.jobId ?? ''),
  );

  const batch = eligible.slice(0, batchSize);
  summary.deferredByLimit = eligible.length - batch.length;
  for (const [index, campaign] of batch.entries()) {
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      if (attempt > 1) summary.retried++;
      try {
        const result = await processCampaign(campaign, attempt);
        if (result?.shouldPauseJob) {
          summary.pausedQuota = batch.length - index;
          return summary;
        }
        summary.processed++;
        break;
      } catch (error) {
        const transient = error instanceof TransientBatchError;
        if (transient && attempt < maxAttempts) {
          await wait(computeRetryBackoffMs(attempt, backoff));
          continue;
        }
        summary.failed++;
        summary.failures.push({
          workspaceId: campaign.workspaceId,
          campaignId: campaign.campaignId,
          jobId: campaign.jobId,
          attempts: attempt,
          reason: transient ? 'retry_exhausted' : 'permanent_failure',
        });
        break;
      }
    }
  }
  return summary;
}
