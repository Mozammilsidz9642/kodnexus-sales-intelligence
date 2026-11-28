import { parseArgs } from 'node:util';
import { runScheduledBatch } from './batch-scheduler.js';

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      'dry-run': { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });

  if (values.help) {
    console.log('Usage: npm run run:batch -- [--dry-run]\nPrints a dry-run batch summary.');
    return;
  }

  const summary = await runScheduledBatch([], { processCampaign: () => {} });
  console.log(JSON.stringify({ mode: 'dry-run', ...summary }, null, 2));
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'Batch dry-run failed.');
  process.exitCode = 1;
});
