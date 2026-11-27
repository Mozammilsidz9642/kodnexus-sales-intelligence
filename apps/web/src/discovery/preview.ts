import {
  canWrite,
  discoveryRunSchema,
  evaluateDiscoveryEligibility,
  type DiscoveryJob,
  type DiscoveryRun,
  type Role,
} from '@kodnexus/shared';

export type PreviewJob = {
  run: DiscoveryRun;
  status: DiscoveryJob['status'];
  activity: string[];
};

export type PreviewJobs = Partial<Record<string, PreviewJob>>;

export const previewCommands = {
  pause: { label: 'Pause', from: ['queued', 'running'], to: 'paused', event: 'Preview job paused' },
  resume: { label: 'Resume', from: ['paused'], to: 'queued', event: 'Preview job requeued' },
  cancel: { label: 'Cancel', from: ['queued', 'running', 'paused'], to: 'cancelled', event: 'Preview job cancelled' },
  retry: { label: 'Retry', from: ['failed'], to: 'queued', event: 'Preview retry queued' },
  fail: { label: 'Simulate failure', from: ['queued', 'running'], to: 'failed', event: 'Preview failure simulated' },
} satisfies Record<
  string,
  { label: string; from: DiscoveryJob['status'][]; to: DiscoveryJob['status']; event: string }
>;

export type PreviewCommand = keyof typeof previewCommands;

export type PreviewAction =
  | { type: 'start'; role: Role; run: DiscoveryRun }
  | { type: PreviewCommand; role: Role; campaignId: string };

export function isActivePreview(job: PreviewJob | undefined): boolean {
  return Boolean(job && ['queued', 'running', 'paused'].includes(job.status));
}

export function canApplyPreviewCommand(job: PreviewJob | undefined, command: PreviewCommand): boolean {
  if (!job) return false;
  const { from }: { from: readonly DiscoveryJob['status'][] } = previewCommands[command];
  return from.includes(job.status);
}

export function previewReducer(jobs: PreviewJobs, action: PreviewAction): PreviewJobs {
  if (!canWrite(action.role)) return jobs;
  const campaignId = action.type === 'start' ? action.run.campaignId : action.campaignId;
  const job = jobs[campaignId];

  if (action.type === 'start') {
    const run = discoveryRunSchema.safeParse(action.run);
    if (isActivePreview(job) || !run.success || !evaluateDiscoveryEligibility(run.data).eligible) {
      return jobs;
    }
    return {
      ...jobs,
      [campaignId]: {
        run: run.data,
        status: 'queued',
        activity: ['Preview job queued', ...(job?.activity ?? [])],
      },
    };
  }

  if (!job || !canApplyPreviewCommand(job, action.type)) return jobs;
  const { to, event } = previewCommands[action.type];
  return {
    ...jobs,
    [campaignId]: { ...job, status: to, activity: [event, ...job.activity] },
  };
}
