begin;

alter table public.company_research
  add column service_fit_score integer check (service_fit_score between 0 and 100),
  add column verified_website_url text check (verified_website_url ~ '^https://[a-zA-Z0-9.-]+$'),
  add column qualification_status text check (qualification_status in ('qualified', 'below_threshold', 'needs_review'));

alter function public.persist_research_result(uuid, uuid, uuid, text, text, jsonb, jsonb) set schema kodnexus_private;
revoke all on function kodnexus_private.persist_research_result(uuid, uuid, uuid, text, text, jsonb, jsonb) from service_role;

create function public.persist_research_result(scope_id uuid, target_job_id uuid, token uuid,
  provider_key text, model_name text, result jsonb, evidence jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare saved jsonb; target uuid; contact jsonb; contact_id uuid; site text; domain text; address text; reference text;
begin
  saved := kodnexus_private.persist_research_result(scope_id, target_job_id, token, provider_key, model_name, result, evidence - 'workflow');
  if saved->>'state' <> 'completed' or not (evidence ? 'workflow') then return saved; end if;
  select lead_id into target from public.research_jobs where (workspace_id, id) = (scope_id, target_job_id);
  site := evidence #>> '{workflow,website}';
  update public.company_research r set service_fit_score = (result->>'serviceFitScore')::integer,
    verified_website_url = case when site ~ '^https://[a-zA-Z0-9.-]+$' then site else null end,
    qualification_status = case
      when r.opportunity_score < i.min_opportunity_score
        or (result->>'serviceFitScore')::integer < i.min_opportunity_score
        or r.confidence_score < i.min_confidence_score
        or evidence #>> '{workflow,industryMatch}' = 'false' then 'below_threshold'
      when (result->>'serviceFitScore') is null
        or (jsonb_array_length(coalesce(i.filters_json->'industries', '[]'::jsonb)) > 0
          and evidence #>> '{workflow,industryMatch}' is distinct from 'true'
          and not exists (select 1 from jsonb_array_elements_text(i.filters_json->'industries') industry
            where lower(btrim(industry)) = lower(btrim(l.industry)))) then 'needs_review'
      else 'qualified' end
    from public.leads l join public.campaigns c on (l.workspace_id, l.campaign_id) = (c.workspace_id, c.id)
      join public.icp_profiles i on (c.workspace_id, c.icp_id) = (i.workspace_id, i.id)
    where (r.workspace_id, r.lead_id) = (scope_id, target) and (l.workspace_id, l.id) = (r.workspace_id, r.lead_id);
  if site ~ '^https://[a-zA-Z0-9.-]+$' then
    domain := regexp_replace(lower(substr(site, 9)), '^www[.]', '');
    -- On a domain collision, retain separate registry identities without merging CRM state.
    begin
      update public.leads set website_url = site, normalized_domain = domain
        where (workspace_id, id) = (scope_id, target) and normalized_domain is null;
    exception when unique_violation then domain := null;
    end;
    if domain is not null and exists (select 1 from public.leads where (workspace_id, id) = (scope_id, target)
      and normalized_domain = domain) then
      for contact in select value from jsonb_array_elements(evidence #> '{workflow,contacts}') limit 10 loop
        address := lower(contact->>'email');
        reference := contact->>'source';
        if split_part(reference, '/', 3) is distinct from substr(site, 9) or left(reference, 8) <> 'https://'
          or length(reference) > 512 or (address is not null and
            (split_part(address, '@', 2) <> domain or
              address !~ '^(info|contact|hello|enquiries|inquiries|office|sales|business|partnerships|press|support|team)([.+-][a-z0-9]+)?@[a-z0-9.-]+$'))
          or (address is null and coalesce(length(contact->>'name'), 0) not between 5 and 120) then continue; end if;
        if not exists (select 1 from public.lead_contacts c where (c.workspace_id, c.lead_id) = (scope_id, target)
          and ((address is not null and lower(c.email) = address) or
            (address is null and c.email is null and lower(c.full_name) = lower(contact->>'name')))) then
          insert into public.lead_contacts (workspace_id, lead_id, full_name, designation, email, contact_type, source_ref, verification_status)
          values (scope_id, target, contact->>'name', contact->>'designation', address,
            case when address is null then 'Public director' else 'Published corporate mailbox' end,
            reference, 'Public source / review required') returning id into contact_id;
          if address is not null then
            insert into public.outreach_recipient_reviews (workspace_id, lead_id, contact_id, email, source_ref,
              subscriber_type, basis, evidence)
            values (scope_id, target, contact_id, address, reference, 'unknown', 'blocked',
              'Published role mailbox. Subscriber status and lawful basis require human review.');
          end if;
        end if;
      end loop;
    end if;
  end if;
  update public.leads set pipeline_stage = 'Contact Pending'
    where (workspace_id, id) = (scope_id, target) and pipeline_stage = 'Researched' and not lead_approved
    and not exists (select 1 from public.lead_contacts c where (c.workspace_id, c.lead_id) = (scope_id, target)
      and c.email is not null and (c.mailbox_confirmed or c.contact_type = 'Published corporate mailbox'));
  return saved;
end;
$$;
revoke all on function public.persist_research_result(uuid, uuid, uuid, text, text, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.persist_research_result(uuid, uuid, uuid, text, text, jsonb, jsonb) to service_role;

create function public.reserve_research_registry_request(scope_id uuid, target_job_id uuid, token uuid,
  credential_hash text, backoff_seconds integer default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare job public.research_jobs; source_id uuid; available_at timestamptz;
begin
  job := kodnexus_private.research_fence(scope_id, target_job_id, token);
  if backoff_seconds is not null then
    update kodnexus_private.discovery_provider_pacing p
      set next_request_at = greatest(next_request_at, clock_timestamp() + make_interval(secs => least(604800, greatest(1, backoff_seconds))))
      where p.credential_hash = reserve_research_registry_request.credential_hash;
    return jsonb_build_object('state', 'deferred');
  end if;
  if not exists (select 1 from public.workspaces where id = scope_id and not emergency_kill_switch)
    or kodnexus_private.research_subject(scope_id, job.lead_id) is null then return jsonb_build_object('state', 'unavailable'); end if;
  select id into source_id from public.data_sources where workspace_id = scope_id and is_enabled
    and replace(provider_key, '-', '_') = 'companies_house' order by id limit 1;
  if source_id is null then return jsonb_build_object('state', 'unavailable'); end if;
  insert into kodnexus_private.discovery_provider_pacing values (credential_hash, clock_timestamp()) on conflict do nothing;
  select p.next_request_at into available_at from kodnexus_private.discovery_provider_pacing p
    where p.credential_hash = reserve_research_registry_request.credential_hash for update;
  if available_at > clock_timestamp() then return jsonb_build_object('state', 'deferred'); end if;
  update public.data_sources set quota_used = quota_used + 1 where (workspace_id, id) = (scope_id, source_id)
    and is_enabled and quota_used < 2147483647 and (quota_limit is null or quota_used < quota_limit);
  if not found then return jsonb_build_object('state', 'unavailable'); end if;
  update kodnexus_private.discovery_provider_pacing p set next_request_at = clock_timestamp() + interval '1 second'
    where p.credential_hash = reserve_research_registry_request.credential_hash;
  return jsonb_build_object('state', 'reserved');
end;
$$;
revoke all on function public.reserve_research_registry_request(uuid, uuid, uuid, text, integer) from public, anon, authenticated;
grant execute on function public.reserve_research_registry_request(uuid, uuid, uuid, text, integer) to service_role;

create function public.approve_workflow_lead(scope_id uuid, target_lead_id uuid, sender text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare approval_id uuid; contact_id uuid; queued jsonb;
begin
  approval_id := public.record_pipeline_approval(scope_id, target_lead_id, 'lead_approval');
  if sender is null or length(sender) > 254 or sender !~ '^[^@[:space:]]+@[^@[:space:]]+[.][^@[:space:]]+$' then
    return jsonb_build_object('id', approval_id, 'draftQueued', false);
  end if;
  select c.id into contact_id from public.lead_contacts c
    where (c.workspace_id, c.lead_id) = (scope_id, target_lead_id)
      and kodnexus_private.outreach_block(scope_id, target_lead_id, c.id, c.email) is null
      and kodnexus_private.outreach_subject(scope_id, target_lead_id, c.id) is not null
    order by c.mailbox_confirmed desc, c.created_at, c.id limit 1;
  if contact_id is not null then
    begin
      queued := public.enqueue_outreach_draft(scope_id, contact_id, sender);
    exception when unique_violation or check_violation then
      -- A concurrent or newly blocked queue request does not undo the human lead decision.
      queued := null;
    end;
  end if;
  return jsonb_build_object('id', approval_id, 'draftQueued', queued is not null);
end;
$$;
revoke all on function public.approve_workflow_lead(uuid, uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.approve_workflow_lead(uuid, uuid, text) to authenticated;

create function public.review_workflow_recipient(scope_id uuid, target_contact_id uuid, subscriber text,
  legal_basis text, review_evidence text, sender text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare review_id uuid; target_lead uuid; draft_job jsonb;
begin
  review_id := public.review_outreach_recipient(scope_id, target_contact_id, subscriber, legal_basis, review_evidence);
  select lead_id into target_lead from public.lead_contacts where (workspace_id, id) = (scope_id, target_contact_id);
  if legal_basis <> 'blocked' and sender is not null and not exists (
    select 1 from public.outreach_draft_jobs where (workspace_id, lead_id) = (scope_id, target_lead)
  ) and not exists (
    select 1 from public.email_drafts_and_queue where (workspace_id, lead_id) = (scope_id, target_lead)
  ) then
    begin
      draft_job := public.enqueue_outreach_draft(scope_id, target_contact_id, sender);
    exception when check_violation or unique_violation then
      draft_job := null;
    end;
  end if;
  return jsonb_build_object('id', review_id, 'draftQueued', draft_job is not null);
end;
$$;
revoke all on function public.review_workflow_recipient(uuid, uuid, text, text, text, text) from public, anon, authenticated, service_role;
grant execute on function public.review_workflow_recipient(uuid, uuid, text, text, text, text) to authenticated;

alter table public.worker_schedules add column scheduler_seen_at timestamptz;
grant select (scheduler_seen_at) on public.worker_schedules to authenticated;

create function public.record_scheduler_heartbeat(scope_id uuid) returns jsonb
language sql security definer set search_path = '' as $$
  with seen as (
    update public.worker_schedules set scheduler_seen_at = clock_timestamp()
      where workspace_id = scope_id and worker_kind = 'discovery'
      returning scheduler_seen_at
  )
  select coalesce((select jsonb_build_object('lastSeen', scheduler_seen_at) from seen), '{}'::jsonb);
$$;
revoke all on function public.record_scheduler_heartbeat(uuid) from public, anon, authenticated;
grant execute on function public.record_scheduler_heartbeat(uuid) to service_role;

create function public.review_workflow_items(scope_id uuid, action_name text, items jsonb, sender text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare reviewer uuid; item jsonb; record_id uuid; draft public.email_drafts_and_queue; lead public.leads; detail jsonb;
  outcomes jsonb := '[]'::jsonb;
begin
  select id into reviewer from public.workspace_members where workspace_id = scope_id and user_id = auth.uid()
    and status = 'active' and role in ('Founder', 'Admin');
  if reviewer is null then raise exception 'Workspace manager access required' using errcode = '42501'; end if;
  if action_name is null or action_name not in ('approve_lead', 'reject_lead', 'approve_and_queue', 'reject_draft', 'regenerate_draft')
    or jsonb_typeof(items) is distinct from 'array' or jsonb_array_length(items) not between 1 and 25 then
    raise exception 'Invalid workflow review' using errcode = '23514';
  end if;
  perform 1 from public.workspaces where id = scope_id for update;
  for item in select value from jsonb_array_elements(items) loop
    begin
      record_id := (item->>'id')::uuid;
      if action_name in ('approve_lead', 'reject_lead') then
        select * into lead from public.leads where (workspace_id, id) = (scope_id, record_id) for update;
        if not found or lead.archived or lead.opted_out or lead.pipeline_stage in ('Archived', 'Do Not Contact')
          or not exists (select 1 from public.company_research where (workspace_id, lead_id) = (scope_id, record_id)) then
          raise exception 'Current research and available lead required' using errcode = '23514';
        end if;
        if action_name = 'approve_lead' then
          if exists (select 1 from public.company_research where (workspace_id, lead_id) = (scope_id, record_id)
              and qualification_status = 'below_threshold') then
            raise exception 'Lead falls below the campaign threshold' using errcode = '23514';
          end if;
          detail := public.approve_workflow_lead(scope_id, record_id, sender);
        else
          if kodnexus_private.has_live_lead_approval(scope_id, record_id) then
            raise exception 'Lead already approved' using errcode = '23514';
          end if;
          insert into public.approval_records (workspace_id, entity_type, entity_id, stage, decision, snapshot_hash, decided_by_member_id, decided_at)
            values (scope_id, 'lead', record_id, 'lead_approval', 'rejected',
              encode(sha256(convert_to(to_jsonb(lead)::text, 'UTF8')), 'hex'), reviewer, clock_timestamp());
          detail := '{}'::jsonb;
        end if;
      else
        select * into draft from public.email_drafts_and_queue where (workspace_id, id) = (scope_id, record_id);
        if not found then raise exception 'Draft unavailable' using errcode = '23514'; end if;
        perform 1 from public.leads where (workspace_id, id) = (scope_id, draft.lead_id) for update;
        select * into draft from public.email_drafts_and_queue where (workspace_id, id) = (scope_id, record_id) for update;
        if not found or draft.status <> 'draft' or draft.content_hash is null
          or draft.content_hash is distinct from item->>'snapshotHash' then
          raise exception 'Draft changed after review' using errcode = '23514';
        end if;
        if action_name = 'approve_and_queue' then
          if exists (select 1 from public.approval_records where (workspace_id, draft_id) = (scope_id, record_id)
            and stage = 'email_approval' and decision = 'rejected' and snapshot_hash = draft.content_hash and invalidated_at is null) then
            raise exception 'Rejected draft needs changes before approval' using errcode = '23514';
          end if;
          perform public.record_pipeline_approval(scope_id, draft.lead_id, 'email_approval', record_id, draft.content_hash);
          if not public.request_pipeline_dispatch(scope_id, record_id, 'queue') then
            raise exception 'Draft queue unavailable' using errcode = '23514';
          end if;
          detail := '{}'::jsonb;
        else
          detail := case when action_name = 'regenerate_draft'
            then public.enqueue_outreach_draft(scope_id, draft.contact_id, draft.sender_email) else '{}'::jsonb end;
          insert into public.approval_records (workspace_id, entity_type, entity_id, stage, decision, snapshot_hash,
            decided_by_member_id, draft_id, decided_at)
          values (scope_id, 'lead', draft.lead_id, 'email_approval', 'rejected', draft.content_hash,
            reviewer, record_id, clock_timestamp());
        end if;
      end if;
      outcomes := outcomes || jsonb_build_array(jsonb_build_object('id', record_id, 'ok', true, 'detail', detail));
    exception when check_violation or unique_violation or invalid_text_representation then
      outcomes := outcomes || jsonb_build_array(jsonb_build_object('id', item->>'id', 'ok', false, 'reason', 'review_conflict'));
    end;
  end loop;
  return outcomes;
end;
$$;
revoke all on function public.review_workflow_items(uuid, text, jsonb, text) from public, anon, authenticated, service_role;
grant execute on function public.review_workflow_items(uuid, text, jsonb, text) to authenticated;

create function kodnexus_private.guard_rejected_workflow_draft() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.status = 'approved' and old.status = 'draft' and exists (
    select 1 from public.approval_records where (workspace_id, draft_id) = (new.workspace_id, new.id)
    and stage = 'email_approval' and decision = 'rejected' and snapshot_hash = new.content_hash and invalidated_at is null
  ) then raise exception 'Rejected draft needs changes before approval' using errcode = '23514'; end if;
  return new;
end;
$$;
revoke all on function kodnexus_private.guard_rejected_workflow_draft() from public, anon, authenticated, service_role;
create trigger guard_rejected_workflow_draft before update of status on public.email_drafts_and_queue
  for each row execute function kodnexus_private.guard_rejected_workflow_draft();

commit;
