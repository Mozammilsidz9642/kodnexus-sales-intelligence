import { z } from 'zod';
import { ResearchProviderError, type ProviderConfig } from './ai-research-provider.js';
import { StaleLease, type Rpc } from './live-discovery.js';
import { buildOutreachPrompt, draftOutreach, outreachContextSchema } from './outreach-drafter.js';

const claimSchema = outreachContextSchema.extend({ jobId: z.uuid(), leaseToken: z.uuid() });
const after = (seconds: number) => new Date(Date.now() + seconds * 1000).toISOString();
type Failure = { reason: string; at: string | null };

export async function runLiveOutreach(workspaceId: string, limit: number, providers: readonly ProviderConfig[], {
  rpc, complete = draftOutreach,
}: { rpc: Rpc; complete?: typeof draftOutreach }) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 10 || !providers.length) throw new Error('Invalid outreach batch configuration');
  const summary = { claimed: 0, completed: 0, failed: 0, deferred: 0, workspacePaused: false };
  for (let index = 0; index < limit; index++) {
    const claim = await rpc('claim_outreach_draft', { scope_id: workspaceId });
    if (claim.state === 'idle' || claim.state === 'paused') {
      summary.workspacePaused = claim.state === 'paused';
      break;
    }
    if (claim.state === 'queued' || claim.state === 'failed') {
      summary[claim.state === 'queued' ? 'deferred' : 'failed']++;
      continue;
    }
    if (claim.state !== 'running') throw new Error('Unexpected outreach claim result');
    const context = claimSchema.parse(claim);
    const lease = { scope_id: workspaceId, target_job_id: context.jobId, token: context.leaseToken };
    summary.claimed++;
    const release = async ({ reason, at }: Failure) => {
      const result = await rpc('retry_outreach_draft', { ...lease, reason, retry_at: at });
      if (result.state !== 'queued' && result.state !== 'failed') throw new Error('Unexpected outreach retry result');
      summary[result.state === 'queued' ? 'deferred' : 'failed']++;
      if (reason === 'kill_switch') summary.workspacePaused = true;
    };

    try {
      let prompt: ReturnType<typeof buildOutreachPrompt>;
      try { prompt = buildOutreachPrompt(context); }
      catch (error) {
        if (!(error instanceof ResearchProviderError)) throw error;
        await release({ reason: error.reason, at: error.retryAt });
        continue;
      }
      const failures: Failure[] = [];
      let finished = false;
      for (const provider of providers) {
        const reservation = await rpc('reserve_outreach_quota', { ...lease, provider_key: provider.provider, token_budget: prompt.tokenBudget });
        const reason = reservation.reason;
        if (reservation.state !== 'reserved') {
          if (reason === 'quota_unconfigured' || (reason === 'quota' && typeof reservation.retryAt === 'string')) {
            failures.push({ reason, at: reason === 'quota' ? String(reservation.retryAt) : after(300) });
            continue;
          }
          if (reservation.state !== 'blocked' || typeof reason !== 'string') throw new Error('Unexpected outreach quota result');
          await release({ reason, at: reason === 'kill_switch' ? after(300) : null });
          finished = true;
          break;
        }
        let result: Awaited<ReturnType<typeof draftOutreach>>;
        try { result = await complete(provider, context, prompt); }
        catch (error) {
          if (!(error instanceof ResearchProviderError)) throw error;
          if (error.reason === 'rate_limited') {
            await rpc('retry_outreach_draft', { ...lease, reason: error.reason, retry_at: error.retryAt,
              rate_limited_provider: provider.provider, release_job: false });
          }
          failures.push({ reason: error.reason, at: error.retryAt });
          continue;
        }
        const saved = await rpc('persist_outreach_draft', { ...lease, provider_key: provider.provider, model_name: result.model, output: result.output });
        if (saved.state === 'completed') summary.completed++;
        else if (saved.state === 'blocked' && typeof saved.reason === 'string') {
          await release({ reason: saved.reason, at: saved.reason === 'kill_switch' ? after(300) : null });
        } else throw new Error('Unexpected outreach persist result');
        finished = true;
        break;
      }
      if (!finished) {
        const next = failures.filter((failure) => failure.at !== null)
          .sort((a, b) => Date.parse(a.at!) - Date.parse(b.at!))[0] ?? failures[0];
        if (!next) throw new Error('Outreach providers returned no result');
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
