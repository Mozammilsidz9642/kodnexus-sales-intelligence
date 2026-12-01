import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

const nativeModule = process.argv[2];

async function availablePort() {
  const server = createServer();
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  return port;
}

test('a competing PostgreSQL session skips the locked claim and cannot reclaim it after commit', { skip: !nativeModule }, async (t) => {
  const { default: EmbeddedPostgres } = await import(pathToFileURL(nativeModule).href);
  const directory = await mkdtemp(join(tmpdir(), 'kodnexus-discovery-db-'));
  const cluster = new EmbeddedPostgres({ databaseDir: join(directory, 'cluster'), port: await availablePort(),
    user: 'postgres', password: 'local-test', persistent: false, onLog: () => {} });
  await cluster.initialise();
  await cluster.start();
  const owner = cluster.getPgClient();
  const competitor = cluster.getPgClient();
  t.after(async () => {
    await Promise.allSettled([owner.end(), competitor.end()]);
    await cluster.stop();
  });
  await Promise.all([owner.connect(), competitor.connect()]);

  const migrations = new URL('../migrations/', import.meta.url);
  for (const sql of [new URL('bootstrap.sql', import.meta.url),
    ...(await readdir(migrations)).filter((name) => /^00(?:0[1-9]|10)_.+\.sql$/.test(name)).sort().map((name) => new URL(name, migrations)),
    new URL('fixtures.sql', import.meta.url)]) {
    await owner.query(await readFile(sql, 'utf8'));
  }
  const { rows: [fixture] } = await owner.query('select * from fixture_ids order by label limit 1');
  const { workspace_id: workspaceId, campaign_id: campaignId, offering_id: offeringId, icp_id: icpId } = fixture;
  const snapshot = { countries: ['United Kingdom'], excludeIndiaDefault: true, excludeIndia: true, icpId, offeringId,
    usableSources: [{ providerKey: 'companies_house', countries: ['United Kingdom'] }] };
  await owner.query("update public.campaigns set status = 'Active' where id = $1", [campaignId]);
  await owner.query("update public.icp_profiles set filters_json = '{\"countries\":[\"United Kingdom\"]}' where id = $1", [icpId]);
  await owner.query("insert into public.data_sources (workspace_id, provider_key, name, geo_scope, is_enabled) values ($1, 'companies_house', 'Registry fixture', array['United Kingdom'], true)", [workspaceId]);
  await owner.query('update public.discovery_jobs set config_snapshot_json = $2 where workspace_id = $1', [workspaceId, snapshot]);

  await owner.query('begin; set local role service_role');
  await competitor.query("set role service_role; set statement_timeout = '2s'");
  const claim = async (client) => (await client.query('select public.claim_discovery_work($1) as claim', [workspaceId])).rows[0].claim;
  assert.equal((await claim(owner)).state, 'running');
  assert.deepEqual(await claim(competitor), { state: 'idle' });
  await owner.query('commit');
  assert.deepEqual(await claim(competitor), { state: 'idle' });

  await t.test('scheduler ownership fences a second session and recovers after restart', async () => {
    for (const file of ['0011_ai_research_worker.sql', '0012_outreach_drafting_guardrails.sql',
      '0013_email_delivery_and_suppression.sql', '0014_worker_scheduler.sql']) {
      await owner.query(await readFile(new URL(file, migrations), 'utf8'));
    }
    const claimRun = async (client, mode) => (await client.query(
      "select public.claim_worker_run($1, 'research', $2) as result", [workspaceId, mode])).rows[0].result;
    await owner.query('begin; set local role service_role');
    const first = await claimRun(owner, 'scheduled');
    assert.equal(first.state, 'claimed');
    assert.equal((await claimRun(competitor, 'manual')).state, 'busy');
    await owner.query('commit');
    assert.equal((await claimRun(competitor, 'manual')).state, 'busy');
    await owner.query("update public.worker_schedules set lease_until = now() - interval '1 second' where workspace_id = $1 and worker_kind = 'research'", [workspaceId]);
    assert.equal((await claimRun(competitor, 'scheduled')).state, 'waiting');
    await owner.query("update public.worker_schedules set next_run_at = now() - interval '1 second' where workspace_id = $1 and worker_kind = 'research'", [workspaceId]);
    const resumed = await claimRun(competitor, 'scheduled');
    assert.equal(resumed.state, 'claimed');
    assert.notEqual(resumed.token, first.token);
    await assert.rejects(competitor.query("select public.renew_worker_run($1, 'research', $2)", [workspaceId, first.token]), { code: '40001' });
  });
});
