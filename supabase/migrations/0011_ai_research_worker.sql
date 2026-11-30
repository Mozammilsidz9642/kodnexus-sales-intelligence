begin;

alter table public.ai_provider_quotas add column tokens_limit bigint check (tokens_limit between 0 and 9007199254740991);
grant insert (tokens_limit), update (tokens_limit) on public.ai_provider_quotas to authenticated;

alter table public.leads
  add column opportunity_score integer check (opportunity_score between 0 and 100),
  add column confidence_score integer check (confidence_score between 0 and 100);

create table public.company_research (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  lead_id uuid not null,
  summary text not null check (length(summary) between 1 and 1000),
  pain_points text[] not null,
  tech_stack_signals text[] not null,
  buying_triggers text[] not null,
  recommended_angle text not null,
  target_personas text[] not null,
  opportunity_score integer not null check (opportunity_score between 0 and 100),
  confidence_score integer not null check (confidence_score between 0 and 100),
  provider text not null check (provider in ('gemini', 'groq')),
  model text not null check (length(model) between 1 and 120),
  source_urls text[] not null,
  raw_evidence_json jsonb not null check (jsonb_typeof(raw_evidence_json) = 'object'),
  updated_at timestamptz not null default now(),
  unique (workspace_id, lead_id),
  foreign key (workspace_id, lead_id) references public.leads (workspace_id, id) on delete cascade
);

create table public.research_jobs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  lead_id uuid not null,
  status text not null default 'queued' check (status in ('queued', 'running', 'completed', 'failed')),
  attempt_count integer not null default 0 check (attempt_count between 0 and 3),
  next_attempt_at timestamptz not null default now(),
  lease_token uuid,
  lease_expires_at timestamptz,
  reserved_providers text[] not null default '{}',
  error_code text,
  updated_at timestamptz not null default now(),
  check ((status = 'running') = (lease_token is not null and lease_expires_at is not null)),
  unique (workspace_id, lead_id),
  foreign key (workspace_id, lead_id) references public.leads (workspace_id, id) on delete cascade
);
create index research_jobs_claim_idx on public.research_jobs (workspace_id, next_attempt_at, lease_expires_at, id)
  where status in ('queued', 'running');
create index company_research_recent_idx on public.company_research (workspace_id, updated_at desc, id);

alter table public.company_research enable row level security;
alter table public.research_jobs enable row level security;
revoke all on public.company_research, public.research_jobs from public, anon, authenticated, service_role;
grant select on public.company_research to authenticated;
grant select (id, workspace_id, lead_id, status, attempt_count, next_attempt_at, error_code, updated_at)
  on public.research_jobs to authenticated;
create policy company_research_workspace_read on public.company_research for select to authenticated
  using (kodnexus_private.current_workspace_role(workspace_id) is not null);
create policy research_jobs_workspace_read on public.research_jobs for select to authenticated
  using (kodnexus_private.current_workspace_role(workspace_id) is not null);

create table kodnexus_private.research_provider_cooldowns (
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  provider text not null check (provider in ('gemini', 'groq')),
  until_at timestamptz not null,
  primary key (workspace_id, provider)
);
revoke all on kodnexus_private.research_provider_cooldowns from public, anon, authenticated, service_role;

create function kodnexus_private.research_subject(scope_id uuid, target_lead_id uuid) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'leadId', l.id, 'campaignId', c.id, 'companyName', l.company_name, 'websiteUrl', l.website_url,
    'normalizedDomain', l.normalized_domain, 'region', l.region_state, 'city', l.city,
    'registry', coalesce(registry.records, '[]'::jsonb),
    'offering', jsonb_build_object('name', o.name, 'category', o.category, 'description', o.description,
      'targetIndustries', o.target_industries),
    'icp', jsonb_build_object('name', i.name, 'filters', i.filters_json, 'minOpportunityScore', i.min_opportunity_score,
      'minConfidenceScore', i.min_confidence_score))
  from public.leads l
  join public.campaigns c on (c.workspace_id, c.id) = (l.workspace_id, l.campaign_id)
  join public.company_offerings o on (o.workspace_id, o.id) = (c.workspace_id, c.offering_id)
  join public.icp_profiles i on (i.workspace_id, i.id) = (c.workspace_id, c.icp_id)
  left join lateral (
    select jsonb_agg(to_jsonb(source) order by source.external_id) as records from (
      select external_id, source_url, metadata_json from public.lead_source_records
      where workspace_id = l.workspace_id and lead_id = l.id and provider_key = 'companies_house'
      order by external_id limit 3
    ) source
  ) registry on true
  where (l.workspace_id, l.id) = (scope_id, target_lead_id)
    and lower(btrim(l.country)) in ('united kingdom', 'uk', 'gb', 'gbr', 'great britain')
    and not l.archived and not l.opted_out and l.pipeline_stage not in ('Archived', 'Do Not Contact')
    and o.is_active and (registry.records is not null or l.website_url is not null or l.normalized_domain is not null);
$$;

create function kodnexus_private.research_audit(scope_id uuid, target_lead_id uuid, action_name text, details jsonb) returns void
language sql set search_path = '' as $$
  insert into public.audit_logs (workspace_id, actor_user_id, actor_role, action, entity_type, entity_id, metadata_json)
  values (scope_id, auth.uid(), kodnexus_private.current_workspace_role(scope_id),
    'research_worker.' || action_name, 'lead', target_lead_id, details);
$$;

create function public.enqueue_research_job(scope_id uuid, target_lead_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare job_id uuid;
begin
  if auth.uid() is null or coalesce(kodnexus_private.current_workspace_role(scope_id), '') not in
    ('Founder', 'Admin', 'Business Developer', 'Researcher') then
    raise exception 'Research write access required' using errcode = '42501';
  end if;
  if kodnexus_private.research_subject(scope_id, target_lead_id) is null then
    raise exception 'Eligible UK lead and active offering required' using errcode = '23514';
  end if;
  insert into public.research_jobs (workspace_id, lead_id) values (scope_id, target_lead_id)
  on conflict (workspace_id, lead_id) do update set status = 'queued', attempt_count = 0,
    next_attempt_at = now(), error_code = null, updated_at = now(), reserved_providers = '{}'
  where research_jobs.status in ('completed', 'failed') returning id into job_id;
  if job_id is null then raise exception 'Research already pending' using errcode = '23505'; end if;
  perform kodnexus_private.research_audit(scope_id, target_lead_id, 'queued', jsonb_build_object('jobId', job_id));
  return jsonb_build_object('id', job_id, 'status', 'queued');
end;
$$;

create function public.claim_research_work(scope_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare job public.research_jobs; subject jsonb;
begin
  if not exists (select 1 from public.workspaces where id = scope_id and not emergency_kill_switch) then
    return jsonb_build_object('state', 'paused');
  end if;
  select j.* into job from public.research_jobs j where j.workspace_id = scope_id and
    ((j.status = 'queued' and j.next_attempt_at <= clock_timestamp())
      or (j.status = 'running' and j.lease_expires_at <= clock_timestamp()))
    order by j.next_attempt_at, j.id limit 1 for update of j skip locked;
  if not found then
    insert into public.research_jobs (workspace_id, lead_id)
    select l.workspace_id, l.id from public.leads l
    where l.workspace_id = scope_id and l.pipeline_stage in ('Newly Discovered', 'Contact Pending')
      and exists (select 1 from public.lead_source_records s where (s.workspace_id, s.lead_id) = (l.workspace_id, l.id)
        and s.provider_key = 'companies_house')
      and not exists (select 1 from public.research_jobs j where (j.workspace_id, j.lead_id) = (l.workspace_id, l.id))
      and kodnexus_private.research_subject(scope_id, l.id) is not null
    order by l.created_at, l.id limit 1 for no key update of l skip locked
    on conflict do nothing returning * into job;
    if not found then return jsonb_build_object('state', 'idle'); end if;
  end if;
  subject := kodnexus_private.research_subject(scope_id, job.lead_id);
  if job.status = 'running' or subject is null then
    update public.research_jobs set status = case when subject is null or job.attempt_count >= 3 then 'failed' else 'queued' end,
      next_attempt_at = clock_timestamp() + make_interval(secs => 15 * (2 ^ greatest(job.attempt_count - 1, 0))::integer),
      lease_token = null, lease_expires_at = null, reserved_providers = '{}', updated_at = now(),
      error_code = case when subject is null then 'lead_unavailable' else 'expired_lease' end
      where id = job.id returning * into job;
    perform kodnexus_private.research_audit(scope_id, job.lead_id, job.status, jsonb_build_object('jobId', job.id, 'reason', job.error_code));
    return jsonb_build_object('state', job.status);
  end if;
  update public.research_jobs set status = 'running', lease_token = gen_random_uuid(),
    lease_expires_at = clock_timestamp() + interval '150 seconds', attempt_count = attempt_count + 1,
    updated_at = now(), error_code = null where id = job.id returning * into job;
  perform kodnexus_private.research_audit(scope_id, job.lead_id, 'claimed', jsonb_build_object('jobId', job.id));
  return subject || jsonb_build_object('state', 'running', 'jobId', job.id, 'leaseToken', job.lease_token);
end;
$$;

create function kodnexus_private.research_fence(scope_id uuid, target_job_id uuid, token uuid) returns public.research_jobs
language plpgsql set search_path = '' as $$
declare job public.research_jobs;
begin
  select * into job from public.research_jobs where workspace_id = scope_id and id = target_job_id for update;
  if not found or job.status <> 'running' or token is null or job.lease_token is distinct from token
    or job.lease_expires_at <= clock_timestamp() then
    raise exception 'STALE_RESEARCH_LEASE' using errcode = '40001';
  end if;
  return job;
end;
$$;

create function public.reserve_research_quota(scope_id uuid, target_job_id uuid, token uuid, provider_key text, token_budget integer)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare job public.research_jobs; quota public.ai_provider_quotas; clock_time timestamptz := clock_timestamp();
  next_reset timestamptz; blocked_until timestamptz; configured boolean := false; checked_ids uuid[] := '{}';
begin
  job := kodnexus_private.research_fence(scope_id, target_job_id, token);
  if provider_key is null or provider_key not in ('gemini', 'groq') or token_budget is null
    or token_budget not between 1 and 32768 or provider_key = any(job.reserved_providers) then
    raise exception 'Invalid quota reservation' using errcode = '23514';
  end if;
  if not exists (select 1 from public.workspaces where id = scope_id and not emergency_kill_switch for share) then
    return jsonb_build_object('state', 'paused', 'reason', 'kill_switch', 'retryAt', clock_time + interval '5 minutes');
  end if;
  if kodnexus_private.research_subject(scope_id, job.lead_id) is null then
    return jsonb_build_object('state', 'blocked', 'reason', 'lead_unavailable');
  end if;
  perform pg_advisory_xact_lock(hashtextextended(scope_id::text || ':research:' || provider_key, 0));
  select until_at into blocked_until from kodnexus_private.research_provider_cooldowns
    where workspace_id = scope_id and provider = provider_key and until_at > clock_time;
  for quota in select * from public.ai_provider_quotas where workspace_id = scope_id and provider = provider_key
    order by window_type for update loop
    checked_ids := array_append(checked_ids, quota.id);
    configured := configured or (quota.window_type in ('day', 'month') and (quota.requests_limit is not null or quota.tokens_limit is not null));
    if quota.resets_at is null or quota.resets_at <= clock_time then
      next_reset := case quota.window_type
        when 'minute' then date_trunc('minute', clock_time, 'UTC') + interval '1 minute'
        when 'day' then date_trunc('day', clock_time, 'UTC') + interval '24 hours'
        else (date_trunc('month', clock_time at time zone 'UTC') + interval '1 month') at time zone 'UTC' end;
      update public.ai_provider_quotas set resets_at = next_reset,
        requests_used = case when quota.resets_at is null then requests_used else 0 end,
        tokens_used = case when quota.resets_at is null then tokens_used else 0 end
        where id = quota.id returning * into quota;
    end if;
    if quota.requests_used >= coalesce(quota.requests_limit, 9007199254740991)
      or quota.tokens_used + token_budget > coalesce(quota.tokens_limit, 9007199254740991) then
      blocked_until := greatest(blocked_until, quota.resets_at);
    end if;
  end loop;
  if not configured then return jsonb_build_object('state', 'blocked', 'reason', 'quota_unconfigured'); end if;
  if blocked_until is not null then return jsonb_build_object('state', 'paused', 'reason', 'quota', 'retryAt', blocked_until); end if;
  update public.ai_provider_quotas set requests_used = requests_used + 1, tokens_used = tokens_used + token_budget
    where id = any(checked_ids);
  update public.research_jobs set reserved_providers = array_append(reserved_providers, provider_key),
    lease_expires_at = clock_timestamp() + interval '150 seconds' where id = job.id;
  perform kodnexus_private.research_audit(scope_id, job.lead_id, 'quota_reserved',
    jsonb_build_object('jobId', job.id, 'provider', provider_key, 'tokens', token_budget));
  return jsonb_build_object('state', 'reserved');
end;
$$;

create function public.retry_research_work(scope_id uuid, target_job_id uuid, token uuid, reason text,
  retry_at timestamptz, rate_limited_provider text default null, release_job boolean default true)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare job public.research_jobs; reserve_only boolean; next_time timestamptz;
begin
  job := kodnexus_private.research_fence(scope_id, target_job_id, token);
  if reason is null or reason not in ('quota', 'quota_unconfigured', 'kill_switch', 'lead_unavailable', 'no_evidence',
    'rate_limited', 'provider_unavailable', 'provider_rejected', 'invalid_output') then
    raise exception 'Invalid research failure reason' using errcode = '23514';
  end if;
  if rate_limited_provider is not null and reason = 'rate_limited' and retry_at is not null
    and rate_limited_provider = any(job.reserved_providers) then
    perform pg_advisory_xact_lock(hashtextextended(scope_id::text || ':research:' || rate_limited_provider, 0));
    insert into kodnexus_private.research_provider_cooldowns values (scope_id, rate_limited_provider, retry_at)
    on conflict (workspace_id, provider) do update set until_at = greatest(research_provider_cooldowns.until_at, excluded.until_at);
    perform kodnexus_private.research_audit(scope_id, job.lead_id, 'rate_limited',
      jsonb_build_object('jobId', job.id, 'provider', rate_limited_provider, 'retryAt', retry_at));
  end if;
  if not release_job then return jsonb_build_object('state', 'running'); end if;
  reserve_only := cardinality(job.reserved_providers) = 0 and reason in ('quota', 'quota_unconfigured', 'kill_switch');
  next_time := case when retry_at is not null then greatest(retry_at,
    clock_timestamp() + make_interval(secs => 15 * (2 ^ greatest(job.attempt_count - 1, 0))::integer)) end;
  update public.research_jobs set
    status = case when next_time is not null and (job.attempt_count < 3 or reserve_only) then 'queued' else 'failed' end,
    attempt_count = case when reserve_only then job.attempt_count - 1 else job.attempt_count end,
    next_attempt_at = coalesce(next_time, clock_timestamp()), lease_token = null, lease_expires_at = null,
    reserved_providers = '{}', error_code = reason, updated_at = now()
    where id = job.id returning * into job;
  perform kodnexus_private.research_audit(scope_id, job.lead_id, case when job.status = 'queued' then 'retry' else 'failed' end,
    jsonb_build_object('jobId', job.id, 'reason', reason, 'retryAt', next_time));
  return jsonb_build_object('state', job.status);
end;
$$;

create function public.persist_research_result(scope_id uuid, target_job_id uuid, token uuid,
  provider_key text, model_name text, result jsonb, evidence jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare job public.research_jobs; saved_id uuid; subject jsonb; confidence integer;
begin
  job := kodnexus_private.research_fence(scope_id, target_job_id, token);
  if provider_key is null or not (provider_key = any(job.reserved_providers)) then
    raise exception 'Research provider must reserve quota' using errcode = '23514';
  end if;
  if not exists (select 1 from public.workspaces where id = scope_id and not emergency_kill_switch for share) then
    return jsonb_build_object('state', 'paused', 'reason', 'kill_switch');
  end if;
  perform 1 from public.leads where workspace_id = scope_id and id = job.lead_id for update;
  subject := kodnexus_private.research_subject(scope_id, job.lead_id);
  if subject is null then return jsonb_build_object('state', 'blocked', 'reason', 'lead_unavailable'); end if;
  confidence := (result->>'confidenceScore')::integer;
  if evidence->>'coverage' is distinct from 'website_and_registry' and evidence->>'coverage' is distinct from 'website_only' then
    confidence := least(confidence, 55);
  end if;
  insert into public.company_research (workspace_id, lead_id, summary, pain_points, tech_stack_signals, buying_triggers,
    recommended_angle, target_personas, opportunity_score, confidence_score, provider, model, source_urls, raw_evidence_json)
  values (scope_id, job.lead_id, result->>'summary', array(select jsonb_array_elements_text(result->'painPoints')),
    array(select jsonb_array_elements_text(result->'techStackSignals')), array(select jsonb_array_elements_text(result->'buyingTriggers')),
    result->>'recommendedAngle', array(select jsonb_array_elements_text(result->'targetPersonas')),
    (result->>'opportunityScore')::integer, confidence, provider_key, model_name,
    array(select distinct source->>'url' from jsonb_array_elements(evidence->'sources') as source order by 1), evidence)
  on conflict (workspace_id, lead_id) do update set summary = excluded.summary, pain_points = excluded.pain_points,
    tech_stack_signals = excluded.tech_stack_signals, buying_triggers = excluded.buying_triggers,
    recommended_angle = excluded.recommended_angle, target_personas = excluded.target_personas,
    opportunity_score = excluded.opportunity_score, confidence_score = excluded.confidence_score, provider = excluded.provider,
    model = excluded.model, source_urls = excluded.source_urls, raw_evidence_json = excluded.raw_evidence_json, updated_at = now()
  returning id into saved_id;
  update public.leads set opportunity_score = (result->>'opportunityScore')::integer, confidence_score = confidence,
    pipeline_stage = case when pipeline_stage in ('Newly Discovered', 'Contact Pending') then 'Researched' else pipeline_stage end
    where workspace_id = scope_id and id = job.lead_id;
  insert into public.lead_activity_events (workspace_id, lead_id, event_type, description)
    values (scope_id, job.lead_id, 'research_completed', 'AI research saved for human review');
  update public.research_jobs set status = 'completed', lease_token = null, lease_expires_at = null,
    reserved_providers = '{}', updated_at = now() where id = job.id;
  perform kodnexus_private.research_audit(scope_id, job.lead_id, 'completed',
    jsonb_build_object('jobId', job.id, 'researchId', saved_id, 'provider', provider_key, 'model', model_name));
  return jsonb_build_object('state', 'completed', 'researchId', saved_id);
end;
$$;

revoke all on function kodnexus_private.research_subject(uuid, uuid), kodnexus_private.research_audit(uuid, uuid, text, jsonb),
  kodnexus_private.research_fence(uuid, uuid, uuid), public.enqueue_research_job(uuid, uuid),
  public.claim_research_work(uuid), public.reserve_research_quota(uuid, uuid, uuid, text, integer),
  public.retry_research_work(uuid, uuid, uuid, text, timestamptz, text, boolean),
  public.persist_research_result(uuid, uuid, uuid, text, text, jsonb, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.enqueue_research_job(uuid, uuid) to authenticated;
grant execute on function public.claim_research_work(uuid), public.reserve_research_quota(uuid, uuid, uuid, text, integer),
  public.retry_research_work(uuid, uuid, uuid, text, timestamptz, text, boolean),
  public.persist_research_result(uuid, uuid, uuid, text, text, jsonb, jsonb) to service_role;

commit;
