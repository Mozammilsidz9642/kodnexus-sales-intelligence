import { discoveryJobSchema, type DiscoveryJob } from '@kodnexus/shared';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

export type CampaignScope = {
  workspaceId: string;
  campaignId: string;
};

export type StoredDiscoveryJob = DiscoveryJob & {
  id: string;
  workspaceId: string;
  revision: number;
  lease: { token: string; expiresAt: number } | null;
  errorMessage: string | null;
};

export type CampaignJobState = {
  isPausedManually: boolean;
  jobs: StoredDiscoveryJob[];
};

export interface DiscoveryJobStore {
  /**
   * Read and commit the campaign pause flag and job changes under one lock for this scope.
   * A thrown callback rolls back the change. A durable adapter must also retain leases and revisions.
   */
  transact<T>(scope: CampaignScope, change: (state: CampaignJobState) => T): Promise<T>;
}

/** Reference store for one process. The callback runs synchronously on an isolated copy. */
export class InMemoryDiscoveryJobStore implements DiscoveryJobStore {
  private readonly states = new Map<string, CampaignJobState>();

  async transact<T>(scope: CampaignScope, change: (state: CampaignJobState) => T): Promise<T> {
    const key = JSON.stringify([scope.workspaceId, scope.campaignId]);
    const draft = structuredClone(
      this.states.get(key) ?? { isPausedManually: false, jobs: [] },
    );
    const result = structuredClone(change(draft));
    this.states.set(key, draft);
    return result;
  }
}

type TransitionCode =
  | 'ACTIVE_JOB_EXISTS'
  | 'CAMPAIGN_PAUSED'
  | 'JOB_NOT_FOUND'
  | 'INVALID_TRANSITION'
  | 'LEASE_ACTIVE'
  | 'STALE_LEASE'
  | 'STALE_CHECKPOINT'
  | 'PROGRESS_REGRESSION';

export class JobTransitionError extends Error {
  constructor(readonly code: TransitionCode) {
    super(code);
    this.name = 'JobTransitionError';
  }
}

type EnqueueOptions = {
  triggerType: Exclude<DiscoveryJob['triggerType'], 'retry'>;
  configSnapshot?: DiscoveryJob['configSnapshot'];
};

type ProgressUpdate = Pick<DiscoveryJob, 'currentStage' | 'progressPct' | 'checkpoint'> & {
  expectedRevision: number;
};

const progressSchema = discoveryJobSchema.pick({
  currentStage: true,
  progressPct: true,
  checkpoint: true,
});

const activeStatuses = new Set<DiscoveryJob['status']>(['queued', 'running', 'paused']);

function requireNoActiveJob(state: CampaignJobState, exceptId?: string) {
  if (state.jobs.some((job) => job.id !== exceptId && activeStatuses.has(job.status))) {
    throw new JobTransitionError('ACTIVE_JOB_EXISTS');
  }
}

function changeStatus(job: StoredDiscoveryJob, status: DiscoveryJob['status']) {
  job.status = status;
  job.lease = null;
  job.revision += 1;
}

export class DiscoveryJobEngine {
  private readonly now: () => number;
  private readonly leaseDurationMs: number;

  constructor(
    private readonly store: DiscoveryJobStore,
    { now = Date.now, leaseDurationMs = 60_000 }: { now?: () => number; leaseDurationMs?: number } = {},
  ) {
    if (!Number.isSafeInteger(leaseDurationMs) || leaseDurationMs <= 0) {
      throw new RangeError('Lease duration must be a positive integer');
    }
    this.now = now;
    this.leaseDurationMs = leaseDurationMs;
  }

  enqueue(scope: CampaignScope, options: EnqueueOptions): Promise<StoredDiscoveryJob> {
    return this.store.transact(scope, (state) => {
      const { triggerType, configSnapshot } = options;
      if (triggerType !== 'manual' && triggerType !== 'scheduled') {
        throw new JobTransitionError('INVALID_TRANSITION');
      }
      if (state.isPausedManually && triggerType === 'scheduled') {
        throw new JobTransitionError('CAMPAIGN_PAUSED');
      }
      requireNoActiveJob(state);

      const job: StoredDiscoveryJob = {
        ...discoveryJobSchema.parse({ triggerType, configSnapshot, campaignId: scope.campaignId }),
        id: randomUUID(),
        workspaceId: scope.workspaceId,
        revision: 0,
        lease: null,
        errorMessage: null,
      };
      if (triggerType === 'manual') state.isPausedManually = false;
      state.jobs.push(job);
      return job;
    });
  }

  claim(scope: CampaignScope, jobId: string): Promise<StoredDiscoveryJob> {
    return this.changeJob(scope, jobId, (job, state) => {
      if (state.isPausedManually || job.isPausedManually) {
        throw new JobTransitionError('CAMPAIGN_PAUSED');
      }
      if (job.status !== 'queued') throw new JobTransitionError('INVALID_TRANSITION');
      if (state.jobs.some((other) =>
        other.id !== jobId && (other.status === 'running' || other.status === 'paused'),
      )) {
        throw new JobTransitionError('ACTIVE_JOB_EXISTS');
      }

      changeStatus(job, 'running');
      job.lease = { token: randomUUID(), expiresAt: this.now() + this.leaseDurationMs };
    });
  }

  advance(
    scope: CampaignScope,
    jobId: string,
    token: string,
    { expectedRevision, ...update }: ProgressUpdate,
  ): Promise<StoredDiscoveryJob> {
    return this.changeJob(scope, jobId, (job, state) => {
      this.assertLiveLease(job, state, token);
      const progress = progressSchema.parse(update);
      const unchanged =
        progress.currentStage === job.currentStage &&
        progress.progressPct === job.progressPct &&
        isDeepStrictEqual(progress.checkpoint, job.checkpoint);
      if (unchanged && (expectedRevision === job.revision || expectedRevision === job.revision - 1)) {
        return;
      }
      if (expectedRevision !== job.revision) throw new JobTransitionError('STALE_CHECKPOINT');
      if (progress.progressPct < job.progressPct) throw new JobTransitionError('PROGRESS_REGRESSION');

      Object.assign(job, progress, {
        revision: job.revision + 1,
        lease: { token, expiresAt: this.now() + this.leaseDurationMs },
      });
    });
  }

  pause(scope: CampaignScope, jobId: string): Promise<StoredDiscoveryJob> {
    return this.changeJob(scope, jobId, (job, state) => {
      if (!activeStatuses.has(job.status)) throw new JobTransitionError('INVALID_TRANSITION');
      if (job.status !== 'paused' || !job.isPausedManually) changeStatus(job, 'paused');
      job.isPausedManually = true;
      state.isPausedManually = true;
    });
  }

  resume(scope: CampaignScope, jobId: string): Promise<StoredDiscoveryJob> {
    return this.changeJob(scope, jobId, (job, state) => {
      if (job.status !== 'paused') throw new JobTransitionError('INVALID_TRANSITION');
      requireNoActiveJob(state, jobId);
      changeStatus(job, 'queued');
      job.isPausedManually = false;
      state.isPausedManually = false;
    });
  }

  cancel(scope: CampaignScope, jobId: string): Promise<StoredDiscoveryJob> {
    return this.changeJob(scope, jobId, (job) => {
      if (job.status === 'cancelled') return;
      if (!activeStatuses.has(job.status)) throw new JobTransitionError('INVALID_TRANSITION');
      changeStatus(job, 'cancelled');
    });
  }

  retry(scope: CampaignScope, jobId: string): Promise<StoredDiscoveryJob> {
    return this.changeJob(scope, jobId, (job, state) => {
      if (job.status !== 'failed') throw new JobTransitionError('INVALID_TRANSITION');
      requireNoActiveJob(state, jobId);
      changeStatus(job, 'queued');
      job.triggerType = 'retry';
      job.errorMessage = null;
      job.isPausedManually = false;
      state.isPausedManually = false;
    });
  }

  recoverInterrupted(scope: CampaignScope, jobId: string): Promise<StoredDiscoveryJob> {
    return this.changeJob(scope, jobId, (job) => {
      if (job.status === 'paused') return;
      if (job.status !== 'running') throw new JobTransitionError('INVALID_TRANSITION');
      if (job.lease && job.lease.expiresAt > this.now()) throw new JobTransitionError('LEASE_ACTIVE');
      changeStatus(job, 'paused');
    });
  }

  fail(scope: CampaignScope, jobId: string, token: string, message: string): Promise<StoredDiscoveryJob> {
    return this.changeJob(scope, jobId, (job, state) => {
      this.assertLiveLease(job, state, token);
      changeStatus(job, 'failed');
      job.errorMessage = message;
    });
  }

  complete(scope: CampaignScope, jobId: string, token: string): Promise<StoredDiscoveryJob> {
    return this.changeJob(scope, jobId, (job, state) => {
      this.assertLiveLease(job, state, token);
      changeStatus(job, 'completed');
      job.progressPct = 100;
    });
  }

  private changeJob(
    scope: CampaignScope,
    jobId: string,
    change: (job: StoredDiscoveryJob, state: CampaignJobState) => void,
  ): Promise<StoredDiscoveryJob> {
    return this.store.transact(scope, (state) => {
      const job = state.jobs.find(({ id }) => id === jobId);
      if (!job) throw new JobTransitionError('JOB_NOT_FOUND');
      change(job, state);
      return job;
    });
  }

  private assertLiveLease(job: StoredDiscoveryJob, state: CampaignJobState, token: string) {
    if (job.status !== 'running' || job.lease?.token !== token || job.lease.expiresAt <= this.now()) {
      throw new JobTransitionError('STALE_LEASE');
    }
    if (state.isPausedManually || job.isPausedManually) throw new JobTransitionError('CAMPAIGN_PAUSED');
  }
}
