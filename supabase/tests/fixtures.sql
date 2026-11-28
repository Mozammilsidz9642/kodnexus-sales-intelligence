-- Each workspace owns one row in every application table. IDs are captured by the runner.
create temporary table fixture_ids as
select label, gen_random_uuid() as workspace_id, gen_random_uuid() as user_id,
  gen_random_uuid() as member_id, gen_random_uuid() as profile_id,
  gen_random_uuid() as offering_id, gen_random_uuid() as icp_id,
  gen_random_uuid() as campaign_id, gen_random_uuid() as lead_id,
  gen_random_uuid() as contact_id, gen_random_uuid() as outreach_id
from (values ('a'), ('b')) as workspaces(label);

insert into auth.users (id) select user_id from fixture_ids;
insert into public.workspaces (id, name, slug)
select workspace_id, 'Workspace ' || label, 'workspace-' || label from fixture_ids;
insert into public.workspace_members (id, workspace_id, user_id, email, role, status)
select member_id, workspace_id, user_id, label || '@example.test', 'Founder', 'active' from fixture_ids;
insert into public.audit_logs (workspace_id, actor_user_id, actor_role, action, entity_type)
select workspace_id, user_id, 'Founder', 'fixture.created', 'workspace' from fixture_ids;

insert into public.company_profiles (id, workspace_id, website_url, summary)
select profile_id, workspace_id, 'https://' || label || '.example.test', 'Company fixture' from fixture_ids;
insert into public.company_offerings (id, workspace_id, company_profile_id, name, category, description)
select offering_id, workspace_id, profile_id, 'Offering', 'Services', 'Offering fixture' from fixture_ids;
insert into public.icp_profiles (id, workspace_id, name, min_opportunity_score, min_confidence_score)
select icp_id, workspace_id, 'ICP', 50, 50 from fixture_ids;
insert into public.campaigns (id, workspace_id, icp_id, offering_id, name, discovery_mode, daily_target)
select campaign_id, workspace_id, icp_id, offering_id, 'Campaign', 'Automatic', 10 from fixture_ids;

insert into public.data_sources (workspace_id, provider_key, name, geo_scope)
select workspace_id, 'fixture', 'Source fixture', array['Worldwide'] from fixture_ids;
insert into public.discovery_jobs (workspace_id, campaign_id, trigger_type)
select workspace_id, campaign_id, 'manual' from fixture_ids;
insert into public.leads (id, workspace_id, campaign_id, company_name, normalized_domain)
select lead_id, workspace_id, campaign_id, 'Lead fixture', 'shared.example.test' from fixture_ids;
insert into public.lead_contacts (id, workspace_id, lead_id)
select contact_id, workspace_id, lead_id from fixture_ids;

insert into public.company_research_findings (
  workspace_id, lead_id, provider_used, business_summary, recommended_service_id,
  opportunity_score, service_fit_score, confidence_score, contact_quality_score
)
select workspace_id, lead_id, 'gemini', 'Research fixture', offering_id, 80, 70, 60, 50 from fixture_ids;
insert into public.ai_provider_quotas (workspace_id, provider, window_type)
select workspace_id, 'gemini', 'day' from fixture_ids;

insert into public.lead_notes (workspace_id, lead_id, author_member_id, body)
select workspace_id, lead_id, member_id, 'Note fixture' from fixture_ids;
insert into public.lead_tags (workspace_id, lead_id, tag_label)
select workspace_id, lead_id, 'Fixture' from fixture_ids;
insert into public.lead_activity_events (workspace_id, lead_id, actor_member_id, event_type, description)
select workspace_id, lead_id, member_id, 'test', 'Activity fixture' from fixture_ids;
insert into public.approval_records (
  workspace_id, entity_type, entity_id, stage, decision, snapshot_hash, decided_by_member_id
)
select workspace_id, 'lead', lead_id, 'lead_approval', 'approved', repeat('a', 64), member_id from fixture_ids;

insert into public.suppression_entries (workspace_id, email_or_domain, reason, source)
select workspace_id, 'suppressed.example.test', 'Fixture', 'test' from fixture_ids;
insert into public.email_drafts_and_queue (
  id, workspace_id, lead_id, contact_id, sender_email, recipient_email, subject, body,
  content_hash, approved_snapshot_hash, email_approved, email_approved_by, status, send_key
)
select outreach_id, workspace_id, lead_id, contact_id, 'sender@example.test', 'recipient@example.test',
  'Subject fixture', 'Body fixture', repeat('b', 64), repeat('b', 64), true, user_id, 'queued', 'fixture-send-key'
from fixture_ids;
insert into public.email_replies (workspace_id, lead_id, outreach_id, classification)
select workspace_id, lead_id, outreach_id, 'Other' from fixture_ids;
insert into public.follow_up_tasks (workspace_id, lead_id, title, due_date)
select workspace_id, lead_id, 'Follow-up fixture', date '2030-01-01' from fixture_ids;
insert into public.meetings (workspace_id, lead_id, title, scheduled_at, timezone)
select workspace_id, lead_id, 'Meeting fixture', timestamptz '2030-01-01 12:00:00+00', 'UTC' from fixture_ids;
insert into public.deals (workspace_id, lead_id, client_name, project_title, currency)
select workspace_id, lead_id, 'Client fixture', 'Project fixture', 'USD' from fixture_ids;
