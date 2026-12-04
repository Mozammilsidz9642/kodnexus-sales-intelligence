import { z } from 'zod';
import { createHash } from 'node:crypto';
import { buildResearchPrompt, completeResearch, ResearchProviderError, type ProviderConfig } from './ai-research-provider.js';
import { StaleLease, type Rpc } from './live-discovery.js';
import { collectResearchEvidence } from './web-researcher.js';
import { companiesHouseIndustryCodes, DiscoveryError, fetchCompaniesHouseOfficers, retryAfterSeconds } from './companies-house.js';
import { discoverOfficialWebsite, type WebsiteDiagnostic } from './website-discovery.js';
import { checkWebsiteMailDomain } from './contact-mx.js';

const claimSchema = z.object({
  jobId: z.uuid(), leaseToken: z.uuid(), companyName: z.string(), registry: z.array(z.record(z.string(), z.unknown())).max(3),
  websiteUrl: z.string().nullish(), normalizedDomain: z.string().nullish(), city: z.string().nullish(), region: z.string().nullish(),
  offering: z.record(z.string(), z.unknown()), icp: z.record(z.string(), z.unknown()),
});
type Retry = { reason: string; at: string | null };
export type ResearchDiscoveryLog = WebsiteDiagnostic & {
  jobId: string; extractedContacts: number; persistedContacts: number | null;
};
const after = (seconds: number) => new Date(Date.now() + seconds * 1000).toISOString();

export async function runLiveResearch(workspaceId: string, limit: number, providers: readonly ProviderConfig[], dependencies: {
  rpc: Rpc; collect?: typeof collectResearchEvidence; complete?: typeof completeResearch;
  registryKey?: string; officers?: typeof fetchCompaniesHouseOfficers;
  websiteDiscovery?: { apiKey?: string; fetcher?: typeof fetch };
  reportDiscovery?: (details: ResearchDiscoveryLog) => void;
  checkMail?: typeof checkWebsiteMailDomain;
}) {
  const { rpc, collect = collectResearchEvidence, complete = completeResearch, registryKey,
    officers: fetchOfficers = fetchCompaniesHouseOfficers, checkMail = checkWebsiteMailDomain } = dependencies;
  if (!Number.isInteger(limit) || limit < 1 || limit > 10 || !providers.length) throw new Error('Invalid research batch configuration');
  const summary = { claimed: 0, completed: 0, failed: 0, deferred: 0, reviewRequired: 0, workspacePaused: false };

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
    let diagnostic: WebsiteDiagnostic = { cacheState: 'not_applicable', candidateCount: 0, lookupOutcome: null };
    let extractedContacts = 0;
    let persistedContacts: number | null = null;

    async function release({ reason, at }: Retry) {
      const saved = await rpc('retry_research_work', { ...lease, reason, retry_at: at });
      if (saved.state !== 'queued' && saved.state !== 'failed') throw new Error('Unexpected research retry result');
      summary[saved.state === 'queued' ? 'deferred' : 'failed']++;
      if (reason === 'kill_switch') summary.workspacePaused = true;
    }

    try {
      const registry = subject.registry.find((record): record is typeof record & { external_id: string } =>
        typeof record.external_id === 'string' && /^[A-Z0-9]{1,16}$/.test(record.external_id));
      let officerEvidence: { external_id: string; source_url: string; metadata_json: {
        officers: Awaited<ReturnType<typeof fetchCompaniesHouseOfficers>>;
      } } | undefined;
      if (registryKey && registry) {
        const credential_hash = createHash('sha256').update(registryKey).digest('hex');
        const reservation = await rpc('reserve_research_registry_request', { ...lease, credential_hash });
        if (reservation.state === 'reserved') {
          try {
            const officers = await fetchOfficers(registryKey, registry.external_id);
            const metadata = registry.metadata_json as Record<string, unknown> | undefined;
            registry.metadata_json = { ...metadata, officers };
            officerEvidence = {
              external_id: registry.external_id,
              source_url: `https://find-and-update.company-information.service.gov.uk/company/${registry.external_id}/officers`,
              metadata_json: { officers },
            };
          } catch (error) {
            if (error instanceof StaleLease) throw error;
            if (error instanceof DiscoveryError && error.reason === 'provider_rate_limited') {
              await rpc('reserve_research_registry_request', {
                ...lease, credential_hash, backoff_seconds: error.retrySeconds ?? retryAfterSeconds(null),
              });
            }
            // Registry officers are supplemental research evidence.
          }
        }
      }
      const hasWebsite = subject.websiteUrl || subject.normalizedDomain;
      const discovered = !hasWebsite && dependencies.websiteDiscovery ? await discoverOfficialWebsite(subject, lease, {
        ...dependencies.websiteDiscovery, rpc, collect, onDiagnostic: (result) => { diagnostic = result; },
      }) : undefined;
      const evidence = discovered ?? await collect(subject);
      extractedContacts = evidence.contacts?.length ?? 0;
      if (diagnostic.cacheState === 'not_applicable' && evidence.websiteCheck) {
        diagnostic = { ...diagnostic, candidateCount: 1, ...(evidence.fetchIssues && { fetchIssues: evidence.fetchIssues }),
          lookupOutcome: evidence.websiteCheck === 'registration_conflict' ? 'identity_mismatch' : evidence.websiteCheck };
      }
      const domainMail = await checkMail(evidence.verifiedWebsite);
      const prompt = buildResearchPrompt({ offering: subject.offering, icp: subject.icp }, evidence, domainMail);
      if (!prompt.sources.length) {
        const parked = await rpc('finish_research_without_evidence', lease);
        if (parked.state === 'completed') {
          summary.completed++;
          summary.reviewRequired++;
        } else if (parked.reason === 'kill_switch' || parked.reason === 'lead_unavailable') {
          await release({ reason: parked.reason, at: parked.reason === 'kill_switch' ? after(300) : null });
        } else throw new Error('Unexpected research review result');
        if (summary.workspacePaused) break;
        continue;
      }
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
          output = await complete(config, prompt);
        } catch (error) {
          if (!(error instanceof ResearchProviderError)) throw error;
          if (error.reason === 'rate_limited') {
            await rpc('retry_research_work', { ...lease, reason: error.reason, retry_at: error.retryAt,
              rate_limited_provider: config.provider, release_job: false });
          }
          failures.push({ reason: error.reason, at: error.retryAt });
          continue;
        }
        const filters = subject.icp.filters as { industries?: unknown } | undefined;
        const codes = Array.isArray(filters?.industries) ? filters.industries.flatMap((term: unknown) =>
          typeof term === 'string' ? companiesHouseIndustryCodes(term) ?? [] : []) : [];
        const sic = subject.registry.flatMap((record) => {
          const metadata = record.metadata_json as { sicCodes?: unknown } | undefined;
          return Array.isArray(metadata?.sicCodes) ? metadata.sicCodes : [];
        });
        const industryMatch = codes.length && sic.length ? sic.some((code) => codes.includes(code)) : undefined;
        const result = await rpc('persist_research_result', { ...lease, provider_key: config.provider, model_name: output.model,
          result: output.result, evidence: { coverage: prompt.coverage, sources: prompt.sources, domainMail,
            grounding: output.result.grounding, citedIds: output.result.evidenceIds,
            ...(officerEvidence ? { registry: [officerEvidence] } : {}), workflow: {
              website: evidence.verifiedWebsite, contacts: evidence.contacts ?? [], industryMatch,
            } } });
        if (result.state === 'completed') {
          if (typeof result.persistedContacts === 'number' && Number.isSafeInteger(result.persistedContacts) && result.persistedContacts >= 0) {
            persistedContacts = result.persistedContacts;
          }
          summary.completed++;
          if (result.routing === 'contact_pending' || result.routing === 'needs_review') summary.reviewRequired++;
        }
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
    } finally {
      dependencies.reportDiscovery?.({ jobId: subject.jobId, ...diagnostic, extractedContacts, persistedContacts });
    }
  }
  return summary;
}
