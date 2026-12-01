import { parseArgs } from 'node:util';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { workspaceAccessSchema } from '@kodnexus/shared';
import { runScheduledBatch } from './batch-scheduler.js';
import { createDiscoveryRpc, runLiveDiscovery } from './live-discovery.js';
import { runLiveResearch } from './live-research.js';
import { runLiveOutreach } from './live-outreach.js';
import { createEmailSender } from './email-sender.js';
import { runLiveDelivery } from './live-delivery.js';
import type { ProviderConfig } from './ai-research-provider.js';

async function main(): Promise<void> {
  const task = process.argv[2] === 'research' || process.argv[2] === 'draft' || process.argv[2] === 'send' ? process.argv[2] : null;
  const { values } = parseArgs({
    args: process.argv.slice(task ? 3 : 2),
    options: {
      'dry-run': { type: 'boolean' },
      live: { type: 'boolean' },
      workspace: { type: 'string' },
      ...(task ? { limit: { type: 'string' }, provider: { type: 'string' } } as const : {}),
      help: { type: 'boolean', short: 'h' },
    },
  });

  if (values.help) {
    console.log(task
      ? `Usage: npm run run:${task} -- [--dry-run | --live --workspace <uuid> --limit 1..10 --provider ${task === 'send' ? 'resend|smtp' : 'auto|gemini|groq'}]`
      : 'Usage: npm run run:batch -- [--dry-run | --live --workspace <uuid>]');
    return;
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
    if (task === 'send') {
      if (!url || !serviceKey) throw new Error('Live delivery requires Supabase server credentials');
      const summary = await runLiveDelivery(workspace.data, limit, createEmailSender(process.env, provider), createDiscoveryRpc(url, serviceKey));
      console.log(JSON.stringify({ mode: 'live', workspaceId: workspace.data, ...summary }, null, 2));
      if (summary.failed || summary.needsReview) process.exitCode = 1;
      return;
    }
    if (task) {
      const available: ProviderConfig[] = [
        { provider: 'gemini', key: process.env.GEMINI_API_KEY?.trim() ?? '', model: process.env.GEMINI_RESEARCH_MODEL?.trim() || 'gemini-3.5-flash-lite' },
        { provider: 'groq', key: process.env.GROQ_API_KEY?.trim() ?? '', model: process.env.GROQ_RESEARCH_MODEL?.trim() || 'llama-3.3-70b-versatile' },
      ];
      const providers = available.filter((candidate) => candidate.key && (!provider || provider === 'auto' || candidate.provider === provider));
      if (!url || !serviceKey || !providers.length) throw new Error(`Live ${task} credentials are incomplete`);
      const run = task === 'research' ? runLiveResearch : runLiveOutreach;
      const result = await run(workspace.data, limit, providers, { rpc: createDiscoveryRpc(url, serviceKey) });
      console.log(JSON.stringify({ mode: 'live', workspaceId: workspace.data, ...result }, null, 2));
      if (result.failed) process.exitCode = 1;
      return;
    }
    const apiKey = process.env.COMPANIES_HOUSE_API_KEY?.trim();
    if (!url || !serviceKey || !apiKey) throw new Error('Live discovery credentials are incomplete');
    const result = await runLiveDiscovery(workspace.data, apiKey, { rpc: createDiscoveryRpc(url, serviceKey) });
    console.log(JSON.stringify({ mode: 'live', workspaceId: workspace.data, ...result }, null, 2));
    if (result.state === 'failed') process.exitCode = 1;
    return;
  }

  if (values.workspace) throw new Error('--workspace requires --live');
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
