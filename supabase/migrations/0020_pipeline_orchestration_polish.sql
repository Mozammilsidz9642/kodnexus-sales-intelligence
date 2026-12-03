begin;

-- Work created by an upstream phase wakes an idle successor. A disabled, paused,
-- busy, or backing-off schedule retains its existing controls.
create function kodnexus_private.wake_pipeline_successor() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.worker_schedules s set next_run_at = least(s.next_run_at, clock_timestamp())
    where s.workspace_id = new.workspace_id and s.worker_kind = tg_argv[0] and s.enabled
      and s.lease_token is null and coalesce(s.last_outcome, 'idle') in ('idle', 'completed')
      and exists (select 1 from public.workspaces w where w.id = s.workspace_id and not w.emergency_kill_switch);
  return new;
end;
$$;
revoke all on function kodnexus_private.wake_pipeline_successor() from public, anon, authenticated, service_role;
create trigger wake_research_after_discovery after insert on public.lead_source_records
  for each row when (new.provider_key = 'companies_house') execute function kodnexus_private.wake_pipeline_successor('research');
create trigger wake_drafting_after_queue after insert on public.outreach_draft_jobs
  for each row when (new.status = 'queued') execute function kodnexus_private.wake_pipeline_successor('draft');

create function public.finish_research_without_evidence(scope_id uuid, target_job_id uuid, token uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare job public.research_jobs;
begin
  job := kodnexus_private.research_fence(scope_id, target_job_id, token);
  if not exists (select 1 from public.workspaces where id = scope_id and not emergency_kill_switch for share) then
    return jsonb_build_object('state', 'paused', 'reason', 'kill_switch');
  end if;
  if kodnexus_private.research_subject(scope_id, job.lead_id) is null then
    return jsonb_build_object('state', 'blocked', 'reason', 'lead_unavailable');
  end if;
  update public.leads set pipeline_stage = 'Contact Pending' where (workspace_id, id) = (scope_id, job.lead_id)
    and pipeline_stage = 'Newly Discovered' and not lead_approved;
  update public.research_jobs set status = 'completed', error_code = 'no_evidence',
    lease_token = null, lease_expires_at = null, reserved_providers = '{}', updated_at = now() where id = job.id;
  insert into public.lead_activity_events (workspace_id, lead_id, event_type, description)
    values (scope_id, job.lead_id, 'research_review_required', 'Research needs review because there was no usable evidence.');
  perform kodnexus_private.research_audit(scope_id, job.lead_id, 'review_required',
    jsonb_build_object('jobId', job.id, 'reason', 'no_evidence'));
  return jsonb_build_object('state', 'completed', 'routing', 'needs_review');
end;
$$;
revoke all on function public.finish_research_without_evidence(uuid, uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.finish_research_without_evidence(uuid, uuid, uuid) to service_role;

alter function public.persist_research_result(uuid, uuid, uuid, text, text, jsonb, jsonb) rename to persist_mx_research_result;
alter function public.persist_mx_research_result(uuid, uuid, uuid, text, text, jsonb, jsonb) set schema kodnexus_private;
revoke all on function kodnexus_private.persist_mx_research_result(uuid, uuid, uuid, text, text, jsonb, jsonb)
  from public, anon, authenticated, service_role;

create function public.persist_research_result(scope_id uuid, target_job_id uuid, token uuid,
  provider_key text, model_name text, result jsonb, evidence jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare saved jsonb; target uuid; site text := evidence #>> '{workflow,website}';
  website_cited boolean; has_contact boolean; qualification text; stage text; routing text;
begin
  saved := kodnexus_private.persist_mx_research_result(scope_id, target_job_id, token, provider_key, model_name, result, evidence);
  if saved->>'state' is distinct from 'completed' or jsonb_typeof(evidence #> '{grounding,claims}') is distinct from 'array' then
    return saved;
  end if;
  select lead_id into target from public.research_jobs where (workspace_id, id) = (scope_id, target_job_id);
  website_cited := site is not null and exists (
    select 1 from jsonb_array_elements(evidence #> '{grounding,claims}') claim
    join jsonb_array_elements(evidence->'sources') source on source->>'id' = claim->>'evidenceId'
    where source->>'kind' = 'website' and starts_with(source->>'url', site || '/')
  );
  if not website_cited and evidence #>> '{workflow,industryMatch}' is distinct from 'false' then
    update public.company_research set qualification_status = 'needs_review'
      where (workspace_id, lead_id) = (scope_id, target);
  end if;
  select qualification_status into qualification from public.company_research where (workspace_id, lead_id) = (scope_id, target);
  select exists (
    select 1 from public.lead_contacts c where (c.workspace_id, c.lead_id) = (scope_id, target) and c.email is not null
      and (c.mailbox_confirmed or (site is not null and c.public_source_evidence->>'contactCategory' in ('named_professional', 'generic_business')
        and starts_with(c.source_ref, site || '/')))
  ) into has_contact;
  update public.leads set pipeline_stage = case when has_contact then 'Researched' else 'Contact Pending' end
    where (workspace_id, id) = (scope_id, target) and not lead_approved
      and pipeline_stage in ('Newly Discovered', 'Contact Pending', 'Researched')
      and pipeline_stage is distinct from case when has_contact then 'Researched' else 'Contact Pending' end;
  select pipeline_stage into stage from public.leads where (workspace_id, id) = (scope_id, target);
  routing := case when qualification = 'below_threshold' then 'below_threshold'
    when stage = 'Contact Pending' then 'contact_pending'
    when qualification = 'qualified' then 'qualified' else 'needs_review' end;
  perform kodnexus_private.research_audit(scope_id, target, 'routed',
    jsonb_build_object('jobId', target_job_id, 'routing', routing, 'qualificationStatus', qualification));
  return saved || jsonb_build_object('routing', routing);
end;
$$;
revoke all on function public.persist_research_result(uuid, uuid, uuid, text, text, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.persist_research_result(uuid, uuid, uuid, text, text, jsonb, jsonb) to service_role;

commit;
