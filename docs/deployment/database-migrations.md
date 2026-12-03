# Supabase Free database readiness

## Migration order

Apply the following files in order. Each file runs in a transaction and is applied once. The migration history makes a CLI push repeatable, while the SQL files themselves contain DDL that cannot safely be replayed. For example, `0014` renames the delivery functions introduced in `0013`, and `0015` replaces the membership audit trigger.

| File | Main change |
| --- | --- |
| [0001_phase1_core_foundation.sql](../../supabase/migrations/0001_phase1_core_foundation.sql) | Workspaces, roles, membership, audit, and RLS |
| [0002_phase2_company_intelligence.sql](../../supabase/migrations/0002_phase2_company_intelligence.sql) | Profiles, offerings, ICPs, and campaigns |
| [0003_phase3_discovery_and_jobs.sql](../../supabase/migrations/0003_phase3_discovery_and_jobs.sql) | Discovery sources, jobs, leads, contacts, and workspace-scoped deduplication |
| [0004_phase4_research_and_quotas.sql](../../supabase/migrations/0004_phase4_research_and_quotas.sql) | Research findings and provider quota tables |
| [0005_phase5_crm_and_approvals.sql](../../supabase/migrations/0005_phase5_crm_and_approvals.sql) | CRM collaboration and approval records |
| [0006_phase6_outreach_and_sales.sql](../../supabase/migrations/0006_phase6_outreach_and_sales.sql) | Suppression, queue, replies, follow-ups, meetings, and deals |
| [0007_workspace_onboarding.sql](../../supabase/migrations/0007_workspace_onboarding.sql) | Atomic workspace and Founder provisioning |
| [0008_live_workspace_audit.sql](../../supabase/migrations/0008_live_workspace_audit.sql) | Audited workspace and company writes |
| [0009_live_pipeline_persistence.sql](../../supabase/migrations/0009_live_pipeline_persistence.sql) | Pipeline approvals and dispatch guards |
| [0010_discovery_worker_leases.sql](../../supabase/migrations/0010_discovery_worker_leases.sql) | Discovery leases, checkpoints, and source provenance |
| [0011_ai_research_worker.sql](../../supabase/migrations/0011_ai_research_worker.sql) | Research jobs, evidence, and quota reservation |
| [0012_outreach_drafting_guardrails.sql](../../supabase/migrations/0012_outreach_drafting_guardrails.sql) | Recipient review, drafting jobs, and approval checks |
| [0013_email_delivery_and_suppression.sql](../../supabase/migrations/0013_email_delivery_and_suppression.sql) | Delivery claims, UTC limits, inbound receipts, and automatic suppression |
| [0014_worker_scheduler.sql](../../supabase/migrations/0014_worker_scheduler.sql) | Scheduler leases, Resend pacing, and reconciliation-only scheduled delivery |
| [0015_team_invitation_otp.sql](../../supabase/migrations/0015_team_invitation_otp.sql) | Verified-email invitation activation and membership revocation audits |

## Check the existing hosted project

1. Confirm the project reference in the Supabase dashboard matches the URL configured for the Render API and local worker. Use a local disposable checkout at the intended deployment revision for the CLI steps. The repo has no tracked `supabase/config.toml`; run `init` in that copy if the file is absent. Keep any database password in the CLI prompt or your local secret store.
2. Run the history and dry-run commands below. On an empty project the apply list should be `0001` through `0015`. On an existing project it should contain only genuinely unapplied migrations in that same order. Compare the existing schema before accepting a dry-run that proposes versions previously applied in the SQL Editor. [Supabase CLI reference](https://supabase.com/docs/reference/cli/introduction)

```sh
npx --yes supabase@2 init
npx --yes supabase@2 login
npx --yes supabase@2 link --project-ref YOUR_PROJECT_REF
npx --yes supabase@2 migration list --linked
npx --yes supabase@2 db push --linked --dry-run
```

3. If a file was previously applied manually, confirm that its resulting schema, grants, and triggers match this repository before recording its version. For a confirmed missing history entry, run `npx --yes supabase@2 migration repair VERSION --status applied --linked`, substituting the exact version such as `0015`. Repair adjusts history only. Investigate partially applied files, mismatched grants, or remote-only versions before making changes. [Supabase migration history and repair](https://supabase.com/docs/guides/deployment/database-migrations)
4. Once the target and migration history agree, apply the pending files with `npx --yes supabase@2 db push --linked`, then repeat `migration list --linked` and `db push --linked --dry-run`. Expect matching versions through `0015` and no pending migrations. For a manual SQL Editor apply, run only the verified missing SQL files in order and reconcile the history afterwards.

The hosted project already supplies the Auth schema and database roles. [Local bootstrap and fixtures](../../supabase/tests) are test data for disposable PostgreSQL and should stay local.

You can also inspect migration history in the SQL Editor. If the first query returns null, there is no CLI history table yet. Run the second query only when the table exists. An absent entry can still correspond to SQL applied manually.

```sql
select to_regclass('supabase_migrations.schema_migrations') as history_table;
select version from supabase_migrations.schema_migrations order by version;
```

## Read-only catalog checks

In the hosted SQL Editor, verify the RLS flags, the membership audit trigger, and RPC grants. The checks below read the catalogs without calling any application RPC.

```sql
select c.relname as table_name, c.relrowsecurity as rls_enabled
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relname in (
  'workspaces', 'workspace_members', 'audit_logs', 'email_drafts_and_queue',
  'suppression_entries', 'outbound_deliveries', 'outreach_daily_delivery_counts',
  'outreach_inbound_events', 'worker_schedules'
)
order by c.relname;

select t.tgname, t.tgenabled, t.tgfoid::regprocedure as handler
from pg_trigger t
where t.tgrelid = 'public.workspace_members'::regclass
  and t.tgname = 'audit_workspace_members' and not t.tgisinternal;

with expected(signature, result_type, authenticated_execute, service_execute) as (
  values
    ('public.claim_email_delivery(uuid,text,text)', 'jsonb', false, true),
    ('public.begin_email_delivery(uuid,uuid,uuid)', 'jsonb', false, true),
    ('public.finish_email_delivery(uuid,uuid,uuid,text,text,text)', 'jsonb', false, true),
    ('public.record_outreach_inbound(uuid,uuid,text,text,text)', 'jsonb', true, false),
    ('public.ingest_outreach_webhook(text,text,text,text,text,text,text)', 'jsonb', false, true),
    ('public.claim_email_delivery_v13(uuid,text,text)', 'jsonb', false, false),
    ('public.begin_email_delivery_v13(uuid,uuid,uuid)', 'jsonb', false, false),
    ('public.defer_resend_delivery(uuid,uuid,uuid,integer)', 'jsonb', false, true),
    ('public.configure_worker_schedule(uuid,text,integer,boolean)', 'boolean', true, false),
    ('public.claim_worker_run(uuid,text,text)', 'jsonb', false, true),
    ('public.renew_worker_run(uuid,text,uuid)', 'jsonb', false, true),
    ('public.finish_worker_run(uuid,text,uuid,text,text)', 'boolean', false, true),
    ('public.seed_scheduled_discovery(uuid)', 'jsonb', false, true),
    ('public.reconcile_scheduled_delivery(uuid)', 'jsonb', false, true),
    ('public.accept_workspace_invitations(uuid)', 'boolean', false, true)
)
select e.signature, pg_get_function_arguments(p.oid) as arguments,
       pg_get_function_result(p.oid) as result,
       coalesce(
         p.prosecdef and pg_get_function_result(p.oid) = e.result_type
         and not has_function_privilege('anon', p.oid, 'EXECUTE')
         and has_function_privilege('authenticated', p.oid, 'EXECUTE') = e.authenticated_execute
         and has_function_privilege('service_role', p.oid, 'EXECUTE') = e.service_execute, false
       ) as matches_migration
from expected e
left join pg_proc p on p.oid = to_regprocedure(e.signature)
order by e.signature;
```

Expect nine RLS-enabled tables, an enabled `audit_workspace_members` trigger calling `kodnexus_private.audit_workspace_membership()`, and every RPC row marked `matches_migration`. The old `*_v13` functions remain for internal wrapper calls, with execute revoked for the API roles. A name visible in a privileged REST schema listing does not establish its execute grants.

## Verify with internal test users

- Confirm the local suite passes using [Supabase test instructions](../../supabase/tests/README.md). For hosted testing, follow the [Auth Site URL, email templates, and SMTP checklist](hosted-auth.md). Turn on **Confirm email** if the project's Auth settings report `mailer_autoconfirm: true`. Use disposable test users to verify cross-workspace isolation, invite activation, membership audit entries, and access loss after deactivation without refreshing the original session.
- Check worker schedule visibility from an authenticated test workspace and keep the worker in dry-run mode during deployment verification. Scheduled delivery reconciles attempts and does not send email. Keep automatic live cold outreach disabled.
