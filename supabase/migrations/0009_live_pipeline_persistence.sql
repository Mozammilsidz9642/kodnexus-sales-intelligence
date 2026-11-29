begin;

-- Operators can maintain findings and contacts without changing trusted verification or quota counters.
grant insert (workspace_id, lead_id, provider_used, business_summary, detected_gaps_json,
  recommended_service_id, opportunity_score, service_fit_score, confidence_score, contact_quality_score, evidence_json),
  update (provider_used, business_summary, detected_gaps_json, recommended_service_id,
  opportunity_score, service_fit_score, confidence_score, contact_quality_score, evidence_json)
  on public.company_research_findings to authenticated;
create policy findings_manage_operators on public.company_research_findings for all to authenticated
  using (kodnexus_private.current_workspace_role(workspace_id) in ('Founder', 'Admin', 'Business Developer', 'Researcher'))
  with check (kodnexus_private.current_workspace_role(workspace_id) in ('Founder', 'Admin', 'Business Developer', 'Researcher'));

grant insert (workspace_id, provider, window_type, requests_limit), update (requests_limit)
  on public.ai_provider_quotas to authenticated;
create policy quotas_manage_limits on public.ai_provider_quotas for all to authenticated
  using (kodnexus_private.current_workspace_role(workspace_id) in ('Founder', 'Admin'))
  with check (kodnexus_private.current_workspace_role(workspace_id) in ('Founder', 'Admin'));

grant insert (workspace_id, email_or_domain, reason, source), delete on public.suppression_entries to authenticated;
create policy suppression_manage_sales on public.suppression_entries for all to authenticated
  using (kodnexus_private.current_workspace_role(workspace_id) in ('Founder', 'Admin', 'Business Developer'))
  with check (kodnexus_private.current_workspace_role(workspace_id) in ('Founder', 'Admin', 'Business Developer'));

grant insert (workspace_id, lead_id, contact_id, sender_email, recipient_email, subject, body, scheduled_for),
  update (sender_email, recipient_email, subject, body, scheduled_for)
  on public.email_drafts_and_queue to authenticated;
create policy email_draft_create_sales on public.email_drafts_and_queue for insert to authenticated
  with check (kodnexus_private.current_workspace_role(workspace_id) in ('Founder', 'Admin', 'Business Developer'));
create policy email_draft_edit_sales on public.email_drafts_and_queue for update to authenticated
  using (status in ('draft', 'approved', 'queued', 'blocked', 'failed')
    and kodnexus_private.current_workspace_role(workspace_id) in ('Founder', 'Admin', 'Business Developer'))
  with check (status in ('draft', 'approved', 'queued', 'blocked', 'failed')
    and kodnexus_private.current_workspace_role(workspace_id) in ('Founder', 'Admin', 'Business Developer'));

alter table public.approval_records add column draft_id uuid;
alter table public.email_drafts_and_queue add column queued_at timestamptz;
alter table public.approval_records add constraint approval_draft_same_lead
  foreign key (workspace_id, entity_id, draft_id) references public.email_drafts_and_queue (workspace_id, lead_id, id);
create index approval_records_draft_idx on public.approval_records (draft_id) where draft_id is not null;

create function kodnexus_private.has_live_lead_approval(scope_id uuid, target_lead_id uuid) returns boolean
language sql stable set search_path = '' as $$
  select coalesce((select decision = 'approved' and invalidated_at is null
    from public.approval_records where workspace_id = scope_id and entity_id = target_lead_id
      and stage = 'lead_approval' order by decided_at desc, id desc limit 1), false);
$$;
revoke all on function kodnexus_private.has_live_lead_approval(uuid, uuid) from public;

create function kodnexus_private.guard_live_draft() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  target_lead public.leads%rowtype;
  canonical_time text;
begin
  if auth.uid() is null and tg_op = 'INSERT' then return new; end if;
  if auth.uid() is not null then
    select * into target_lead from public.leads where workspace_id = new.workspace_id and id = new.lead_id for update;
    if not found or target_lead.archived or target_lead.opted_out or target_lead.pipeline_stage in ('Archived', 'Do Not Contact')
       or not kodnexus_private.has_live_lead_approval(new.workspace_id, new.lead_id) then
      raise exception 'Stage A and an eligible lead are required before drafting' using errcode = '23514';
    end if;
    if new.sender_email !~ '^[^@[:space:]]+@[^@[:space:]]+[.][^@[:space:]]+$'
      or new.recipient_email !~ '^[^@[:space:]]+@[^@[:space:]]+[.][^@[:space:]]+$' then
      raise exception 'Valid sender and recipient addresses are required' using errcode = '23514';
    end if;
  end if;
  new.scheduled_for := date_trunc('milliseconds', new.scheduled_for);
  if tg_op = 'INSERT' or (old.contact_id, old.sender_email, old.recipient_email, old.subject, old.body, old.scheduled_for)
    is distinct from (new.contact_id, new.sender_email, new.recipient_email, new.subject, new.body, new.scheduled_for) then
    if tg_op = 'UPDATE' then
      if old.status in ('sending', 'sent') then
        raise exception 'Dispatched drafts cannot be rewritten' using errcode = '23514';
      end if;
      update public.approval_records set invalidated_at = now()
        where workspace_id = new.workspace_id and entity_id = new.lead_id and stage = 'email_approval'
          and (draft_id = new.id or draft_id is null) and invalidated_at is null;
      update public.leads set pipeline_stage = 'Outreach Drafted'
        where workspace_id = new.workspace_id and id = new.lead_id and pipeline_stage = 'Email Approved'
          and not exists (select 1 from public.email_drafts_and_queue d where d.workspace_id = new.workspace_id
            and d.lead_id = new.lead_id and d.id <> new.id and d.email_approved and d.status in ('approved', 'queued'));
    end if;
    canonical_time := to_char(new.scheduled_for at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
    new.content_hash := encode(sha256(convert_to('[' || to_json(new.sender_email)::text || ',' ||
      to_json(new.recipient_email)::text || ',' || to_json(new.subject)::text || ',' || to_json(new.body)::text || ',' ||
      coalesce(to_json(canonical_time)::text, 'null') || ']', 'UTF8')), 'hex');
    new.email_approved := false;
    new.email_approved_by := null;
    new.approved_snapshot_hash := null;
    new.status := 'draft';
    new.send_key := null;
    new.queued_at := null;
    new.error_detail := null;
  end if;
  return new;
end;
$$;
revoke all on function kodnexus_private.guard_live_draft() from public;
create trigger guard_live_draft before insert or update of contact_id, sender_email, recipient_email, subject, body, scheduled_for
  on public.email_drafts_and_queue for each row execute function kodnexus_private.guard_live_draft();

create function public.record_pipeline_approval(
  scope_id uuid, target_lead_id uuid, approval_stage text, target_draft_id uuid default null, expected_hash text default null
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  reviewer_id uuid;
  target_lead public.leads%rowtype;
  target_draft public.email_drafts_and_queue%rowtype;
  recorded_id uuid;
  approved_hash text;
begin
  if auth.uid() is null or coalesce(kodnexus_private.current_workspace_role(scope_id), '') not in ('Founder', 'Admin') then
    raise exception 'Workspace manager access required' using errcode = '42501';
  end if;
  select id into reviewer_id from public.workspace_members where workspace_id = scope_id and user_id = auth.uid() and status = 'active';
  select * into target_lead from public.leads where workspace_id = scope_id and id = target_lead_id for update;
  if not found or target_lead.archived or target_lead.opted_out or target_lead.pipeline_stage in ('Archived', 'Do Not Contact') then
    raise exception 'Lead is unavailable for approval' using errcode = '23514';
  end if;
  if approval_stage = 'lead_approval' then
    if target_draft_id is not null or expected_hash is not null then
      raise exception 'Stage A does not accept a draft' using errcode = '23514';
    end if;
    if kodnexus_private.has_live_lead_approval(scope_id, target_lead_id) then
      raise exception 'Stage A is already approved' using errcode = '23514';
    end if;
    approved_hash := encode(sha256(convert_to(to_jsonb(target_lead)::text, 'UTF8')), 'hex');
    update public.leads set lead_approved = true, lead_approved_by = auth.uid(), lead_approved_at = now()
      where workspace_id = scope_id and id = target_lead_id;
  elsif approval_stage = 'email_approval' then
    if not kodnexus_private.has_live_lead_approval(scope_id, target_lead_id) then
      raise exception 'Stage A must be approved first' using errcode = '23514';
    end if;
    select * into target_draft from public.email_drafts_and_queue where workspace_id = scope_id
      and lead_id = target_lead_id and id = target_draft_id for update;
    if not found or target_draft.status <> 'draft' or target_draft.content_hash is null
      or target_draft.content_hash is distinct from expected_hash then
      raise exception 'Review the current draft before approval' using errcode = '23514';
    end if;
    approved_hash := target_draft.content_hash;
    update public.email_drafts_and_queue set email_approved = true, email_approved_by = auth.uid(),
      approved_snapshot_hash = approved_hash, status = 'approved'
      where workspace_id = scope_id and lead_id = target_lead_id and id = target_draft_id;
  else
    raise exception 'Invalid approval stage' using errcode = '23514';
  end if;
  insert into public.approval_records (workspace_id, entity_type, entity_id, stage, decision, snapshot_hash, decided_by_member_id, draft_id)
  values (scope_id, 'lead', target_lead_id, approval_stage, 'approved', approved_hash, reviewer_id, target_draft_id)
  returning id into recorded_id;
  return recorded_id;
end;
$$;
revoke all on function public.record_pipeline_approval(uuid, uuid, text, uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.record_pipeline_approval(uuid, uuid, text, uuid, text) to authenticated;

create function kodnexus_private.guard_live_lead_stage() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is not null and new.assigned_to_member_id is not null
    and (tg_op = 'INSERT' or new.assigned_to_member_id is distinct from old.assigned_to_member_id) and not exists (
      select 1 from public.workspace_members m where m.workspace_id = new.workspace_id and m.id = new.assigned_to_member_id
        and m.status = 'active' and m.role <> 'Viewer'
  ) then
    raise exception 'Assignment requires an active workspace operator' using errcode = '23514';
  end if;
  if tg_op = 'INSERT' then
    if auth.uid() is not null and new.pipeline_stage in ('Approved for Outreach', 'Outreach Drafted', 'Email Approved') then
      raise exception 'An approval is required before using this stage' using errcode = '23514';
    end if;
    return new;
  end if;
  if new.archived or new.opted_out or new.pipeline_stage in ('Archived', 'Do Not Contact') then
    update public.approval_records set invalidated_at = now()
      where workspace_id = new.workspace_id and entity_id = new.id and invalidated_at is null;
    update public.email_drafts_and_queue set email_approved = false, email_approved_by = null,
      approved_snapshot_hash = null, status = 'blocked', send_key = null, queued_at = null
      where workspace_id = new.workspace_id and lead_id = new.id and status in ('draft', 'approved', 'queued', 'failed');
    new.lead_approved := false;
    new.lead_approved_by := null;
    new.lead_approved_at := null;
  elsif new.pipeline_stage is distinct from old.pipeline_stage then
    if new.pipeline_stage in ('Approved for Outreach', 'Outreach Drafted', 'Email Approved')
      and not kodnexus_private.has_live_lead_approval(new.workspace_id, new.id) then
      raise exception 'Stage A approval required for this stage' using errcode = '23514';
    end if;
    if new.pipeline_stage in ('Outreach Drafted', 'Email Approved') and not exists (
      select 1 from public.email_drafts_and_queue d where d.workspace_id = new.workspace_id and d.lead_id = new.id
        and (new.pipeline_stage = 'Outreach Drafted' or (d.email_approved and d.status in ('approved', 'queued')))
    ) then
      raise exception 'A draft with the required approval is needed' using errcode = '23514';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function kodnexus_private.guard_live_lead_stage() from public;
create trigger guard_live_lead_stage before insert or update of pipeline_stage, archived, opted_out, assigned_to_member_id on public.leads
  for each row execute function kodnexus_private.guard_live_lead_stage();

create function kodnexus_private.record_pipeline_activity() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  record_data jsonb := case when tg_op = 'DELETE' then to_jsonb(old) else to_jsonb(new) end;
  scope_id uuid := (record_data->>'workspace_id')::uuid;
  target_lead_id uuid := (case tg_table_name when 'leads' then record_data->>'id'
    when 'approval_records' then record_data->>'entity_id' else record_data->>'lead_id' end)::uuid;
  member_id uuid;
  action_name text := tg_table_name || '.' || lower(tg_op);
begin
  if auth.uid() is null then return null; end if;
  select id into member_id from public.workspace_members where workspace_id = scope_id and user_id = auth.uid() and status = 'active';
  insert into public.lead_activity_events (workspace_id, lead_id, actor_member_id, event_type, description)
  values (scope_id, target_lead_id, member_id, action_name, replace(action_name, '_', ' '));
  return null;
end;
$$;
revoke all on function kodnexus_private.record_pipeline_activity() from public;
create trigger live_stage_activity after update of pipeline_stage, assigned_to_member_id on public.leads for each row
  when ((old.pipeline_stage, old.assigned_to_member_id) is distinct from (new.pipeline_stage, new.assigned_to_member_id))
  execute function kodnexus_private.record_pipeline_activity();
create trigger live_note_activity after insert on public.lead_notes for each row execute function kodnexus_private.record_pipeline_activity();
create trigger live_tag_activity after insert or update on public.lead_tags for each row execute function kodnexus_private.record_pipeline_activity();
create trigger live_approval_activity after insert or update on public.approval_records for each row execute function kodnexus_private.record_pipeline_activity();

-- The migration 0008 trigger records authenticated changes as part of each write transaction.
do $$
declare relation_name text;
begin
  foreach relation_name in array array['data_sources', 'discovery_jobs', 'leads', 'company_research_findings',
    'ai_provider_quotas', 'lead_contacts', 'lead_notes', 'lead_tags', 'approval_records', 'email_drafts_and_queue',
    'suppression_entries', 'follow_up_tasks', 'meetings', 'deals'] loop
    execute format('create trigger audit_live_pipeline after insert or update or delete on public.%I for each row execute function kodnexus_private.record_live_workspace_change()', relation_name);
  end loop;
end;
$$;

create function kodnexus_private.guard_live_discovery_job() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  target_campaign record;
begin
  if auth.uid() is null then return new; end if;
  perform pg_advisory_xact_lock(hashtextextended(new.workspace_id::text || ':' || new.campaign_id::text, 0));
  select c.icp_id, c.offering_id, w.exclude_india_default,
    coalesce((i.filters_json->>'excludeIndia')::boolean, w.exclude_india_default) as exclude_india
    into target_campaign from public.campaigns c
    join public.workspaces w on w.id = c.workspace_id
    join public.icp_profiles i on i.workspace_id = c.workspace_id and i.id = c.icp_id
    join public.company_offerings o on o.workspace_id = c.workspace_id and o.id = c.offering_id
    where c.workspace_id = new.workspace_id and c.id = new.campaign_id
      and c.status = 'Active' and not c.is_paused_manually and o.is_active
    for share of c, w, i, o;
  if not found or new.config_snapshot_json->>'icpId' is distinct from target_campaign.icp_id::text
    or new.config_snapshot_json->>'offeringId' is distinct from target_campaign.offering_id::text
    or new.config_snapshot_json->'excludeIndiaDefault' is distinct from to_jsonb(target_campaign.exclude_india_default)
    or new.config_snapshot_json->'excludeIndia' is distinct from to_jsonb(target_campaign.exclude_india)
    or jsonb_typeof(new.config_snapshot_json->'countries') is distinct from 'array' then
    raise exception 'Discovery needs a current, active campaign and its saved filters' using errcode = '23514';
  end if;
  if jsonb_array_length(new.config_snapshot_json->'countries') = 0 or (target_campaign.exclude_india and exists (
    select 1 from jsonb_array_elements_text(new.config_snapshot_json->'countries') country
      where lower(btrim(country)) in ('india', 'in', 'ind', 'republic of india')
  )) then
    raise exception 'Discovery countries do not match the saved India exclusion' using errcode = '23514';
  end if;
  if exists (select 1 from public.discovery_jobs where workspace_id = new.workspace_id and campaign_id = new.campaign_id
    and status in ('queued', 'running', 'paused')) then
    raise exception 'A discovery job is already active for this campaign' using errcode = '23505';
  end if;
  return new;
end;
$$;
revoke all on function kodnexus_private.guard_live_discovery_job() from public;
create trigger guard_live_discovery_job before insert on public.discovery_jobs for each row
  execute function kodnexus_private.guard_live_discovery_job();

create function public.request_pipeline_dispatch(scope_id uuid, target_draft_id uuid, command text) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  scope public.workspaces%rowtype;
  target_lead public.leads%rowtype;
  draft public.email_drafts_and_queue%rowtype;
  day_start timestamptz;
  recipient text;
  recipient_domain text;
begin
  if auth.uid() is null or coalesce(kodnexus_private.current_workspace_role(scope_id), '') not in ('Founder', 'Admin', 'Business Developer') then
    raise exception 'Sales workspace access required' using errcode = '42501';
  end if;
  select * into scope from public.workspaces where id = scope_id for update;
  select * into draft from public.email_drafts_and_queue where workspace_id = scope_id and id = target_draft_id for update;
  if not found then return false; end if;
  if command = 'cancel' and draft.status = 'queued' then
    update public.email_drafts_and_queue set status = 'approved', send_key = null, queued_at = null
      where workspace_id = scope_id and id = target_draft_id;
    return true;
  end if;
  if command is distinct from 'queue' or draft.status <> 'approved' then
    raise exception 'Draft status does not allow this action' using errcode = '23514';
  end if;
  select * into target_lead from public.leads where workspace_id = scope_id and id = draft.lead_id for update;
  if not found or target_lead.archived or target_lead.opted_out or target_lead.pipeline_stage in ('Archived', 'Do Not Contact')
    or target_lead.legal_eligibility <> 'Eligible' or scope.emergency_kill_switch
    or not kodnexus_private.has_live_lead_approval(scope_id, draft.lead_id) or not draft.email_approved
    or draft.content_hash is null or draft.approved_snapshot_hash is distinct from draft.content_hash
    or not exists (select 1 from public.approval_records a where a.workspace_id = scope_id and a.entity_id = draft.lead_id
      and a.draft_id = draft.id and a.stage = 'email_approval' and a.decision = 'approved'
      and a.snapshot_hash = draft.content_hash and a.invalidated_at is null) then
    raise exception 'Draft fails pre-send compliance' using errcode = '23514';
  end if;
  recipient := lower(draft.recipient_email);
  recipient_domain := split_part(recipient, '@', 2);
  if recipient_domain = '' or exists (select 1 from public.suppression_entries s where s.workspace_id = scope_id
    and (s.email_or_domain in (recipient, recipient_domain)
      or right(recipient_domain, length(s.email_or_domain) + 1) = '.' || s.email_or_domain)) then
    raise exception 'Recipient is unavailable for dispatch' using errcode = '23514';
  end if;
  day_start := date_trunc('day', greatest(coalesce(draft.scheduled_for, now()), now()), 'UTC');
  if (select count(*) from public.email_drafts_and_queue q where q.workspace_id = scope_id
    and q.status in ('queued', 'sending', 'sent')
    and (case when q.status = 'sent' then q.sent_at else greatest(coalesce(q.scheduled_for, q.queued_at, q.created_at), now()) end)
      >= day_start
    and (case when q.status = 'sent' then q.sent_at else greatest(coalesce(q.scheduled_for, q.queued_at, q.created_at), now()) end)
      < day_start + interval '24 hours') >= scope.daily_send_cap then
    raise exception 'Workspace daily cap reached' using errcode = '23514';
  end if;
  update public.email_drafts_and_queue set status = 'queued', queued_at = now(),
    send_key = 'live:' || draft.lead_id::text || ':' || draft.content_hash
    where workspace_id = scope_id and id = target_draft_id;
  return true;
end;
$$;
revoke all on function public.request_pipeline_dispatch(uuid, uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.request_pipeline_dispatch(uuid, uuid, text) to authenticated;

commit;
