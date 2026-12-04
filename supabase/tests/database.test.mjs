import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';

const migrations = [
  '0001_phase1_core_foundation.sql',
  '0002_phase2_company_intelligence.sql',
  '0003_phase3_discovery_and_jobs.sql',
  '0004_phase4_research_and_quotas.sql',
  '0005_phase5_crm_and_approvals.sql',
  '0006_phase6_outreach_and_sales.sql',
  '0007_workspace_onboarding.sql',
  '0008_live_workspace_audit.sql',
  '0009_live_pipeline_persistence.sql',
  '0010_discovery_worker_leases.sql',
  '0011_ai_research_worker.sql',
];

const workspaceTables = [
  'workspaces', 'workspace_members', 'audit_logs',
  'company_profiles', 'company_offerings', 'icp_profiles', 'campaigns',
  'data_sources', 'discovery_jobs', 'leads', 'lead_contacts',
  'company_research_findings', 'ai_provider_quotas',
  'lead_notes', 'lead_tags', 'lead_activity_events', 'approval_records',
  'suppression_entries', 'email_drafts_and_queue', 'email_replies',
  'follow_up_tasks', 'meetings', 'deals',
];

async function applySql(db, fileName) {
  const sql = await readFile(new URL(fileName, import.meta.url), 'utf8');
  try {
    await db.exec(sql);
  } catch (cause) {
    throw new Error(`Failed to apply ${fileName}: ${cause.message}`, { cause });
  }
}

function asAuthenticated(db, userId, verify) {
  return db.transaction(async (tx) => {
    await tx.exec('set local role authenticated');
    await tx.query("select set_config('request.jwt.claim.sub', $1, true)", [userId]);
    return verify(tx);
  });
}

test('Supabase database migrations 0001–0022', async (t) => {
  const db = new PGlite('memory://');
  t.after(() => db.close());

  await applySql(db, 'bootstrap.sql');
  for (const migration of migrations) {
    await applySql(db, `../migrations/${migration}`);
  }
  await applySql(db, 'fixtures.sql');
  // Seed legacy queue rows before applying the stricter outreach write guards.
  await applySql(db, '../migrations/0012_outreach_drafting_guardrails.sql');
  await applySql(db, '../migrations/0013_email_delivery_and_suppression.sql');
  await applySql(db, '../migrations/0014_worker_scheduler.sql');
  await applySql(db, '../migrations/0015_team_invitation_otp.sql');
  await applySql(db, '../migrations/0016_workflow_automation_upgrade.sql');
  await applySql(db, '../migrations/0017_website_discovery_cache.sql');
  await applySql(db, '../migrations/0018_contact_provenance_enrichment.sql');
  await applySql(db, '../migrations/0019_contact_mx_validation.sql');
  await applySql(db, '../migrations/0020_pipeline_orchestration_polish.sql');
  await applySql(db, '../migrations/0021_website_discovery_diagnostics.sql');
  await applySql(db, '../migrations/0022_web_first_discovery.sql');
  const { rows: [workspaceA, workspaceB] } = await db.query('select * from fixture_ids order by label');

  await t.test('OTP acceptance binds a verified invite and a revoked token loses RLS access immediately', async () => {
    const user = '00000000-0000-4000-8000-000000000088';
    await db.query('insert into auth.users (id, email) values ($1, $2)', [user, 'mixedcase@example.test']);
    const memberId = await asAuthenticated(db, workspaceA.user_id, async (tx) => {
      await tx.query(`insert into public.workspace_members (workspace_id, email, role)
        values ($1, 'MixedCase@example.test', 'Researcher')`, [workspaceA.workspace_id]);
      return (await tx.query('select id from public.workspace_members where lower(email) = $1', ['mixedcase@example.test'])).rows[0].id;
    });
    const visible = () => asAuthenticated(db, user, (tx) => tx.query('select id from public.workspaces'));
    const accept = () => db.transaction(async (tx) => {
      await tx.exec('set local role service_role');
      return (await tx.query('select public.accept_workspace_invitations($1) as accepted', [user])).rows[0].accepted;
    });
    assert.deepEqual((await visible()).rows, []);
    await assert.rejects(asAuthenticated(db, user, (tx) =>
      tx.query('select public.accept_workspace_invitations($1)', [user])), { code: '42501' });
    assert.equal(await accept(), false);
    await db.query('update auth.users set email_confirmed_at = now() where id = $1', [user]);
    assert.equal(await accept(), true);
    assert.equal(await accept(), true);
    assert.deepEqual((await visible()).rows, [{ id: workspaceA.workspace_id }]);

    await asAuthenticated(db, workspaceA.user_id, (tx) =>
      tx.query("update public.workspace_members set status = 'inactive' where id = $1", [memberId]));
    assert.deepEqual((await visible()).rows, []);
    assert.equal(await accept(), false);
    await asAuthenticated(db, workspaceA.user_id, (tx) => tx.query('delete from public.workspace_members where id = $1', [memberId]));
    assert.equal(await accept(), false);
    const audit = await db.query('select action, actor_user_id from public.audit_logs where entity_id = $1 order by action', [memberId]);
    assert.deepEqual(audit.rows, [
      { action: 'workspace.invitation_accepted', actor_user_id: user },
      { action: 'workspace.member_deactivated', actor_user_id: workspaceA.user_id },
      { action: 'workspace.member_invited', actor_user_id: workspaceA.user_id },
      { action: 'workspace.member_removed', actor_user_id: workspaceA.user_id },
    ]);
    await db.query('delete from public.audit_logs where entity_id = $1', [memberId]);
  });

  await t.test('both authenticated founders see only their own rows in all 23 tables', async () => {
    for (const workspace of [workspaceA, workspaceB]) {
      await asAuthenticated(db, workspace.user_id, async (tx) => {
        for (const table of workspaceTables) {
          const scopeColumn = table === 'workspaces' ? 'id' : 'workspace_id';
          const { rows } = await tx.query(`
            select ${scopeColumn} as workspace_id, row_security_active('public.${table}') as rls_active
            from public.${table}
          `);
          assert.deepEqual(rows, [{ workspace_id: workspace.workspace_id, rls_active: true }],
            `Unexpected visibility for workspace ${workspace.label} on ${table}`);
        }
      });
    }
  });

  await t.test('authenticated sessions cannot update or insert another workspace’s deals', async () => {
    await asAuthenticated(db, workspaceA.user_id, async (tx) => {
      const own = await tx.query(`update public.deals set project_title = 'Own edit'
        where workspace_id = $1 returning id`, [workspaceA.workspace_id]);
      assert.equal(own.rows.length, 1);
      const foreign = await tx.query(`update public.deals set project_title = 'Foreign edit'
        where workspace_id = $1 returning id`, [workspaceB.workspace_id]);
      assert.deepEqual(foreign.rows, []);
    });

    await assert.rejects(asAuthenticated(db, workspaceA.user_id, (tx) => tx.query(`
      insert into public.deals (workspace_id, lead_id, client_name, project_title, currency)
      values ($1, $2, 'Client fixture', 'Cross-workspace insert', 'USD')
    `, [workspaceB.workspace_id, workspaceB.lead_id])), { code: '42501' });
  });

  await t.test('defaults apply to workspace, ICP, campaign, discovery job, and lead inserts', async () => {
    const { rows } = await db.query(`
      select w.exclude_india_default, i.filters_json -> 'excludeIndia' as icp_excludes_india,
        c.status as campaign_status, j.config_snapshot_json -> 'excludeIndiaDefault' as job_excludes_india,
        l.legal_eligibility
      from fixture_ids f
      join public.workspaces w on w.id = f.workspace_id
      join public.icp_profiles i on i.id = f.icp_id
      join public.campaigns c on c.id = f.campaign_id
      join public.discovery_jobs j on j.workspace_id = f.workspace_id and j.campaign_id = c.id
      join public.leads l on l.id = f.lead_id
      order by f.label
    `);
    const defaults = {
      exclude_india_default: true,
      icp_excludes_india: true,
      campaign_status: 'Draft',
      job_excludes_india: true,
      legal_eligibility: 'Unknown',
    };
    assert.deepEqual(rows, [defaults, defaults]);
  });

  const crossWorkspaceLinks = [
    ['campaigns', 'icp_id', 'icp_id'],
    ['campaigns', 'offering_id', 'offering_id'],
    ['discovery_jobs', 'campaign_id', 'campaign_id'],
    ['leads', 'campaign_id', 'campaign_id'],
    ['leads', 'assigned_to_member_id', 'member_id'],
    ['approval_records', 'entity_id', 'lead_id'],
    ['approval_records', 'decided_by_member_id', 'member_id'],
    ['email_drafts_and_queue', 'contact_id', 'contact_id'],
    ['deals', 'lead_id', 'lead_id'],
  ];

  // Use the database owner for these checks so an RLS denial cannot mask a broken constraint.
  for (const [table, column, foreignId] of crossWorkspaceLinks) {
    await t.test(`${table}.${column} rejects a foreign workspace reference`, async () => {
      await assert.rejects(db.query(`update public.${table} set ${column} = $1 where workspace_id = $2`,
        [workspaceB[foreignId], workspaceA.workspace_id]), { code: table === 'email_drafts_and_queue' ? '23514' : '23503' });
    });
  }

  await t.test('a normalized domain is unique within each workspace', async () => {
    const { rows } = await db.query(`select workspace_id from public.leads
      where normalized_domain = 'shared.example.test' order by workspace_id`);
    assert.deepEqual(rows.map((row) => row.workspace_id), [workspaceA.workspace_id, workspaceB.workspace_id].sort());
    await assert.rejects(db.query(`insert into public.leads (workspace_id, company_name, normalized_domain)
      values ($1, 'Duplicate lead fixture', 'shared.example.test')`, [workspaceA.workspace_id]),
      { code: '23505' });
  });

  await t.test('dispatch keys can repeat across workspaces and pre-approved inserts are rejected', async () => {
    const { rows } = await db.query(`select workspace_id from public.email_drafts_and_queue
      where send_key = 'fixture-send-key' order by workspace_id`);
    assert.deepEqual(rows.map((row) => row.workspace_id), [workspaceA.workspace_id, workspaceB.workspace_id].sort());
    await assert.rejects(db.query(`
      insert into public.email_drafts_and_queue (
        workspace_id, lead_id, sender_email, recipient_email, subject, body,
        content_hash, approved_snapshot_hash, email_approved, status, send_key
      )
      select workspace_id, lead_id, sender_email, recipient_email, subject, body,
        content_hash, approved_snapshot_hash, email_approved, status, send_key
      from public.email_drafts_and_queue where id = $1
    `, [workspaceA.outreach_id]), { code: '23514' });
  });

  const createWorkspaceSql = 'select public.create_workspace_with_founder($1, $2, $3, $4) as result';

  await t.test('only the service role can provision a workspace with its Founder and audit event', async () => {
    const args = ['Onboarding fixture', 'onboarding-fixture', workspaceA.user_id, 'founder@example.test'];
    await assert.rejects(asAuthenticated(db, workspaceA.user_id, (tx) => tx.query(createWorkspaceSql, args)),
      { code: '42501' });

    const created = await db.transaction(async (tx) => {
      await tx.exec('set local role service_role');
      const { rows } = await tx.query(createWorkspaceSql, args);
      return rows[0].result;
    });
    assert.deepEqual(created.membership, {
      id: created.membership.id, workspaceId: created.workspace.id, userId: workspaceA.user_id,
      role: 'Founder', status: 'active',
    });
    const { rows } = await db.query(`select actor_user_id, actor_role, action, entity_id from public.audit_logs
      where workspace_id = $1`, [created.workspace.id]);
    assert.deepEqual(rows, [{
      actor_user_id: workspaceA.user_id, actor_role: 'Founder', action: 'workspace.created', entity_id: created.workspace.id,
    }]);
  });

  await t.test('a failed Founder insert rolls back workspace provisioning', async () => {
    await assert.rejects(db.transaction(async (tx) => {
      await tx.exec('set local role service_role');
      return tx.query(createWorkspaceSql,
        ['Rollback fixture', 'rollback-fixture', 'ffffffff-ffff-4fff-8fff-ffffffffffff', 'missing@example.test']);
    }), { code: '23503' });
    const { rows } = await db.query("select id from public.workspaces where slug = 'rollback-fixture'");
    assert.deepEqual(rows, []);
  });

  await t.test('user-scoped changes audit invitations and company operations without allowing forged audits', async () => {
    const { user_id: userId, workspace_id: workspaceId } = workspaceA;
    await asAuthenticated(db, userId, async (tx) => {
      await tx.query(`insert into public.workspace_members (workspace_id, email, role)
        values ($1, 'invite@example.test', 'Viewer')`, [workspaceId]);
      const stale = await tx.query("select public.approve_company_profile($1, '2000-01-01') as approved", [workspaceId]);
      assert.equal(stale.rows[0].approved, false);
      const approved = await tx.query('select public.approve_company_profile($1, updated_at) as approved from public.company_profiles where workspace_id = $1', [workspaceId]);
      assert.equal(approved.rows[0].approved, true);
      const scoped = await tx.query('select approved_by from public.company_profiles where workspace_id = $1', [workspaceId]);
      assert.equal(scoped.rows[0].approved_by, userId);
      await tx.query("update public.company_profiles set summary = 'Revised' where workspace_id = $1", [workspaceId]);
      const revised = await tx.query('select approved_by from public.company_profiles where workspace_id = $1', [workspaceId]);
      assert.equal(revised.rows[0].approved_by, null);
    });
    await assert.rejects(asAuthenticated(db, userId, (tx) => tx.query(
      "insert into public.audit_logs (workspace_id, action, entity_type) values ($1, 'fake', 'fake')", [workspaceId])), { code: '42501' });
    await assert.rejects(asAuthenticated(db, userId, (tx) => tx.query(
      "select public.approve_company_profile($1, '2000-01-01')", [workspaceB.workspace_id])), { code: '42501' });
    const { rows } = await db.query('select action from public.audit_logs where workspace_id = $1 and actor_user_id = $2 order by action', [workspaceId, userId]);
    const actions = rows.map(({ action }) => action);
    for (const action of ['workspace.member_invited', 'company_profile.approved', 'company_profiles.update']) assert.ok(actions.includes(action));
  });

  await t.test('pipeline approvals, queue compliance, and edit invalidation are enforced in PostgreSQL', async () => {
    const { user_id: userId, workspace_id: workspaceId } = workspaceA;
    await db.query("update public.campaigns set status = 'Active' where id = $1", [workspaceA.campaign_id]);
    const { rows: [lead] } = await asAuthenticated(db, userId, (tx) => tx.query(
      "insert into public.leads (workspace_id, campaign_id, company_name) values ($1, $2, 'Live test lead') returning id", [workspaceId, workspaceA.campaign_id]));
    const { rows: [contact] } = await db.query(`insert into public.lead_contacts (workspace_id,lead_id,email,source_ref)
      values ($1,$2,'recipient@example.test','source fixture') returning id`, [workspaceId, lead.id]);
    const draftSql = `insert into public.email_drafts_and_queue (workspace_id, lead_id, contact_id, sender_email, recipient_email, subject, body)
        values ($1, $2, $3, 'sender@example.test', 'recipient@example.test', 'Reviewed subject', 'Draft body') returning id, content_hash`;
    await assert.rejects(asAuthenticated(db, userId, (tx) => tx.query(draftSql, [workspaceId, lead.id, contact.id])), { code: '23514' });
    await assert.rejects(asAuthenticated(db, userId, (tx) => tx.query(
      "select public.record_pipeline_approval($1, $2, 'email_approval', $2, repeat('0',64))", [workspaceId, lead.id])), { code: '23514' });
    await assert.rejects(asAuthenticated(db, workspaceB.user_id, (tx) => tx.query(
      "select public.record_pipeline_approval($1, $2, 'lead_approval')", [workspaceId, lead.id])), { code: '42501' });

    const draft = await asAuthenticated(db, userId, async (tx) => {
      await tx.query("select public.record_pipeline_approval($1, $2, 'lead_approval')", [workspaceId, lead.id]);
      await tx.query("select public.review_outreach_recipient($1, $2, 'corporate', 'legitimate_interests', 'Human review fixture')", [workspaceId, contact.id]);
      const { rows: [saved] } = await tx.query(draftSql, [workspaceId, lead.id, contact.id]);
      await tx.query("select public.record_pipeline_approval($1, $2, 'email_approval', $3, $4)", [workspaceId, lead.id, saved.id, saved.content_hash]);
      return saved;
    });
    await assert.rejects(asAuthenticated(db, userId, (tx) => tx.query(
      "select public.request_pipeline_dispatch($1, $2, 'queue')", [workspaceId, draft.id])), { code: '23514' });
    await db.query('update public.workspaces set daily_send_cap = 10 where id = $1', [workspaceId]);

    const { rows: [edited] } = await asAuthenticated(db, userId, async (tx) => {
      await tx.query("select public.request_pipeline_dispatch($1, $2, 'queue')", [workspaceId, draft.id]);
      return tx.query("update public.email_drafts_and_queue set subject = 'Edited subject' where id = $1 returning status, email_approved, approved_snapshot_hash, send_key", [draft.id]);
    });
    assert.deepEqual(edited, { status: 'draft', email_approved: false, approved_snapshot_hash: null, send_key: null });
    await assert.rejects(asAuthenticated(db, userId, (tx) => tx.query(
      "select public.record_pipeline_approval($1, $2, 'email_approval', $3, $4)", [workspaceId, lead.id, draft.id, draft.content_hash])), { code: '23514' });
    const { rows: [previous] } = await db.query("select invalidated_at from public.approval_records where draft_id = $1", [draft.id]);
    assert.ok(previous.invalidated_at);
    const { rows: audits } = await db.query('select action from public.audit_logs where workspace_id = $1 and actor_user_id = $2', [workspaceId, userId]);
    for (const action of ['leads.insert', 'approval_records.insert', 'approval_records.update', 'email_drafts_and_queue.update']) {
      assert.ok(audits.some((entry) => entry.action === action), action);
    }
  });

  await t.test('the caller can persist and audit discovery, research, contacts, and deals within their workspace', async () => {
    const { user_id: userId, workspace_id: workspaceId, lead_id: leadId, campaign_id: campaignId } = workspaceA;
    await db.query("update public.campaigns set status = 'Active' where id = $1", [campaignId]);
    await db.query("update public.discovery_jobs set status = 'completed' where campaign_id = $1", [campaignId]);
    const { rows: [campaign] } = await db.query('select icp_id, offering_id from public.campaigns where id = $1', [campaignId]);
    const config = { icpId: campaign.icp_id, offeringId: campaign.offering_id, excludeIndiaDefault: true, excludeIndia: true };
    const enqueue = `insert into public.discovery_jobs (workspace_id, campaign_id, trigger_type, config_snapshot_json)
      values ($1, $2, 'manual', $3)`;
    await assert.rejects(asAuthenticated(db, userId, (tx) => tx.query(enqueue,
      [workspaceId, campaignId, { ...config, countries: ['IN'] }])), { code: '23514' });
    await asAuthenticated(db, userId, async (tx) => {
      await tx.query(enqueue, [workspaceId, campaignId, { ...config, countries: ['Canada'] }]);
      await tx.query(`insert into public.company_research_findings (workspace_id, lead_id, provider_used, business_summary,
        opportunity_score, service_fit_score, confidence_score, contact_quality_score)
        values ($1,$2,'gemini','Live research',60,60,60,60)`, [workspaceId, leadId]);
      await tx.query("insert into public.lead_contacts (workspace_id, lead_id, email) values ($1,$2,'contact@example.test')", [workspaceId, leadId]);
      await tx.query("insert into public.deals (workspace_id, lead_id, client_name, project_title, currency) values ($1,$2,'Client','Live deal','USD')", [workspaceId, leadId]);
    });
    await assert.rejects(asAuthenticated(db, userId, (tx) => tx.query(enqueue,
      [workspaceId, campaignId, { ...config, countries: ['Canada'] }])), { code: '23505' });
    await assert.rejects(asAuthenticated(db, userId, (tx) => tx.query("update public.ai_provider_quotas set requests_used = 0 where workspace_id = $1", [workspaceId])), { code: '42501' });
    const { rows: audits } = await db.query('select action from public.audit_logs where workspace_id = $1 and actor_user_id = $2', [workspaceId, userId]);
    for (const action of ['discovery_jobs.insert', 'company_research_findings.insert', 'lead_contacts.insert', 'deals.insert']) {
      assert.ok(audits.some((entry) => entry.action === action), action);
    }
  });
  await t.test('Companies House leases fence claims, resume from checkpoints, and deduplicate with workspace provenance', async () => {
    const [a, b] = await Promise.all([workspaceA, workspaceB].map(async (workspace) => {
      const id = workspace.workspace_id;
      await db.query("update public.campaigns set status = 'Active' where id = $1", [workspace.campaign_id]);
      await db.query("update public.discovery_jobs set status = 'completed' where workspace_id = $1", [id]);
      await db.query("insert into public.data_sources (workspace_id, provider_key, name, geo_scope, is_enabled, quota_limit) values ($1, 'companies_house', 'Registry fixture', array['United Kingdom'], true, 5)", [id]);
      const { rows: [campaign] } = await db.query('select icp_id, offering_id from public.campaigns where id = $1', [workspace.campaign_id]);
      await db.query("update public.icp_profiles set filters_json = filters_json || '{\"countries\":[\"United Kingdom\"]}' where id = $1", [campaign.icp_id]);
      const config = { icpId: campaign.icp_id, offeringId: campaign.offering_id, excludeIndiaDefault: true, excludeIndia: true,
        countries: ['United Kingdom'], usableSources: [{ providerKey: 'companies_house', countries: ['United Kingdom'] }] };
      const { rows: [job] } = await asAuthenticated(db, workspace.user_id, (tx) => tx.query(
        "insert into public.discovery_jobs (workspace_id, campaign_id, trigger_type, config_snapshot_json) values ($1, $2, 'manual', $3) returning id",
        [id, workspace.campaign_id, config]));
      return { ...workspace, id, job: job.id };
    }));

    const rpc = (name, args) => db.transaction(async (tx) => {
      await tx.exec('set local role service_role');
      const placeholders = args.map((_, index) => '$' + (index + 1)).join(',');
      const { rows: [{ result }] } = await tx.query('select public.' + name + '(' + placeholders + ') as result', args);
      return result;
    });
    const claim = (workspace) => rpc('claim_discovery_work', [workspace.id]);
    const lease = (workspace, result) => [workspace.id, workspace.job, result.leaseToken, result.revision];
    const key = 'a'.repeat(64);
    await assert.rejects(asAuthenticated(db, a.user_id, (tx) => tx.query('select public.claim_discovery_work($1)', [a.id])), { code: '42501' });
    const claims = await Promise.all([claim(a), claim(a)]);
    assert.deepEqual(claims.map(({ state }) => state).sort(), ['idle', 'running']);
    const first = claims.find(({ state }) => state === 'running');
    const reserved = await rpc('reserve_discovery_request', [...lease(a, first), key]);
    assert.equal(reserved.state, 'reserved');
    assert.equal((await db.query("select quota_used from public.data_sources where workspace_id = $1 and provider_key = 'companies_house'", [a.id])).rows[0].quota_used, 1);
    const other = await claim(b);
    const pace = await rpc('reserve_discovery_request', [...lease(b, other), key]);
    assert.equal(pace.state, 'wait');
    const candidates = [{ externalId: '00000123', companyName: 'Registry fixture', websiteUrl: null, sicCodes: ['62012'],
      registered_office_street: '12 Fixture Road', registered_office_postcode: 'CF10 1AA' },
      { externalId: '00000124', companyName: 'Registry domain match', websiteUrl: 'https://shared.example.test', normalizedDomain: 'shared.example.test' }];
    const writePage = (workspace, result, items, exhausted) => rpc('persist_discovery_page',
      [...lease(workspace, result), JSON.stringify(items), items.length, exhausted]);
    const page = await writePage(a, { ...first, revision: reserved.revision }, candidates, false);
    assert.deepEqual(page.checkpoint, { pages: 1, offset: 2, imported: 1, matched: 1 });
    const readJob = (workspace) => db.query('select * from public.discovery_jobs where id = $1', [workspace.job]).then(({ rows }) => rows[0]);
    assert.ok(Number((await readJob(a)).progress_pct) < 100);

    await db.query("update public.discovery_jobs set lease_expires_at = clock_timestamp() - interval '1 second' where id = $1", [a.job]);
    assert.equal((await claim(a)).state, 'queued');
    assert.equal((await claim(a)).state, 'idle');
    assert.ok((await readJob(a)).next_attempt_at);
    await db.query("update public.discovery_jobs set next_attempt_at = clock_timestamp() - interval '1 second' where id = $1", [a.job]);
    const recovered = await claim(a);
    assert.notEqual(recovered.leaseToken, first.leaseToken);
    assert.deepEqual(recovered.checkpoint, page.checkpoint);
    await assert.rejects(rpc('reserve_discovery_request', [...lease(a, { ...first, revision: page.revision }), key]), { code: '40001' });
    await db.query("update kodnexus_private.discovery_provider_pacing set next_request_at = clock_timestamp() - interval '1 second'");
    const newReservation = await rpc('reserve_discovery_request', [...lease(a, recovered), key]);
    const finished = await writePage(a, { ...recovered, revision: newReservation.revision }, candidates, true);
    assert.deepEqual(finished.checkpoint, { pages: 2, offset: 4, imported: 1, matched: 3 });
    assert.equal(Number((await readJob(a)).progress_pct), 100);

    const records = await asAuthenticated(db, a.user_id, (tx) => tx.query(
      `select r.external_id, r.lead_id, l.company_name, l.website_url, l.pipeline_stage, l.legal_eligibility,
        (select count(*)::integer from public.lead_contacts c where c.lead_id = l.id) as contacts
       from public.lead_source_records r join public.leads l on l.id = r.lead_id order by external_id`));
    assert.equal(records.rows.length, 2);
    assert.deepEqual(records.rows[0], { external_id: '00000123', lead_id: records.rows[0].lead_id, company_name: 'Registry fixture',
      website_url: null, pipeline_stage: 'Contact Pending', legal_eligibility: 'Unknown', contacts: 0 });
    assert.equal(records.rows[1].lead_id, a.lead_id);
    const { rows: [source] } = await db.query(
      "select metadata_json from public.lead_source_records where workspace_id = $1 and external_id = '00000123'", [a.id]);
    assert.equal(source.metadata_json.registered_office_street, '12 Fixture Road');
    assert.equal(source.metadata_json.registered_office_postcode, 'CF10 1AA');
    assert.equal(records.rows[1].company_name, 'Lead fixture');
    assert.equal((await asAuthenticated(db, b.user_id, (tx) => tx.query('select * from public.lead_source_records'))).rows.length, 0);
    await assert.rejects(asAuthenticated(db, a.user_id, (tx) => tx.query("update public.lead_source_records set source_url = 'https://invalid.example'")), { code: '42501' });
    await assert.rejects(db.query("insert into public.lead_source_records (workspace_id, lead_id, provider_key, external_id) values ($1,$2,'companies_house','00000125')",
      [a.id, b.lead_id]), { code: '23503' });

    const pause = (value) => asAuthenticated(db, b.user_id, (tx) => tx.query(
      'update public.discovery_jobs set is_paused_manually = $1 where id = $2', [value, b.job]));
    await pause(true);
    assert.equal((await rpc('reserve_discovery_request', [...lease(b, other), key])).state, 'paused');
    await db.query('update public.campaigns set is_paused_manually = true where id = $1', [b.campaign_id]);
    await pause(false);
    assert.equal((await readJob(b)).status, 'paused');
    assert.equal((await claim(b)).state, 'idle');
    await db.query('update public.campaigns set is_paused_manually = false where id = $1', [b.campaign_id]);
    const resumed = await claim(b);
    assert.equal(resumed.state, 'running');
    await db.query("update kodnexus_private.discovery_provider_pacing set next_request_at = clock_timestamp() - interval '1 second'");
    const otherReservation = await rpc('reserve_discovery_request', [...lease(b, resumed), key]);
    const retried = await rpc('fail_discovery_attempt', [...lease(b, { ...resumed, revision: otherReservation.revision }), key, 'provider_rate_limited', 60, true]);
    assert.equal(retried.state, 'queued');
    assert.equal((await claim(b)).state, 'idle');
    await db.query("update public.discovery_jobs set next_attempt_at = clock_timestamp() - interval '1 second' where id = $1", [b.job]);
    const secondAttempt = await claim(b);
    assert.equal(secondAttempt.state, 'running');
    assert.equal((await rpc('fail_discovery_attempt', [...lease(b, secondAttempt), key, 'provider_unavailable', 15, false])).state, 'queued');
    await db.query("update public.discovery_jobs set next_attempt_at = clock_timestamp() - interval '1 second' where id = $1", [b.job]);
    const lastAttempt = await claim(b);
    assert.equal(lastAttempt.state, 'running');
    assert.equal((await rpc('fail_discovery_attempt', [...lease(b, lastAttempt), key, 'provider_unavailable', 15, false])).state, 'failed');
    assert.equal((await readJob(b)).attempt_count, 3);

    const { rows: [quotaJob] } = await db.query(`insert into public.discovery_jobs (workspace_id, campaign_id, trigger_type, config_snapshot_json)
      select workspace_id, campaign_id, 'manual', config_snapshot_json from public.discovery_jobs where id = $1 returning id`, [a.job]);
    const quotaWorkspace = { ...a, job: quotaJob.id };
    const quotaClaim = await claim(quotaWorkspace);
    await db.query("update public.data_sources set quota_limit = quota_used where workspace_id = $1 and provider_key = 'companies_house'", [a.id]);
    await db.query("update kodnexus_private.discovery_provider_pacing set next_request_at = clock_timestamp() - interval '1 second'");
    assert.equal((await rpc('reserve_discovery_request', [...lease(quotaWorkspace, quotaClaim), key])).state, 'paused');
    const quotaPause = await readJob(quotaWorkspace);
    assert.equal(quotaPause.error_message, 'Source quota exhausted');
    assert.equal(quotaPause.lease_token, null);
    await db.query("update public.discovery_jobs set next_attempt_at = clock_timestamp() - interval '1 second' where id = $1", [quotaJob.id]);
    assert.equal((await claim(quotaWorkspace)).state, 'idle');
    await db.query("update public.data_sources set quota_limit = quota_used + 1 where workspace_id = $1 and provider_key = 'companies_house'", [a.id]);
    const quotaResumed = await claim(quotaWorkspace);
    const quotaReserved = { ...quotaResumed, ...await rpc('reserve_discovery_request', [...lease(quotaWorkspace, quotaResumed), key]) };
    await assert.rejects(writePage(quotaWorkspace, quotaReserved, [
      { externalId: '00000199', companyName: 'Rolled back fixture' }, { externalId: 200, companyName: 'Invalid registry ID' },
    ], true), { code: '23514' });
    assert.deepEqual((await readJob(quotaWorkspace)).checkpoint_json, {});
    assert.equal((await db.query("select count(*)::integer as total from public.lead_source_records where external_id = '00000199'")).rows[0].total, 0);

    const { rows: audits } = await db.query("select action, metadata_json from public.audit_logs where action like 'discovery.worker.%'");
    assert.deepEqual([...new Set(audits.map(({ action }) => action.split('.').at(-1)))].sort(),
      ['claim', 'completed', 'failed', 'page_persisted', 'paused', 'retried']);
    for (const { metadata_json: metadata } of audits) {
      assert.ok(metadata.jobId && metadata.campaignId);
      assert.equal(metadata.provider, 'companies_house');
      assert.equal(typeof metadata.imported, 'number');
    }
  });
  await t.test('research jobs fence leases and quota, persist grounded results, and preserve outreach state', async () => {
    const scope = workspaceA.workspace_id;
    const user = workspaceA.user_id;
    const { rows: [lead] } = await db.query(`insert into public.leads
      (workspace_id, campaign_id, company_name, country, pipeline_stage)
      values ($1, $2, 'UK research fixture', 'United Kingdom', 'Contact Pending') returning id`, [scope, workspaceA.campaign_id]);
    await db.query(`insert into public.lead_source_records (workspace_id, lead_id, provider_key, external_id, metadata_json)
      values ($1, $2, 'companies_house', '00000150', '{"sicCodes":["62012"]}')`, [scope, lead.id]);
    const scoped = (uid, sql, args) => asAuthenticated(db, uid, (tx) => tx.query(sql, args));
    const call = (name, args) => db.transaction(async (tx) => {
      await tx.exec('set local role service_role');
      const positions = args.map((_, index) => '$' + (index + 1)).join(',');
      return (await tx.query(`select public.${name}(${positions}) as result`, args)).rows[0].result;
    });
    const enqueue = 'select public.enqueue_research_job($1, $2)';
    await assert.rejects(scoped(workspaceB.user_id, enqueue, [scope, lead.id]), { code: '42501' });
    await assert.rejects(scoped(user, 'select public.claim_research_work($1)', [scope]), { code: '42501' });
    await scoped(user, enqueue, [scope, lead.id]);
    await assert.rejects(scoped(user, enqueue, [scope, lead.id]), { code: '23505' });

    const claim = () => call('claim_research_work', [scope]);
    await db.query('update public.workspaces set emergency_kill_switch = true where id = $1', [scope]);
    assert.equal((await claim()).state, 'paused');
    await db.query('update public.workspaces set emergency_kill_switch = false where id = $1', [scope]);
    const contenders = await Promise.all([claim(), claim()]);
    const first = contenders.find((job) => job.leadId === lead.id);
    assert.ok(first);
    assert.equal(contenders.filter((job) => job.leadId === lead.id).length, 1);
    assert.equal(first.registry[0].external_id, '00000150');
    assert.equal(first.offering.name, 'Offering');
    assert.equal(first.icp.name, 'ICP');
    const fence = (job) => [scope, job.jobId, job.leaseToken];
    const reserve = (job, provider, budget) => call('reserve_research_quota', [...fence(job), provider, budget]);
    await db.query('update public.research_jobs set lease_expires_at = now() - interval \'1 second\' where id = $1', [first.jobId]);
    assert.equal((await claim()).state, 'queued');
    await assert.rejects(reserve(first, 'gemini', 10), { code: '40001' });
    await db.query('update public.research_jobs set next_attempt_at = now() - interval \'1 second\' where id = $1', [first.jobId]);
    const recovered = await claim();
    assert.notEqual(first.leaseToken, recovered.leaseToken);
    assert.equal(recovered.leadId, lead.id);

    await db.query(`insert into public.ai_provider_quotas (workspace_id, provider, window_type, requests_limit, tokens_limit, tokens_used, resets_at)
      values ($1, 'gemini', 'month', null, 100, 0, null), ($1, 'groq', 'day', 3, null, 7, now() - interval '1 day')`, [scope]);
    assert.equal((await reserve(recovered, 'gemini', 101)).reason, 'quota');
    assert.equal((await reserve(recovered, 'gemini', 100)).state, 'reserved');
    await assert.rejects(reserve(recovered, 'gemini', 10), { code: '23514' });
    const retryAt = new Date(Date.now() + 120_000).toISOString();
    assert.equal((await call('retry_research_work', [...fence(recovered), 'rate_limited', retryAt, 'gemini', false])).state, 'running');
    assert.equal((await reserve(recovered, 'groq', 95)).state, 'reserved');
    const usage = (await db.query("select requests_used::integer, tokens_used::integer from public.ai_provider_quotas where workspace_id = $1 and provider = 'groq'", [scope])).rows[0];
    assert.deepEqual(usage, { requests_used: 1, tokens_used: 95 });

    const data = { summary: 'UK registry research', painPoints: [], techStackSignals: [], buyingTriggers: [], recommendedAngle: 'Test an offer',
      targetPersonas: ['Operations Lead'], opportunityScore: 70, confidenceScore: 92 };
    const evidence = { coverage: 'registry_only', sources: [{ url: 'https://find-and-update.company-information.service.gov.uk/company/00000150' }] };
    const persist = () => call('persist_research_result', [...fence(recovered), 'groq', 'fixture', data, evidence]);
    await db.query('update public.workspaces set emergency_kill_switch = true where id = $1', [scope]);
    assert.equal((await persist()).reason, 'kill_switch');
    await db.query('update public.workspaces set emergency_kill_switch = false where id = $1', [scope]);
    assert.equal((await persist()).state, 'completed');
    await assert.rejects(persist(), { code: '40001' });
    const { rows: [updated] } = await db.query(`select pipeline_stage, opportunity_score, confidence_score, lead_approved, legal_eligibility
      from public.leads where id = $1`, [lead.id]);
    assert.deepEqual(updated, { pipeline_stage: 'Researched', opportunity_score: 70, confidence_score: 55, lead_approved: false, legal_eligibility: 'Unknown' });
    assert.equal((await scoped(user, 'select * from public.company_research where lead_id = $1', [lead.id])).rows[0].provider, 'groq');
    assert.equal((await scoped(workspaceB.user_id, 'select * from public.company_research', [])).rows.length, 0);
    await assert.rejects(scoped(user, 'select lease_token from public.research_jobs', []), { code: '42501' });
    assert.equal((await db.query("select event_type from public.lead_activity_events where lead_id = $1 and event_type = 'research_completed'", [lead.id])).rows.length, 1);
    assert.equal((await db.query("select action from public.audit_logs where entity_id = $1 and action = 'research_worker.completed'", [lead.id])).rows.length, 1);
    await scoped(user, enqueue, [scope, lead.id]);
    assert.equal((await db.query('select status from public.research_jobs where lead_id = $1', [lead.id])).rows[0].status, 'queued');
  });
  await t.test('grounded outreach drafts and dispatch obey recipient, approval, campaign and quota guardrails', async () => {
    const scope = workspaceA.workspace_id;
    const user = workspaceA.user_id;
    const campaign = workspaceA.campaign_id;
    const { rows: [lead] } = await db.query(`insert into public.leads (workspace_id,campaign_id,company_name,country)
      values ($1,$2,'Outreach fixture','United Kingdom') returning id`, [scope, campaign]);
    const { rows: [contact] } = await db.query(`insert into public.lead_contacts (workspace_id,lead_id,email,source_ref)
      values ($1,$2,'office@team.outreach.example.test','Human-checked source fixture') returning id`, [scope, lead.id]);
    const url = 'https://find-and-update.company-information.service.gov.uk/company/00000160';
    await db.query(`insert into public.company_research (workspace_id,lead_id,summary,pain_points,tech_stack_signals,
      buying_triggers,recommended_angle,target_personas,opportunity_score,confidence_score,provider,model,source_urls,raw_evidence_json)
      values ($1,$2,'Registry evidence','{}','{}','{}','Ask about fit','{}',55,45,'gemini','fixture',array[$3],$4)`, [scope, lead.id, url,
      { coverage: 'registry_only', sources: [{ id: 'registry-1', kind: 'registry', url }], citedIds: ['registry-1'] }]);

    const dbCall = (sql, args, uid = user) => asAuthenticated(db, uid, (tx) => tx.query(sql, args));
    const service = (sql, args) => db.transaction(async (tx) => {
      await tx.exec('set local role service_role');
      return tx.query(sql, args);
    });
    const enqueue = () => dbCall('select public.enqueue_outreach_draft($1,$2,$3) as result', [scope, contact.id, 'sender@example.test']);
    const approveA = () => dbCall("select public.record_pipeline_approval($1,$2,'lead_approval')", [scope, lead.id]);
    const review = (subscriber, basis) => dbCall('select public.review_outreach_recipient($1,$2,$3,$4,$5)',
      [scope, contact.id, subscriber, basis, 'Documented provenance and lawful-basis fixture']);
    await assert.rejects(enqueue(), { code: '23514', detail: 'stage_a_required' });
    await approveA();
    await assert.rejects(enqueue(), { code: '23514', detail: 'legal_ineligible' });
    await assert.rejects(review('individual', 'legitimate_interests'), { code: '23514' });
    await assert.rejects(review('unknown', 'consent'), { code: '23514' });
    await review('corporate', 'legitimate_interests');
    await assert.rejects(dbCall('select evidence from public.outreach_recipient_reviews', []), { code: '42501' });

    await db.query("update public.leads set country = 'IN' where id = $1", [lead.id]);
    await assert.rejects(enqueue(), { code: '23514', detail: 'india_excluded' });
    await db.query("update public.leads set country = 'United Kingdom' where id = $1", [lead.id]);
    await db.query('update public.campaigns set is_paused_manually = true where id = $1', [campaign]);
    await assert.rejects(enqueue(), { code: '23514', detail: 'campaign_inactive' });
    await db.query('update public.campaigns set is_paused_manually = false where id = $1', [campaign]);
    const suppression = await db.query(`insert into public.suppression_entries (workspace_id,email_or_domain,reason,source)
      values ($1,'outreach.example.test','Fixture','test') returning id`, [scope]);
    await assert.rejects(enqueue(), { code: '23514', detail: 'suppressed' });
    const suppressionId = suppression.rows[0].id;
    await db.query('delete from public.suppression_entries where id = $1', [suppressionId]);
    await db.query('update public.workspaces set emergency_kill_switch = true where id = $1', [scope]);
    await assert.rejects(enqueue(), { code: '23514', detail: 'kill_switch' });
    await db.query('update public.workspaces set emergency_kill_switch = false where id = $1', [scope]);

    const queued = (await enqueue()).rows[0].result;
    await assert.rejects(enqueue(), { code: '23505' });
    assert.equal((await dbCall('select id from public.outreach_draft_jobs where workspace_id = $1', [scope], workspaceB.user_id)).rows.length, 0);
    await assert.rejects(dbCall('select public.claim_outreach_draft($1)', [scope]), { code: '42501' });
    const claimed = (await service('select public.claim_outreach_draft($1) as result', [scope])).rows[0].result;
    assert.equal(claimed.jobId, queued.id);
    assert.equal(claimed.recipient, undefined);
    const lease = [scope, claimed.jobId, claimed.leaseToken];
    const reserve = async (provider, cost) =>
      (await service('select public.reserve_outreach_quota($1,$2,$3,$4,$5) as result', [...lease, provider, cost])).rows[0].result;
    await db.query("update public.ai_provider_quotas set requests_limit = requests_used, resets_at = now() + interval '1 day' where workspace_id = $1 and provider = 'groq'", [scope]);
    assert.equal((await reserve('groq', 120)).reason, 'quota');
    await db.query("update public.ai_provider_quotas set requests_limit = requests_used + 1 where workspace_id = $1 and provider = 'groq'", [scope]);
    assert.equal((await reserve('groq', 120)).state, 'reserved');
    await assert.rejects(reserve('groq', 120), { code: '23514' });
    const output = { subject: 'Pilot sample', body: 'Grounded fixture', followUpAngle: 'Ask about fit', citations: [url] };
    const persist = (data) => service('select public.persist_outreach_draft($1,$2,$3,$4,$5,$6) as result',
      [...lease, 'groq', 'fixture', data]);
    await assert.rejects(persist({ ...output, citations: ['https://invented.example.test'] }), { code: '23514' });
    const result = (await persist(output)).rows[0].result;
    assert.equal(result.state, 'completed');
    await assert.rejects(persist(output), { code: '40001' });
    const read = async () => (await db.query('select * from public.email_drafts_and_queue where id = $1', [result.draftId])).rows[0];
    assert.equal((await read()).status, 'draft');
    assert.equal((await read()).recipient_source_ref, 'Human-checked source fixture');
    const dispatch = () => dbCall("select public.request_pipeline_dispatch($1,$2,'queue')", [scope, result.draftId]);
    await assert.rejects(dispatch(), { code: '23514' });
    await assert.rejects(service(`update public.email_drafts_and_queue
      set status = 'sent', email_approved = true, approved_snapshot_hash = content_hash, send_key = 'invalid', sent_at = now()
      where id = $1`, [result.draftId]), { code: '42501' });
    await dbCall("select public.record_pipeline_approval($1,$2,'email_approval',$3,$4)", [scope, lead.id, result.draftId, (await read()).content_hash]);
    await db.query('update public.workspaces set daily_send_cap = 0 where id = $1', [scope]);
    await assert.rejects(dispatch(), { code: '23514' });
    await db.query('update public.workspaces set daily_send_cap = 20 where id = $1', [scope]);
    await dispatch();
    const duplicate = (await dbCall(`insert into public.email_drafts_and_queue
      (workspace_id,lead_id,contact_id,sender_email,recipient_email,subject,body)
      select workspace_id,lead_id,contact_id,sender_email,recipient_email,subject,body
      from public.email_drafts_and_queue where id = $1 returning id, content_hash`, [result.draftId])).rows[0];
    await dbCall("select public.record_pipeline_approval($1,$2,'email_approval',$3,$4)", [scope, lead.id, duplicate.id, duplicate.content_hash]);
    await assert.rejects(dbCall("select public.request_pipeline_dispatch($1,$2,'queue')", [scope, duplicate.id]), { code: '23505' });
    await db.query(`insert into public.suppression_entries (workspace_id,email_or_domain,reason,source)
      values ($1,'office@team.outreach.example.test','Fixture','test')`, [scope]);
    const compliance = (await dbCall('select block_reason,suppressed from public.outreach_draft_compliance where id = $1', [result.draftId])).rows[0];
    assert.deepEqual(compliance, { block_reason: 'suppressed', suppressed: true });
    assert.equal((await dbCall('select id from public.outreach_draft_compliance where id = $1', [result.draftId], workspaceB.user_id)).rows.length, 0);
    await assert.rejects(service("update public.email_drafts_and_queue set status = 'sending' where id = $1", [result.draftId]), { code: '42501' });
    assert.equal((await read()).status, 'cancelled');
    await db.query("delete from public.suppression_entries where workspace_id = $1 and email_or_domain = 'office@team.outreach.example.test'", [scope]);
    await review('corporate', 'legitimate_interests');
    assert.equal((await read()).status, 'cancelled');
    await assert.rejects(dispatch(), { code: '23514' });
    assert.equal((await db.query("select action from public.audit_logs where entity_id = $1 and action = 'outreach_worker.completed'", [lead.id])).rows.length, 1);
    assert.equal((await db.query("select event_type from public.lead_activity_events where lead_id = $1 and event_type = 'outreach_worker.completed'", [lead.id])).rows.length, 1);
  });
  await t.test('delivery leases, UTC capacity, provider receipts and inbound suppression share a guarded lifecycle', async () => {
    const scope = workspaceA.workspace_id;
    const campaign = workspaceA.campaign_id;
    const user = workspaceA.user_id;
    const sender = 'dispatch@delivery.example.test';
    const contactEmail = 'recipient@team.delivery-fixture.example.test';
    const scoped = (sql, args, actor = user) => asAuthenticated(db, actor, (tx) => tx.query(sql, args));
    const rpc = async (name, args) => db.transaction(async (tx) => {
      await tx.exec('set local role service_role');
      const placeholders = args.map((_, index) => '$' + (index + 1)).join(',');
      return (await tx.query(`select public.${name}(${placeholders}) as result`, args)).rows[0].result;
    });
    const approveB = (lead, draft) => scoped("select public.record_pipeline_approval($1,$2,'email_approval',$3,$4)",
      [scope, lead, draft.id, draft.content_hash]);
    const queue = (draft) => scoped("select public.request_pipeline_dispatch($1,$2,'queue')", [scope, draft.id]);
    async function makeDraft(email, subject, approve = true) {
      const { rows: [lead] } = await db.query("insert into public.leads (workspace_id,campaign_id,company_name,country) values ($1,$2,$3,'United Kingdom') returning id",
        [scope, campaign, subject]);
      const { rows: [contact] } = await db.query("insert into public.lead_contacts (workspace_id,lead_id,email,source_ref) values ($1,$2,$3,'Provenance fixture') returning id",
        [scope, lead.id, email]);
      await scoped("select public.record_pipeline_approval($1,$2,'lead_approval')", [scope, lead.id]);
      await scoped("select public.review_outreach_recipient($1,$2,'corporate','legitimate_interests','Documented scope fixture')", [scope, contact.id]);
      const { rows: [draft] } = await scoped(`insert into public.email_drafts_and_queue (workspace_id,lead_id,contact_id,sender_email,recipient_email,subject,body)
        values ($1,$2,$3,$4,$5,$6,'Reviewed fixture content') returning id,content_hash`, [scope, lead.id, contact.id, sender, email, subject]);
      if (approve) await approveB(lead.id, draft);
      return { ...draft, lead: lead.id };
    }
    const claim = () => rpc('claim_email_delivery', [scope, 'smtp', sender]);
    const lease = (message) => [scope, message.deliveryId, message.token];
    const begin = (message) => rpc('begin_email_delivery', lease(message));
    const finish = (message, providerId) => rpc('finish_email_delivery', [...lease(message), 'accepted', providerId]);
    const status = async (draft) => (await db.query('select status from public.email_drafts_and_queue where id = $1', [draft.id])).rows[0].status;
    const cap = (value) => db.query('update public.workspaces set daily_send_cap = $2 where id = $1', [scope, value]);
    const kill = (value) => db.query('update public.workspaces set emergency_kill_switch = $2 where id = $1', [scope, value]);

    await cap(30);
    const primary = await makeDraft(contactEmail, 'Delivery fixture', false);
    await assert.rejects(queue(primary), { code: '23514' });
    assert.equal((await claim()).state, 'idle');
    await approveB(primary.lead, primary);
    await queue(primary);
    await kill(true);
    assert.deepEqual(await claim(), { state: 'paused', reason: 'kill_switch' });
    await kill(false);
    await cap(0);
    assert.deepEqual(await claim(), { state: 'paused', reason: 'daily_cap' });
    await cap(30);
    await db.query("update public.leads set country = 'India' where id = $1", [primary.lead]);
    assert.equal((await claim()).state, 'idle');
    await db.query("update public.leads set country = 'United Kingdom' where id = $1", [primary.lead]);
    await db.query('update public.campaigns set is_paused_manually = true where id = $1', [campaign]);
    assert.equal((await claim()).state, 'idle');
    await db.query('update public.campaigns set is_paused_manually = false where id = $1', [campaign]);

    const claims = await Promise.all([claim(), claim()]);
    assert.deepEqual(claims.map(({ state }) => state).sort(), ['idle', 'leased']);
    const first = claims.find(({ state }) => state === 'leased');
    await db.query("update public.outbound_deliveries set lease_expires_at = now() - interval '1 minute' where id = $1", [first.deliveryId]);
    const next = await claim();
    assert.equal(next.deliveryId, first.deliveryId);
    assert.notEqual(next.token, first.token);
    await assert.rejects(begin(first), { code: '40001' });
    const draft = await begin(next);
    assert.deepEqual(draft, { state: 'dispatching', key: 'outreach/' + primary.id, from: sender, to: contactEmail,
      subject: 'Delivery fixture', body: 'Reviewed fixture content' });
    assert.equal((await claim()).state, 'idle');
    await assert.rejects(begin(next), { code: '40001' });
    assert.equal((await finish(next, '<delivery-fixture@example.test>')).state, 'sent');
    await assert.rejects(finish(next, '<delivery-fixture@example.test>'), { code: '40001' });
    assert.equal(await status(primary), 'sent');
    assert.equal((await db.query('select pipeline_stage from public.leads where id = $1', [primary.lead])).rows[0].pipeline_stage, 'Contacted');
    const counter = (await db.query('select attempts,accepted from public.outreach_daily_delivery_counts where workspace_id = $1 and utc_day = (now() at time zone \'UTC\')::date', [scope])).rows[0];
    assert.deepEqual(counter, { attempts: 1, accepted: 1 });
    assert.equal((await scoped('select id from public.outbound_deliveries where id = $1', [next.deliveryId], workspaceB.user_id)).rows.length, 0);

    const inbound = async (key, kind, excerpt = 'Inbound fixture') => (await scoped('select public.record_outreach_inbound($1,$2,$3,$4,$5) as result',
      [scope, next.deliveryId, key, kind, excerpt])).rows[0].result;
    assert.equal((await inbound('interest-1', 'interested')).state, 'recorded');
    assert.equal((await inbound('interest-1', 'interested')).state, 'duplicate');
    assert.equal((await db.query("select id from public.follow_up_tasks where lead_id=$1 and status='open'", [primary.lead])).rows.length, 1);
    const pending = await makeDraft(contactEmail, 'Duplicate mailbox on another lead');
    await queue(pending);
    const pendingLease = await claim();
    assert.equal(pendingLease.state, 'leased');
    assert.equal((await rpc('ingest_outreach_webhook',
      ['smtp', '<delivery-fixture@example.test>', 'relay', 'bounce-1', 'hard_bounce', null, 'wrong@example.test'])).state, 'unmatched');
    assert.equal((await rpc('ingest_outreach_webhook',
      ['smtp', '<delivery-fixture@example.test>', 'relay', 'bounce-1', 'hard_bounce', null, contactEmail])).state, 'recorded');
    assert.equal(await status(pending), 'cancelled');
    await assert.rejects(begin(pendingLease), { code: '40001' });
    assert.equal((await inbound('unsubscribe-1', 'reply', 'Please unsubscribe me.\n\nQuoted body')).state, 'recorded');
    assert.equal((await db.query('select pipeline_stage from public.leads where id = $1', [primary.lead])).rows[0].pipeline_stage, 'Do Not Contact');
    const { rows: [entry] } = await db.query('select id,reason,source from public.suppression_entries where workspace_id=$1 and email_or_domain=$2', [scope, contactEmail]);
    assert.equal(entry.reason, 'unsubscribe');
    assert.equal(entry.source, 'delivery_inbound');
    await assert.rejects(scoped('delete from public.suppression_entries where id=$1', [entry.id]), { code: '42501' });
    assert.equal((await db.query("select id from public.follow_up_tasks where lead_id=$1 and status='cancelled'", [primary.lead])).rows.length, 1);

    const race = await makeDraft('race@delivery-fixture.example.test', 'Kill switch after dispatch');
    await queue(race);
    const raced = await claim();
    await begin(raced);
    await kill(true);
    assert.equal((await finish(raced, '<accepted-during-pause@example.test>')).state, 'accepted_review');
    assert.equal(await status(race), 'blocked');
    await kill(false);

    const expired = await makeDraft('uncertain@delivery-fixture.example.test', 'Expired in flight');
    await queue(expired);
    const dispatching = await claim();
    await begin(dispatching);
    await db.query("update public.outbound_deliveries set lease_expires_at = now() - interval '1 minute' where id=$1", [dispatching.deliveryId]);
    assert.equal((await claim()).state, 'idle');
    assert.equal(await status(expired), 'blocked');
    const state = (await db.query('select delivery_status,attempt_count from public.outbound_deliveries where id=$1', [dispatching.deliveryId])).rows[0];
    assert.deepEqual(state, { delivery_status: 'unknown', attempt_count: 1 });
    assert.ok((await db.query("select id from public.audit_logs where workspace_id=$1 and action='delivery_worker.sent'", [scope])).rows.length);
    assert.ok((await db.query("select id from public.lead_activity_events where lead_id=$1 and event_type='delivery_worker.unsubscribe'", [primary.lead])).rows.length);

    const rate = await makeDraft('quota@delivery-fixture.example.test', 'Definitive Resend rejection');
    await queue(rate);
    const claimResend = () => rpc('claim_email_delivery', [scope, 'resend', sender]);
    const paced = await claimResend();
    const prior = await begin(paced);
    assert.equal(prior.state, 'dispatching');
    assert.equal((await rpc('defer_resend_delivery', [...lease(paced), 60])).state, 'deferred');
    assert.equal(await status(rate), 'queued');
    assert.equal((await claimResend()).reason, 'resend_quota');
    await db.query("update kodnexus_private.resend_pacing set next_request_at = now() - interval '1 second'");
    const resumed = await claimResend();
    assert.equal(resumed.deliveryId, paced.deliveryId);
    assert.notEqual(resumed.token, paced.token);
    assert.equal((await begin(resumed)).key, prior.key);
    assert.equal((await finish(resumed, 'resend-verified-fixture')).state, 'sent');
  });
  await t.test('scheduler persists due times, fences restarts, and only reconciles scheduled delivery', async () => {
    const scope = workspaceA.workspace_id;
    const call = (name, args) => db.transaction(async (tx) => {
      await tx.exec('set local role service_role');
      return (await tx.query(`select public.${name}(${args.map((_, i) => '$' + (i + 1)).join(',')}) as result`, args)).rows[0].result;
    });
    const claim = (task, mode = 'scheduled') => call('claim_worker_run', [scope, task, mode]);
    const sql = (uid, statement, args) => asAuthenticated(db, uid, (tx) => tx.query(statement, args));
    const configure = "select public.configure_worker_schedule($1, 'research', $2, $3)";
    await assert.rejects(sql(workspaceB.user_id, configure, [scope, 300, true]), { code: '42501' });
    await assert.rejects(sql(workspaceA.user_id, configure, [scope, 1, true]), { code: '23514' });
    await assert.rejects(sql(workspaceA.user_id, 'select lease_token from public.worker_schedules', []), { code: '42501' });
    assert.equal((await sql(workspaceB.user_id, 'select worker_kind from public.worker_schedules where workspace_id = $1', [scope])).rows.length, 0);
    const contenders = await Promise.all([claim('research'), claim('research', 'manual')]);
    assert.deepEqual(contenders.map(({ state }) => state).sort(), ['busy', 'claimed']);
    const first = contenders.find(({ state }) => state === 'claimed');
    await db.query("update public.worker_schedules set lease_until = now() - interval '1 second' where workspace_id = $1 and worker_kind = 'research'", [scope]);
    const waiting = await claim('research');
    assert.equal(waiting.state, 'waiting');
    const get = async () => (await db.query("select * from public.worker_schedules where workspace_id = $1 and worker_kind = 'research'", [scope])).rows[0];
    assert.equal((await get()).last_failure_code, 'lease_expired');
    await db.query("update public.worker_schedules set next_run_at = now() - interval '1 second' where workspace_id = $1 and worker_kind = 'research'", [scope]);
    const second = await claim('research');
    assert.notEqual(second.token, first.token);
    await assert.rejects(call('finish_worker_run', [scope, 'research', first.token, 'completed']), { code: '40001' });
    await call('finish_worker_run', [scope, 'research', second.token, 'failed', 'worker_failed']);
    const failed = await get();
    assert.equal(failed.consecutive_failures, 2);
    assert.equal((new Date(failed.next_run_at) - new Date(failed.last_finished_at)) / 1000, 1200);
    await sql(workspaceA.user_id, configure, [scope, 600, false]);
    assert.equal((await claim('research')).state, 'disabled');
    const manual = await claim('research', 'manual');
    assert.equal(manual.state, 'claimed');
    const before = (await get()).next_run_at;
    await call('finish_worker_run', [scope, 'research', manual.token, 'idle']);
    assert.deepEqual((await get()).next_run_at, before);

    await db.query('update public.workspaces set emergency_kill_switch = true where id = $1', [scope]);
    assert.equal((await claim('discovery')).state, 'paused');
    const delivery = await claim('delivery');
    assert.equal(delivery.action, 'reconcile');
    const recovery = await call('reconcile_scheduled_delivery', [scope]);
    assert.deepEqual(recovery, { state: 'reconciled', recovered: 0, liveDispatch: false });
    await call('finish_worker_run', [scope, 'delivery', delivery.token, 'reconciled']);
    await db.query('update public.workspaces set emergency_kill_switch = false where id = $1', [scope]);

    const { rows: [campaign] } = await db.query("select * from public.campaigns where workspace_id = $1 limit 1", [scope]);
    await db.query("update public.discovery_jobs set status = 'completed' where workspace_id = $1", [scope]);
    // The earlier fixture can be deleted here so its same-day activity doesn't consume the schedule slot.
    await db.query('delete from public.discovery_jobs where workspace_id = $1 and campaign_id = $2', [scope, campaign.id]);
    await db.query("update public.icp_profiles set filters_json = filters_json || '{\"countries\":[\"United Kingdom\",\"India\"]}' where id = $1", [campaign.icp_id]);
    await db.query("update public.data_sources set quota_limit = null where workspace_id = $1 and provider_key = 'companies_house'", [scope]);
    assert.equal((await call('seed_scheduled_discovery', [scope])).state, 'queued');
    assert.equal((await call('seed_scheduled_discovery', [scope])).state, 'idle');
    const { rows: [job] } = await db.query("select trigger_type, config_snapshot_json from public.discovery_jobs where workspace_id = $1 and campaign_id = $2", [scope, campaign.id]);
    assert.equal(job.trigger_type, 'scheduled');
    assert.deepEqual(job.config_snapshot_json.countries, ['United Kingdom']);
  });

  await t.test('workflow review queues only cleared Stage A leads and rolls back Stage B when dispatch is blocked', async () => {
    const scope = workspaceA.workspace_id;
    const founder = workspaceA.user_id;
    const sender = 'sender@workflow.example.test';
    function scoped(sql, args, actor = founder) {
      return asAuthenticated(db, actor, (tx) => tx.query(sql, args));
    }
    async function review(action, items, actor = founder) {
      return (await scoped('select public.review_workflow_items($1,$2,$3,$4) as result',
        [scope, action, JSON.stringify(items), sender], actor)).rows[0].result;
    }
    const makeLead = async (name) => {
      const { rows: [lead] } = await db.query(`insert into public.leads (workspace_id,campaign_id,company_name,country)
        values ($1,$2,$3,'United Kingdom') returning id`, [scope, workspaceA.campaign_id, name]);
      await db.query(`insert into public.company_research (workspace_id,lead_id,summary,pain_points,tech_stack_signals,
        buying_triggers,recommended_angle,target_personas,opportunity_score,confidence_score,provider,model,source_urls,raw_evidence_json,
        service_fit_score,qualification_status)
        values ($1,$2,'Registry evidence','{}','{}','{}','Ask about fit','{}',85,80,'gemini','fixture',array[$3],$4,80,'qualified')`,
      [scope, lead.id, 'https://workflow.example.test/about', { sources: [{ id: 'source', url: 'https://workflow.example.test/about' }] }]);
      return lead;
    };
    const cleared = await makeLead('Cleared workflow fixture');
    const pending = await makeLead('Pending workflow fixture');
    const rejected = await makeLead('Rejected workflow fixture');
    const { rows: [contact] } = await db.query(`insert into public.lead_contacts (workspace_id,lead_id,email,source_ref)
      values ($1,$2,'office@workflow.example.test','https://workflow.example.test/contact') returning id`, [scope, cleared.id]);
    await scoped("select public.review_outreach_recipient($1,$2,'corporate','legitimate_interests','Evidence fixture')", [scope, contact.id]);
    await assert.rejects(review('approve_lead', [cleared], workspaceB.user_id), { code: '42501' });
    assert.equal((await review('reject_lead', [rejected]))[0].ok, true);
    const decisions = await review('approve_lead', [cleared, pending, { id: workspaceB.lead_id }]);
    assert.equal(decisions[0].detail.draftQueued, true);
    assert.equal(decisions[1].detail.draftQueued, false);
    assert.equal(decisions[2].ok, false);
    const { rows: [draft] } = await scoped(`insert into public.email_drafts_and_queue
      (workspace_id,lead_id,contact_id,sender_email,recipient_email,subject,body)
      values ($1,$2,$3,$4,'office@workflow.example.test','Workflow fixture','Message fixture') returning id,content_hash`,
    [scope, cleared.id, contact.id, sender]);
    const snapshot = { id: draft.id, snapshotHash: draft.content_hash };
    assert.equal((await review('approve_and_queue', [{ ...snapshot, snapshotHash: 'a'.repeat(64) }]))[0].ok, false);
    await db.query('update public.workspaces set daily_send_cap = 0 where id = $1', [scope]);
    assert.equal((await review('approve_and_queue', [snapshot]))[0].ok, false);
    assert.equal((await db.query("select id from public.approval_records where draft_id = $1 and decision = 'approved'", [draft.id])).rows.length, 0);
    assert.equal((await review('reject_draft', [snapshot]))[0].ok, true);
    await assert.rejects(scoped("select public.record_pipeline_approval($1,$2,'email_approval',$3,$4)",
      [scope, cleared.id, draft.id, draft.content_hash]), { code: '23514' });
    const edited = (await scoped("update public.email_drafts_and_queue set body = 'Reviewed revision' where id = $1 returning content_hash",
      [draft.id])).rows[0];
    await db.query('update public.workspaces set daily_send_cap = 20 where id = $1', [scope]);
    assert.equal((await review('approve_and_queue', [{ ...snapshot, snapshotHash: edited.content_hash }]))[0].ok, true);
    assert.equal((await db.query('select status from public.email_drafts_and_queue where id = $1', [draft.id])).rows[0].status, 'queued');
    assert.equal((await db.query('select id from public.outbound_deliveries where draft_id = $1', [draft.id])).rows.length, 0);
  });

  await t.test('research saves public contact provenance as blocked and never confirms a mailbox', async () => {
    const scope = workspaceB.workspace_id;
    const website = 'https://workflow-contact.example.test';
    const { rows: [lead] } = await db.query(`insert into public.leads (workspace_id,campaign_id,company_name,country)
      values ($1,$2,'Workflow contact fixture','United Kingdom') returning id`, [scope, workspaceB.campaign_id]);
    await db.query(`insert into public.lead_source_records (workspace_id,lead_id,provider_key,external_id,metadata_json)
      values ($1,$2,'companies_house','00160000','{"sicCodes":["62012"]}')`, [scope, lead.id]);
    await db.query(`update public.ai_provider_quotas set requests_limit = 100, resets_at = now() + interval '1 day'
      where workspace_id = $1 and provider = 'gemini'`, [scope]);
    await asAuthenticated(db, workspaceB.user_id, (tx) => tx.query('select public.enqueue_research_job($1,$2)', [scope, lead.id]));
    await db.transaction(async (tx) => {
      await tx.exec('set local role service_role');
      const { rows: [{ result: job }] } = await tx.query('select public.claim_research_work($1) as result', [scope]);
      assert.equal(job.leadId, lead.id);
      const lease = [scope, job.jobId, job.leaseToken];
      const { rows: [quota] } = await tx.query("select public.reserve_research_quota($1,$2,$3,'gemini',200) as result", lease);
      assert.equal(quota.result.state, 'reserved');
      const result = { summary: 'Fixture', painPoints: [], techStackSignals: [], buyingTriggers: [], recommendedAngle: 'Fixture',
        targetPersonas: [], opportunityScore: 80, confidenceScore: 70, serviceFitScore: 75 };
      const evidence = { coverage: 'website_and_registry', sources: [{ url: website }], workflow: { website, contacts: [
        { email: 'hello@workflow-contact.example.test', source: `${website}/contact` },
        { name: 'Jane Fixture', designation: 'Director', source: `${website}/team` },
        { email: 'personal@gmail.com', source: `${website}/contact` },
      ] } };
      assert.equal((await tx.query("select public.persist_research_result($1,$2,$3,'gemini','fixture',$4,$5) as result",
        [...lease, result, evidence])).rows[0].result.state, 'completed');
    });
    const { rows: contacts } = await db.query('select email, source_ref, mailbox_confirmed from public.lead_contacts where lead_id = $1', [lead.id]);
    assert.equal(contacts.length, 2);
    assert.ok(contacts.every((contact) => contact.mailbox_confirmed === false && contact.source_ref.startsWith(website)));
    const { rows: [review] } = await db.query('select subscriber_type,basis,reviewed_by from public.outreach_recipient_reviews where lead_id = $1', [lead.id]);
    assert.deepEqual(review, { subscriber_type: 'unknown', basis: 'blocked', reviewed_by: null });
    assert.equal((await db.query('select legal_eligibility from public.leads where id = $1', [lead.id])).rows[0].legal_eligibility, 'Unknown');
  });

  await t.test('enriched research stores provenance and MX separately while recipients stay blocked', async () => {
    const { workspace_id: scope, campaign_id: campaign, user_id: actor } = workspaceB;
    const site = 'https://enrichment.example.test';
    const { rows: [lead] } = await db.query(`insert into public.leads (workspace_id,campaign_id,company_name,country)
      values ($1,$2,'Enrichment fixture','United Kingdom') returning id`, [scope, campaign]);
    await db.query(`insert into public.lead_source_records (workspace_id,lead_id,provider_key,external_id)
      values ($1,$2,'companies_house','00180001')`, [scope, lead.id]);
    const provenance = {
      source: `${site}/contact-us`, excerpt: 'mailto:jane.fixture@enrichment.example.test',
      retrievedAt: '2026-12-04T06:00:00.000Z', contactCategory: 'named_professional', verificationStatus: 'public_source_unverified',
    };
    const named = { ...provenance, name: 'Jane Fixture', designation: 'Director', email: 'jane.fixture@enrichment.example.test' };
    const domainMail = { domain: 'enrichment.example.test', checkedAt: '2026-12-04T06:00:01.000Z',
      mxStatus: 'available', mailboxExistenceVerified: false };
    const grounding = { claims: [{ kind: 'summary', evidenceId: 'website-1', quote: 'Fixture' }], missingEvidence: ['Missing fixture'] };
    const evidence = { coverage: 'website_and_registry', sources: [{ url: site }], domainMail, grounding, workflow: { website: site, contacts: [
      named,
      { ...provenance, contactCategory: 'generic_business', email: 'studio@enrichment.example.test', excerpt: 'studio@enrichment.example.test' },
      { ...provenance, source: `${site}/team`, excerpt: 'Taylor Fixture, CTO', name: 'Taylor Fixture', designation: 'CTO' },
      { ...named, email: 'privacy@enrichment.example.test' },
      { ...named, email: 'legal@enrichment.example.test' },
      { ...named, email: 'jane.fixture@other.example.test' },
      { ...named, email: 'unrelated@enrichment.example.test', source: `${site}.evil.com/contact` },
    ] } };
    const result = { summary: 'Fixture', painPoints: [], techStackSignals: [], buyingTriggers: [], recommendedAngle: 'Fixture',
      targetPersonas: [], opportunityScore: 80, confidenceScore: 70, serviceFitScore: 75 };

    async function persist(expectedContacts) {
      await asAuthenticated(db, actor, (tx) => tx.query('select public.enqueue_research_job($1,$2)', [scope, lead.id]));
      await db.transaction(async (tx) => {
        await tx.exec('set local role service_role');
        const { rows: [{ result: job }] } = await tx.query('select public.claim_research_work($1) as result', [scope]);
        assert.equal(job.leadId, lead.id);
        const lease = [scope, job.jobId, job.leaseToken];
        await tx.query("select public.reserve_research_quota($1,$2,$3,'gemini',200)", lease);
        const { rows: [{ result: saved }] } = await tx.query(
          "select public.persist_research_result($1,$2,$3,'gemini','fixture',$4,$5) as result", [...lease, result, evidence]);
        assert.equal(saved.state, 'completed');
        assert.equal(saved.persistedContacts, expectedContacts);
      });
    }
    await persist(3);
    await persist(0);

    const { rows: contacts } = await db.query(`select email,full_name,source_ref,verification_status,mailbox_confirmed,mx_valid,mx_status,mx_checked_at,
      public_source_evidence from public.lead_contacts where lead_id = $1 order by email`, [lead.id]);
    assert.deepEqual(contacts.map(({ email }) => email), ['jane.fixture@enrichment.example.test', 'studio@enrichment.example.test', null]);
    assert.deepEqual(contacts[0], { email: named.email, full_name: named.name, source_ref: provenance.source,
      verification_status: provenance.verificationStatus, mailbox_confirmed: false, mx_valid: null,
      mx_status: 'available', mx_checked_at: new Date(domainMail.checkedAt), public_source_evidence: provenance });
    assert.equal(contacts[2].full_name, 'Taylor Fixture');
    assert.equal(contacts[2].mx_status, 'unverified');
    assert.equal(contacts[2].mx_checked_at, null);
    const { rows: [{ raw_evidence_json: savedEvidence }] } = await db.query('select raw_evidence_json from public.company_research where lead_id = $1', [lead.id]);
    assert.deepEqual(savedEvidence.domainMail, domainMail);
    assert.deepEqual(savedEvidence.grounding, grounding);
    const { rows: reviews } = await db.query('select basis,reviewed_by from public.outreach_recipient_reviews where lead_id = $1', [lead.id]);
    assert.deepEqual(reviews, [{ basis: 'blocked', reviewed_by: null }, { basis: 'blocked', reviewed_by: null }]);
    assert.equal((await db.query('select legal_eligibility from public.leads where id = $1', [lead.id])).rows[0].legal_eligibility, 'Unknown');
  });

  await t.test('pipeline hands off discovery, parks missing evidence, and wakes drafting only after human clearance', async () => {
    const { workspace_id: scope, campaign_id: campaign, user_id: actor } = workspaceB;
    const site = 'https://pipeline.example.test';
    await db.query("update public.campaigns set status = 'Active' where id = $1", [campaign]);
    await db.query(`update public.worker_schedules set last_outcome = 'idle', enabled = true, next_run_at = now() + interval '1 hour'
      where workspace_id = $1 and worker_kind in ('research', 'draft')`, [scope]);
    const service = async (sql, args) => db.transaction(async (tx) => {
      await tx.exec('set local role service_role');
      return (await tx.query(sql, args)).rows[0].result;
    });
    async function newLead(label, website) {
      return (await db.query(`insert into public.leads (workspace_id,campaign_id,company_name,country,website_url)
        values ($1,$2,$3,'United Kingdom',$4) returning id`, [scope, campaign, label, website])).rows[0].id;
    }
    async function due(task) {
      return (await db.query('select next_run_at <= now() as due from public.worker_schedules where workspace_id = $1 and worker_kind = $2',
        [scope, task])).rows[0].due;
    }
    const pending = await newLead('Insufficient evidence fixture', 'https://unproven.example.test');
    await asAuthenticated(db, actor, (tx) => tx.query('select public.enqueue_research_job($1,$2)', [scope, pending]));
    const qualified = await newLead('Qualified named contact fixture', null);
    assert.equal(await due('research'), false);
    await db.query("insert into public.lead_source_records (workspace_id,lead_id,provider_key,external_id) values ($1,$2,'companies_house','00200001')",
      [scope, qualified]);
    assert.equal(await due('research'), true);
    const first = await service('select public.claim_research_work($1) as result', [scope]);
    assert.equal(first.leadId, pending);
    assert.deepEqual(await service('select public.finish_research_without_evidence($1,$2,$3) as result',
      [scope, first.jobId, first.leaseToken]), { state: 'completed', routing: 'needs_review' });
    assert.equal((await db.query('select pipeline_stage from public.leads where id = $1', [pending])).rows[0].pipeline_stage, 'Contact Pending');
    assert.equal((await db.query('select count(*)::int as count from public.company_research where lead_id = $1', [pending])).rows[0].count, 0);
    const second = await service('select public.claim_research_work($1) as result', [scope]);
    assert.equal(second.leadId, qualified);
    const lease = [scope, second.jobId, second.leaseToken];
    assert.equal((await service("select public.reserve_research_quota($1,$2,$3,'gemini',200) as result", lease)).state, 'reserved');
    const result = { summary: 'Public website mentions software.', painPoints: [], techStackSignals: [], buyingTriggers: [],
      recommendedAngle: 'Review possible fit', targetPersonas: [], opportunityScore: 85, confidenceScore: 85, serviceFitScore: 85 };
    const evidence = { coverage: 'website_and_registry',
      sources: [{ id: 'website-1', kind: 'website', url: `${site}/services`, excerpt: result.summary }],
      grounding: { claims: [{ evidenceId: 'website-1', quote: result.summary }], missingEvidence: [] }, workflow: {
        website: site, contacts: [{ name: 'Jane Fixture', email: 'jane.fixture@pipeline.example.test',
          source: `${site}/contact`, excerpt: 'jane.fixture@pipeline.example.test', retrievedAt: '2026-12-04T06:00:00.000Z',
          contactCategory: 'named_professional', verificationStatus: 'public_source_unverified' }],
      } };
    assert.equal((await service("select public.persist_research_result($1,$2,$3,'gemini','fixture',$4,$5) as result",
      [...lease, result, evidence])).routing, 'qualified');
    assert.equal((await db.query('select pipeline_stage from public.leads where id = $1', [qualified])).rows[0].pipeline_stage, 'Researched');
    assert.equal((await db.query("select count(*)::int as count from public.audit_logs where entity_id = $1 and action = 'research_worker.routed'",
      [qualified])).rows[0].count, 1);
    const { rows: [contact] } = await db.query('select id from public.lead_contacts where lead_id = $1', [qualified]);
    const sender = 'sender@pipeline.example.test';
    const approved = await asAuthenticated(db, actor, (tx) =>
      tx.query('select public.approve_workflow_lead($1,$2,$3) as result', [scope, qualified, sender]));
    assert.equal(approved.rows[0].result.draftQueued, false);
    assert.equal(await due('draft'), false);
    const cleared = await asAuthenticated(db, actor, (tx) =>
      tx.query("select public.review_workflow_recipient($1,$2,'corporate','legitimate_interests','Documented assessment',$3) as result",
        [scope, contact.id, sender]));
    assert.equal(cleared.rows[0].result.draftQueued, true);
    assert.equal(await due('draft'), true);
    assert.equal((await db.query('select status from public.outreach_draft_jobs where lead_id = $1', [qualified])).rows[0].status, 'queued');
    assert.equal((await db.query('select count(*)::int as count from public.outbound_deliveries where lead_id = $1', [qualified])).rows[0].count, 0);

    await db.query(`update public.worker_schedules set last_outcome = 'deferred', next_run_at = now() + interval '1 hour'
      where workspace_id = $1 and worker_kind = 'research'`, [scope]);
    const mismatch = await newLead('Documented industry mismatch fixture', null);
    await db.query("insert into public.lead_source_records (workspace_id,lead_id,provider_key,external_id) values ($1,$2,'companies_house','00200002')",
      [scope, mismatch]);
    assert.equal(await due('research'), false);
    const third = await service('select public.claim_research_work($1) as result', [scope]);
    assert.equal(third.leadId, mismatch);
    const mismatchLease = [scope, third.jobId, third.leaseToken];
    assert.equal((await service("select public.reserve_research_quota($1,$2,$3,'gemini',200) as result", mismatchLease)).state, 'reserved');
    const registryOnly = { coverage: 'registry_only', grounding: { claims: [] },
      sources: [{ id: 'registry-1', kind: 'registry', url: 'https://find-and-update.company-information.service.gov.uk/company/00200002' }],
      registry: [{ external_id: '00200002', source_url: 'https://find-and-update.company-information.service.gov.uk/company/00200002/officers',
        metadata_json: { officers: [{ name: 'Fixture Director', officer_role: 'director' }] } }],
      workflow: { contacts: [], industryMatch: false } };
    assert.equal((await service("select public.persist_research_result($1,$2,$3,'gemini','fixture',$4,$5) as result",
      [...mismatchLease, result, registryOnly])).routing, 'below_threshold');
    const { rows: [officerOnly] } = await db.query(`
      select r.raw_evidence_json->'registry' as officers, l.pipeline_stage, l.legal_eligibility,
        (select count(*)::int from public.lead_contacts c where c.lead_id = l.id) as contacts
      from public.leads l join public.company_research r on r.lead_id = l.id where l.id = $1`, [mismatch]);
    assert.deepEqual(officerOnly, { officers: registryOnly.registry, pipeline_stage: 'Contact Pending', legal_eligibility: 'Unknown', contacts: 0 });
  });

  await t.test('website lookup isolates company caches and shares a fenced search budget', async () => {
    async function makeLease(workspace) {
      const { workspace_id: scope, campaign_id: campaign } = workspace;
      const { rows: [lead] } = await db.query(`insert into public.leads (workspace_id,campaign_id,company_name,country)
        values ($1,$2,'Website cache fixture','United Kingdom') returning id`, [scope, campaign]);
      await db.query(`insert into public.lead_source_records (workspace_id,lead_id,provider_key,external_id)
        values ($1,$2,'companies_house','00170001')`, [scope, lead.id]);
      const { rows: [job] } = await db.query(`insert into public.research_jobs (workspace_id,lead_id,status,lease_token,lease_expires_at)
        values ($1,$2,'running',gen_random_uuid(),now() + interval '2 minutes') returning id,lease_token`, [scope, lead.id]);
      return [scope, job.id, job.lease_token];
    }
    const a = await makeLease(workspaceA);
    const b = await makeLease(workspaceB);
    const sql = 'select public.research_website_lookup($1,$2,$3,$4,$5,$6,$7) as result';
    const call = async (lease, operation, website = null, searched = false, retry = null) => db.transaction(async (tx) => {
      await tx.exec('set local role service_role');
      return (await tx.query(sql, [...lease, operation, website, searched, retry])).rows[0].result;
    });

    await assert.rejects(asAuthenticated(db, workspaceA.user_id, (tx) =>
      tx.query(sql, [...a, 'read', null, false, null])), { code: '42501' });
    await assert.rejects(call([b[0], ...a.slice(1)], 'read'), { code: '40001' });
    assert.equal((await call(a, 'read')).state, 'miss');
    assert.equal((await call(a, 'reserve')).state, 'reserved');
    await call(a, 'backoff', null, false, 300);
    assert.equal((await call(b, 'reserve')).state, 'deferred');
    await call(a, 'save', 'https://verified.fixture.test', true);
    assert.deepEqual(await call(a, 'read'), { state: 'hit', website: 'https://verified.fixture.test' });
    assert.equal((await call(b, 'read')).state, 'miss');
    await call(b, 'save', null, true);
    assert.equal((await call(b, 'read')).state, 'negative');
    async function diagnosticSave(lease, website, diagnostics) {
      return db.transaction(async (tx) => {
        await tx.exec('set local role service_role');
        await tx.query("select public.research_website_lookup($1,$2,$3,'save',$4,false,null,$5)",
          [...lease, website, diagnostics]);
      });
    }
    const diagnostic = { lookupOutcome: 'fetch_failed', candidateCount: 3, failureDetail: 'page_unavailable', landingPaths: [] };
    await diagnosticSave(b, null, diagnostic);
    assert.deepEqual(await call(b, 'read'), { state: 'negative', website: null, lookupOutcome: 'fetch_failed', landingPaths: [] });
    const readCache = async () => (await db.query(`
      select lookup_outcome,candidate_count,failure_detail,ttl_seconds,
        ceil(extract(epoch from expires_at - clock_timestamp()))::int as remaining
      from kodnexus_private.research_website_cache where workspace_id = $1`, [b[0]])).rows[0];
    const { remaining, ...cachedDiagnostic } = await readCache();
    assert.ok(remaining > 890 && remaining <= 900);
    assert.deepEqual(cachedDiagnostic, {
      lookup_outcome: 'fetch_failed', candidate_count: 3, failure_detail: 'page_unavailable', ttl_seconds: 900,
    });
    await assert.rejects(diagnosticSave(b, null, { ...diagnostic, failureDetail: 'private@example.com' }), { code: '23514' });
    await diagnosticSave(b, null, { ...diagnostic, lookupOutcome: 'identity_mismatch', failureDetail: 'registration_conflict' });
    assert.equal((await readCache()).ttl_seconds, 86400);
    await diagnosticSave(a, 'https://verified.fixture.test', {
      lookupOutcome: 'matched', candidateCount: 1, failureDetail: null, landingPaths: ['/legal'],
    });
    assert.deepEqual(await call(a, 'read'), {
      state: 'hit', website: 'https://verified.fixture.test', lookupOutcome: 'matched', landingPaths: ['/legal'],
    });
    await db.query("update kodnexus_private.research_website_cache set expires_at = now() where workspace_id = $1", [b[0]]);
    assert.equal((await call(b, 'read')).state, 'miss');
    await db.exec("update kodnexus_private.website_search_budget set reserved_searches = 900, next_request_at = '-infinity'");
    assert.equal((await call(b, 'reserve')).state, 'deferred');
    await db.exec("update kodnexus_private.website_search_budget set credit_month = (credit_month - interval '1 month')::date");
    assert.equal((await call(b, 'reserve')).state, 'reserved');
  });

  await t.test('Web-First stamps saved strategy, shares search budget, and skips conflicting domain ownership', async () => {
    const a = workspaceA;
    const b = workspaceB;
    const enqueue = async (workspace, strategy) => {
      const { workspace_id: scope, campaign_id: campaign } = workspace;
      await db.query("update public.discovery_jobs set status = 'completed', lease_token = null, lease_expires_at = null where workspace_id = $1", [scope]);
      await db.query("update public.data_sources set quota_limit = null where workspace_id = $1 and provider_key = 'companies_house'", [scope]);
      await asAuthenticated(db, workspace.user_id, (tx) => tx.query(
        "update public.campaigns set discovery_strategy = $1, web_first_locality = 'Cardiff', status = 'Active' where id = $2", [strategy, campaign]));
      const { rows: [job] } = await asAuthenticated(db, workspace.user_id, (tx) => tx.query(
        "insert into public.discovery_jobs (workspace_id,campaign_id,trigger_type,config_snapshot_json) values ($1,$2,'manual'," +
        " (select jsonb_build_object('icpId',icp_id,'offeringId',offering_id,'excludeIndiaDefault',true,'excludeIndia',true," +
        " 'countries',jsonb_build_array('United Kingdom'),'discoveryStrategy','registry_first','usableSources'," +
        " jsonb_build_array(jsonb_build_object('providerKey','companies_house','countries',jsonb_build_array('United Kingdom'))))" +
        " from public.campaigns where id = $2)) returning id,config_snapshot_json", [scope, campaign]));
      assert.equal(job.config_snapshot_json.discoveryStrategy, strategy);
      return job;
    };
    const rpc = (name, args) => db.transaction(async (tx) => {
      await tx.exec('set local role service_role');
      const placeholders = args.map((_, index) => '$' + (index + 1)).join(',');
      return (await tx.query('select public.' + name + '(' + placeholders + ') as result', args)).rows[0].result;
    });
    const { rows: [owner] } = await db.query("insert into public.leads (workspace_id,campaign_id,company_name,website_url,normalized_domain,country)" +
      " values ($1,$2,'Existing domain owner','https://existing-web-first.test','existing-web-first.test','United Kingdom') returning id",
      [a.workspace_id, a.campaign_id]);
    await db.query("insert into public.lead_source_records (workspace_id,lead_id,provider_key,external_id) values ($1,$2,'companies_house','00220000')",
      [a.workspace_id, owner.id]);
    await enqueue(a, 'web_first');
    await enqueue(b, 'web_first');
    await db.exec("update kodnexus_private.website_search_budget set reserved_searches = 899, next_request_at = '-infinity'");
    const claim = await rpc('claim_discovery_work', [a.workspace_id]);
    assert.equal(claim.snapshot.discoveryStrategy, 'web_first');
    assert.equal(claim.snapshot.webFirstLocality, 'Cardiff');
    const lease = [a.workspace_id, claim.jobId, claim.leaseToken, claim.revision];
    const reserveSql = 'select public.reserve_web_first_search($1,$2,$3,$4)';
    await assert.rejects(asAuthenticated(db, a.user_id, (tx) => tx.query(reserveSql, lease)), { code: '42501' });
    await assert.rejects(rpc('reserve_web_first_search', [b.workspace_id, ...lease.slice(1)]), { code: '40001' });
    const reservation = await rpc('reserve_web_first_search', lease);
    assert.equal(reservation.state, 'reserved');
    lease[3] = reservation.revision;
    await assert.rejects(rpc('reserve_web_first_search', lease), { code: '23514' });

    const otherClaim = await rpc('claim_discovery_work', [b.workspace_id]);
    assert.equal((await rpc('reserve_web_first_search', [b.workspace_id, otherClaim.jobId, otherClaim.leaseToken, otherClaim.revision])).state,
      'queued');
    const key = 'f'.repeat(64);
    for (let i = 0; i < 4; i++) {
      await db.exec("update kodnexus_private.discovery_provider_pacing set next_request_at = '-infinity'");
      assert.equal((await rpc('reserve_web_first_registry_request', [...lease, key])).state, 'reserved');
    }
    const candidate = (externalId, normalizedDomain) => ({
      externalId, normalizedDomain, companyName: 'Verified fixture ' + externalId, websiteUrl: 'https://' + normalizedDomain,
      websiteSourceUrl: 'https://' + normalizedDomain + '/legal', sicCodes: ['62012'],
    });
    const valid = candidate('00220004', 'new-web-first.test');
    await assert.rejects(rpc('persist_discovery_page', [...lease,
      JSON.stringify([{ ...valid, websiteSourceUrl: 'https://another.test/legal' }]), 1, true]), { code: '23514' });
    const saved = await rpc('persist_discovery_page', [...lease, JSON.stringify([
      candidate('00220001', 'shared-web-first.test'), candidate('00220002', 'shared-web-first.test'),
      candidate('00220003', 'existing-web-first.test'), valid,
    ]), 4, true]);
    assert.equal(saved.state, 'completed');
    assert.equal(saved.domainConflicts, 3);
    assert.equal(saved.checkpoint.imported, 1);
    assert.equal(saved.checkpoint.webFirstRegistryRequests, 4);
    const visible = (workspace) => asAuthenticated(db, workspace.user_id, (tx) => tx.query(
      "select provider_key,s.external_id,l.normalized_domain,l.pipeline_stage,l.legal_eligibility from public.lead_source_records s" +
      " join public.leads l on (l.workspace_id,l.id) = (s.workspace_id,s.lead_id) where s.external_id in " +
      " ('00220001','00220002','00220003','00220004') order by provider_key"));
    const { rows } = await visible(a);
    assert.deepEqual(rows.map((row) => row.provider_key), ['companies_house', 'tavily_web_first']);
    assert.ok(rows.every((row) => row.external_id === valid.externalId && row.normalized_domain === valid.normalizedDomain &&
      row.pipeline_stage === 'Contact Pending' && row.legal_eligibility === 'Unknown'));
    assert.equal((await visible(b)).rows.length, 0);
    const { rows: [stored] } = await db.query("select metadata_json->>'webFirstProofUrl' as proof from public.lead_source_records " +
      "where workspace_id = $1 and provider_key = 'companies_house' and external_id = $2", [a.workspace_id, valid.externalId]);
    assert.equal(stored.proof, valid.websiteSourceUrl);
  });

  await t.test('scheduler heartbeat is scoped and service-only', async () => {
    const scope = workspaceA.workspace_id;
    await assert.rejects(asAuthenticated(db, workspaceA.user_id, (tx) =>
      tx.query('select public.record_scheduler_heartbeat($1)', [scope])), { code: '42501' });
    await db.transaction(async (tx) => {
      await tx.exec('set local role service_role');
      assert.ok((await tx.query('select public.record_scheduler_heartbeat($1) as data', [scope])).rows[0].data.lastSeen);
    });
    await asAuthenticated(db, workspaceB.user_id, async (tx) => {
      const { rows } = await tx.query('select scheduler_seen_at from public.worker_schedules where workspace_id = $1', [scope]);
      assert.equal(rows.length, 0);
    });
  });
});
