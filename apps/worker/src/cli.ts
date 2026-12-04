import { parseArgs } from 'node:util';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { workspaceAccessSchema } from '@kodnexus/shared';
import { runScheduledBatch } from './batch-scheduler.js';
import { createDiscoveryRpc, runLiveDiscovery, type Rpc } from './live-discovery.js';
import { runLiveResearch, type ResearchDiscoveryLog } from './live-research.js';
import { runLiveOutreach } from './live-outreach.js';
import { createEmailSender } from './email-sender.js';
import { runLiveDelivery } from './live-delivery.js';
import type { ProviderConfig } from './ai-research-provider.js';
import { executeWorkerRun, runScheduler, WorkerConfigurationError } from './live-scheduler.js';

function reportDiscovery(details: ResearchDiscoveryLog) {
  console.log(JSON.stringify({ task: 'research', event: 'website_discovery', ...details }));
}

function configuredAi(provider?: string): ProviderConfig[] {
  const available: ProviderConfig[] = [
    { provider: 'gemini', key: process.env.GEMINI_API_KEY?.trim() ?? '', model: process.env.GEMINI_RESEARCH_MODEL?.trim() || 'gemini-3.5-flash-lite' },
    { provider: 'groq', key: process.env.GROQ_API_KEY?.trim() ?? '', model: process.env.GROQ_RESEARCH_MODEL?.trim() || 'llama-3.3-70b-versatile' },
  ];
  const configured = available.filter((candidate) => candidate.key && (!provider || provider === 'auto' || candidate.provider === provider));
  if (!configured.length) throw new WorkerConfigurationError('Configure at least one selected AI provider');
  return configured;
}

async function main(): Promise<void> {
  const task = process.argv[2] === 'research' || process.argv[2] === 'draft' || process.argv[2] === 'send' ||
    process.argv[2] === 'scheduler' ? process.argv[2] : null;
  const { values } = parseArgs({
    args: process.argv.slice(task ? 3 : 2),
    options: {
      'dry-run': { type: 'boolean' },
      live: { type: 'boolean' },
      workspace: { type: 'string' },
      once: { type: 'boolean' },
      limit: { type: 'string' },
      provider: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });

  if (values.help) {
    console.log(task === 'scheduler'
      ? 'Usage: npm run run:scheduler -- [--dry-run | --live --workspace <uuid> [--once]]'
      : task
      ? `Usage: npm run run:${task} -- [--dry-run | --live --workspace <uuid> --limit 1..10 --provider ${task === 'send' ? 'resend|smtp' : 'auto|gemini|groq'}]`
      : 'Usage: npm run run:batch -- [--dry-run | --live --workspace <uuid>]');
    return;
  }
  if ((values.once && task !== 'scheduler') || ((values.limit || values.provider) && (!task || task === 'scheduler'))) {
    throw new Error('Unsupported options for this worker command. Use --help');
  }

  const limit = task && typeof values.limit === 'string' ? Number(values.limit) : task === 'draft' || task === 'send' ? 3 : 5;
  const provider = task && typeof values.provider === 'string' ? values.provider : undefined;
  const providers = task === 'send' ? ['resend', 'smtp'] : ['auto', 'gemini', 'groq'];
  if (!Number.isInteger(limit) || limit < 1 || limit > 10 || (provider !== undefined && !providers.includes(provider))) {
    throw new Error(`Use --limit 1..10 and a supported --provider (${providers.join(', ')})`);
  }
  if (values.live) {
    const workspace = workspaceAccessSchema.shape.workspace.shape.id.safeParse(values.workspace);
    if (values['dry-run'] || !workspace.success) throw new Error('Live execution requires an explicit workspace UUID');
    const envFile = fileURLToPath(new URL('../../../.env', import.meta.url));
    if (existsSync(envFile)) process.loadEnvFile(envFile);
    const url = process.env.SUPABASE_URL?.trim();
    const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() || process.env.SUPABASE_SECRET_KEY?.trim();
    if (!url || !serviceKey) throw new Error('Live workers require Supabase server credentials');
    const rpc = createDiscoveryRpc(url, serviceKey);
    const discovery = async (client: Rpc, automatic: boolean) => {
      const key = process.env.COMPANIES_HOUSE_API_KEY?.trim();
      if (!key) throw new WorkerConfigurationError('Configure COMPANIES_HOUSE_API_KEY');
      const options = { rpc: client, tavilyKey: process.env.TAVILY_API_KEY?.trim() };
      const result = await runLiveDiscovery(workspace.data, key, options);
      if (!automatic || result.state !== 'idle') return result;
      const seed = await client('seed_scheduled_discovery', { scope_id: workspace.data });
      return seed.state === 'queued' ? runLiveDiscovery(workspace.data, key, options) : seed;
    };
    if (task === 'scheduler') {
      const stop = new AbortController();
      const shutdown = () => stop.abort();
      process.once('SIGINT', shutdown).once('SIGTERM', shutdown);
      let recording = false;
      const beat = async () => {
        if (recording || stop.signal.aborted) return;
        recording = true;
        try {
          await rpc('record_scheduler_heartbeat', { scope_id: workspace.data });
        } catch {
          console.error(JSON.stringify({ task: 'scheduler', state: 'heartbeat_unavailable' }));
        } finally {
          recording = false;
        }
      };
      const heartbeat = values.once ? undefined : setInterval(() => void beat(), 30_000);
      if (heartbeat) void beat();
      try {
        await runScheduler(workspace.data, rpc, {
          discovery: (client) => discovery(client, true),
          research: (client) => runLiveResearch(workspace.data, 3, configuredAi(), {
            rpc: client, registryKey: process.env.COMPANIES_HOUSE_API_KEY?.trim(),
            websiteDiscovery: { apiKey: process.env.TAVILY_API_KEY?.trim() },
            reportDiscovery,
          }),
          draft: (client) => runLiveOutreach(workspace.data, 3, configuredAi(), { rpc: client }),
        }, { once: values.once === true, signal: stop.signal, report: (result) => {
          console.log(JSON.stringify(result));
          if (values.once && ['failed', 'database_unavailable', 'unavailable', 'interrupted'].includes(String(result.state))) process.exitCode = 1;
        } });
      } finally {
        clearInterval(heartbeat);
        process.off('SIGINT', shutdown).off('SIGTERM', shutdown);
      }
      return;
    }
    if (task === 'send') {
      const sender = createEmailSender(process.env, provider);
      const result = await executeWorkerRun(workspace.data, 'delivery', 'manual', rpc,
        (client) => runLiveDelivery(workspace.data, limit, sender, client));
      console.log(JSON.stringify({ mode: 'live', workspaceId: workspace.data, ...result.details, state: result.state }, null, 2));
      if (['failed', 'unavailable', 'interrupted'].includes(result.state)) process.exitCode = 1;
      return;
    }
    if (task) {
      const run = task === 'research' ? runLiveResearch : runLiveOutreach;
      const result = await executeWorkerRun(workspace.data, task, 'manual', rpc,
        (client) => run(workspace.data, limit, configuredAi(provider), {
          rpc: client, registryKey: process.env.COMPANIES_HOUSE_API_KEY?.trim(),
          websiteDiscovery: { apiKey: process.env.TAVILY_API_KEY?.trim() },
          reportDiscovery,
        }));
      console.log(JSON.stringify({ mode: 'live', workspaceId: workspace.data, ...result.details, state: result.state }, null, 2));
      if (['failed', 'unavailable', 'interrupted'].includes(result.state)) process.exitCode = 1;
      return;
    }
    const result = await executeWorkerRun(workspace.data, 'discovery', 'manual', rpc, (client) => discovery(client, false));
    console.log(JSON.stringify({ mode: 'live', workspaceId: workspace.data, ...result.details, state: result.details?.state ?? result.state }, null, 2));
    if (['failed', 'unavailable', 'interrupted'].includes(result.state)) process.exitCode = 1;
    return;
  }

  if (values.workspace) throw new Error('--workspace requires --live');
  if (task === 'scheduler') {
    console.log(JSON.stringify({ mode: 'dry-run', scheduler: true, liveDispatch: false, claimed: 0 }));
    return;
  }
  if (task) {
    console.log(JSON.stringify({ mode: 'dry-run', [task]: true, limit, provider: provider ?? 'auto', claimed: 0,
      ...(task === 'send' ? { sent: 0 } : { completed: 0 }) }, null, 2));
    return;
  }
  const summary = await runScheduledBatch([], { processCampaign: () => {} });
  console.log(JSON.stringify({ mode: 'dry-run', ...summary }, null, 2));
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'Batch dry-run failed.');
  process.exitCode = 1;
});
