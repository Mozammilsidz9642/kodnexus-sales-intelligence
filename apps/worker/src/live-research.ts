import { z } from 'zod';
import { buildResearchPrompt, completeResearch, ResearchProviderError, type ProviderConfig } from './ai-research-provider.js';
import { StaleLease, type Rpc } from './live-discovery.js';
import { collectResearchEvidence } from './web-researcher.js';

const claimSchema = z.object({
  jobId: z.uuid(), leaseToken: z.uuid(), companyName: z.string(), registry: z.array(z.record(z.string(), z.unknown())).max(3),
  websiteUrl: z.string().nullish(), normalizedDomain: z.string().nullish(), city: z.string().nullish(), region: z.string().nullish(),
  offering: z.record(z.string(), z.unknown()), icp: z.record(z.string(), z.unknown()),
});
type Retry = { reason: string; at: string | null };
const after = (seconds: number) => new Date(Date.now() + seconds * 1000).toISOString();

export async function runLiveResearch(workspaceId: string, limit: number, providers: readonly ProviderConfig[], dependencies: {
  rpc: Rpc; collect?: typeof collectResearchEvidence; complete?: typeof completeResearch;
}) {
  const { rpc, collect = collectResearchEvidence, complete = completeResearch } = dependencies;
  if (!Number.isInteger(limit) || limit < 1 || limit > 10 || !providers.length) throw new Error('Invalid research batch configuration');
  const summary = { claimed: 0, completed: 0, failed: 0, deferred: 0, workspacePaused: false };

  for (let item = 0; item < limit; item++) {
    const response = await rpc('claim_research_work', { scope_id: workspaceId });
    if (response.state === 'idle' || response.state === 'paused') {
      summary.workspacePaused = response.state === 'paused';
      break;
    }
    if (response.state === 'queued' || response.state === 'failed') {
      summary[response.state === 'queued' ? 'deferred' : 'failed']++;
      continue;
    }
    if (response.state !== 'running') throw new Error('Unexpected research claim result');
    const subject = claimSchema.parse(response);
    const lease = { scope_id: workspaceId, target_job_id: subject.jobId, token: subject.leaseToken };
    summary.claimed++;

    async function release({ reason, at }: Retry) {
      const saved = await rpc('retry_research_work', { ...lease, reason, retry_at: at });
      if (saved.state !== 'queued' && saved.state !== 'failed') throw new Error('Unexpected research retry result');
      summary[saved.state === 'queued' ? 'deferred' : 'failed']++;
      if (reason === 'kill_switch') summary.workspacePaused = true;
    }

    try {
      const evidence = await collect(subject);
      if (!evidence.sources.length) {
        await release({ reason: 'no_evidence', at: null });
        continue;
      }
      const prompt = buildResearchPrompt({ offering: subject.offering, icp: subject.icp }, evidence);
      const failures: Retry[] = [];
      let saved = false;

      for (const config of providers) {
        const reservation = await rpc('reserve_research_quota', { ...lease, provider_key: config.provider, token_budget: prompt.tokenBudget });
        if (reservation.state !== 'reserved') {
          if (reservation.reason === 'kill_switch' || reservation.reason === 'lead_unavailable') {
            failures.length = 0;
            failures.push({ reason: reservation.reason, at: reservation.reason === 'kill_switch' ? after(300) : null });
            break;
          }
          if (reservation.reason === 'quota_unconfigured') {
            failures.push({ reason: 'quota_unconfigured', at: after(300) });
            continue;
          }
          if (reservation.reason !== 'quota' || typeof reservation.retryAt !== 'string') throw new Error('Unexpected quota reservation');
          failures.push({ reason: 'quota', at: reservation.retryAt });
          continue;
        }

        let output: Awaited<ReturnType<typeof completeResearch>>;
        try {
          output = await complete(config, prompt, evidence);
        } catch (error) {
          if (!(error instanceof ResearchProviderError)) throw error;
          if (error.reason === 'rate_limited') {
            await rpc('retry_research_work', { ...lease, reason: error.reason, retry_at: error.retryAt,
              rate_limited_provider: config.provider, release_job: false });
          }
          failures.push({ reason: error.reason, at: error.retryAt });
          continue;
        }
        const result = await rpc('persist_research_result', { ...lease, provider_key: config.provider, model_name: output.model,
          result: output.result, evidence: { ...evidence, citedIds: output.result.evidenceIds } });
        if (result.state === 'completed') summary.completed++;
        else if (result.reason === 'kill_switch' || result.reason === 'lead_unavailable') {
          await release({ reason: result.reason, at: result.reason === 'kill_switch' ? after(300) : null });
        } else throw new Error('Unexpected research save result');
        saved = true;
        break;
      }

      if (!saved) {
        const next = failures.filter((failure) => failure.at !== null)
          .sort((left, right) => Date.parse(left.at!) - Date.parse(right.at!))[0] ?? failures[0];
        if (!next) throw new Error('Research providers returned no result');
        await release(next);
      }
      if (summary.workspacePaused) break;
    } catch (error) {
      if (!(error instanceof StaleLease)) throw error;
      summary.deferred++;
    }
  }
  return summary;
}
