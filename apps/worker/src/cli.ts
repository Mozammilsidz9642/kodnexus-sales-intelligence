import { parseArgs } from 'node:util';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { workspaceAccessSchema } from '@kodnexus/shared';
import { runScheduledBatch } from './batch-scheduler.js';
import { createDiscoveryRpc, runLiveDiscovery } from './live-discovery.js';

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      'dry-run': { type: 'boolean' },
      live: { type: 'boolean' },
      workspace: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });

  if (values.help) {
    console.log('Usage: npm run run:batch -- [--dry-run | --live --workspace <uuid>]');
    return;
  }

  if (values.live) {
    const workspace = workspaceAccessSchema.shape.workspace.shape.id.safeParse(values.workspace);
    if (values['dry-run'] || !workspace.success) throw new Error('Live discovery requires an explicit workspace UUID');
    const envFile = fileURLToPath(new URL('../../../.env', import.meta.url));
    if (existsSync(envFile)) process.loadEnvFile(envFile);
    const url = process.env.SUPABASE_URL?.trim();
    const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() || process.env.SUPABASE_SECRET_KEY?.trim();
    const apiKey = process.env.COMPANIES_HOUSE_API_KEY?.trim();
    if (!url || !serviceKey || !apiKey) throw new Error('Live discovery credentials are incomplete');
    const result = await runLiveDiscovery(workspace.data, apiKey, { rpc: createDiscoveryRpc(url, serviceKey) });
    console.log(JSON.stringify({ mode: 'live', workspaceId: workspace.data, ...result }, null, 2));
    if (result.state === 'failed') process.exitCode = 1;
    return;
  }

  if (values.workspace) throw new Error('--workspace requires --live');
  const summary = await runScheduledBatch([], { processCampaign: () => {} });
  console.log(JSON.stringify({ mode: 'dry-run', ...summary }, null, 2));
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'Batch dry-run failed.');
  process.exitCode = 1;
});
