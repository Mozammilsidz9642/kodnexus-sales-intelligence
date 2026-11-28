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

test('Supabase database migrations 0001–0008', async (t) => {
  const db = new PGlite('memory://');
  t.after(() => db.close());

  await applySql(db, 'bootstrap.sql');
  for (const migration of migrations) {
    await applySql(db, `../migrations/${migration}`);
  }
  await applySql(db, 'fixtures.sql');
  const { rows: [workspaceA, workspaceB] } = await db.query('select * from fixture_ids order by label');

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
        [workspaceB[foreignId], workspaceA.workspace_id]), { code: '23503' });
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

  await t.test('a dispatch key is unique within each workspace', async () => {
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
    `, [workspaceA.outreach_id]), { code: '23505' });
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
});
