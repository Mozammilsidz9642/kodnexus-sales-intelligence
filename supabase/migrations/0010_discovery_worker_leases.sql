begin;

alter table public.discovery_jobs
  add column lease_token uuid,
  add column lease_expires_at timestamptz,
  add column revision integer not null default 0 check (revision >= 0),
  add column attempt_count integer not null default 0 check (attempt_count >= 0),
  add column next_attempt_at timestamptz,
  add constraint discovery_lease_pair check ((lease_token is null) = (lease_expires_at is null));

-- Time comparisons belong in the claim query. A partial index predicate must be immutable.
create index discovery_worker_claim_idx on public.discovery_jobs (workspace_id, status, next_attempt_at, lease_expires_at, updated_at, id)
  where status in ('queued', 'running', 'paused');

create table public.lead_source_records (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete restrict,
  lead_id uuid not null,
  provider_key text not null check (provider_key ~ '^[a-z0-9][a-z0-9_-]*$'),
  external_id text not null check (btrim(external_id) <> ''),
  source_url text,
  metadata_json jsonb not null default '{}' check (jsonb_typeof(metadata_json) = 'object'),
  created_at timestamptz not null default now(),
  unique (workspace_id, provider_key, external_id),
  foreign key (workspace_id, lead_id) references public.leads (workspace_id, id) on delete cascade
);
create index lead_source_records_lead_idx on public.lead_source_records (workspace_id, lead_id);
alter table public.lead_source_records enable row level security;
revoke all on public.lead_source_records from public, anon, authenticated, service_role;
grant select on public.lead_source_records to authenticated;
create policy lead_source_records_read_members on public.lead_source_records for select to authenticated
  using (kodnexus_private.current_workspace_role(workspace_id) is not null);

-- A single credential can serve multiple workspaces. Coordinate pacing without storing the key.
create table kodnexus_private.discovery_provider_pacing (
  credential_hash text primary key check (credential_hash ~ '^[0-9a-f]{64}$'),
  next_request_at timestamptz not null
);
revoke all on kodnexus_private.discovery_provider_pacing from public, anon, authenticated, service_role;

create function kodnexus_private.discovery_worker_audit(job public.discovery_jobs, event_name text, details jsonb default '{}') returns void
language sql set search_path = '' as $$
  insert into public.audit_logs (workspace_id, action, entity_type, entity_id, metadata_json)
  values (job.workspace_id, 'discovery.worker.' || event_name, 'discovery_job', job.id,
    jsonb_build_object('jobId', job.id, 'campaignId', job.campaign_id, 'provider', 'companies_house',
      'attempt', job.attempt_count, 'pages', coalesce(job.checkpoint_json->'pages', '0'),
      'imported', coalesce(job.checkpoint_json->'imported', '0'), 'matched', coalesce(job.checkpoint_json->'matched', '0')) || details);
$$;

create function kodnexus_private.discovery_worker_source(job public.discovery_jobs) returns uuid
language sql stable set search_path = '' as $$
  select s.id from public.data_sources s
  where s.workspace_id = job.workspace_id and replace(s.provider_key, '-', '_') = 'companies_house' and s.is_enabled
    and exists (select 1 from unnest(s.geo_scope) as scope where lower(btrim(scope)) in
      ('united kingdom', 'uk', 'gb', 'gbr', 'great britain', 'worldwide', 'global', '*'))
    and exists (select 1 from jsonb_array_elements(case
      when jsonb_typeof(job.config_snapshot_json->'usableSources') = 'array' then job.config_snapshot_json->'usableSources'
      else '[]'::jsonb end) as allowed where allowed->>'providerKey' = s.provider_key
      and allowed->'countries' ? 'United Kingdom')
  order by s.id limit 1;
$$;

create function kodnexus_private.discovery_worker_target(job public.discovery_jobs) returns integer
language sql stable set search_path = '' as $$
  select least(c.daily_target, 75, case when jsonb_typeof(job.config_snapshot_json->'dailyTarget') = 'number'
    then greatest(1, (job.config_snapshot_json->>'dailyTarget')::numeric) else c.daily_target end)::integer
  from public.campaigns c
  join public.icp_profiles i on (i.workspace_id, i.id) = (c.workspace_id, c.icp_id)
  join public.company_offerings o on (o.workspace_id, o.id) = (c.workspace_id, c.offering_id)
  where c.workspace_id = job.workspace_id and c.id = job.campaign_id and c.status = 'Active'
    and not c.is_paused_manually and o.is_active and c.discovery_mode <> 'Manual'
    and job.config_snapshot_json->>'icpId' = i.id::text
    and job.config_snapshot_json->>'offeringId' = o.id::text
    and exists (select 1 from jsonb_array_elements_text(case when jsonb_typeof(i.filters_json->'countries') = 'array'
      then i.filters_json->'countries' else '[]'::jsonb end) as selected
      where lower(btrim(selected)) in ('united kingdom', 'uk', 'gb', 'gbr', 'great britain'))
    and not exists (select 1 from unnest(array['industries', 'subIndustries', 'designations', 'keywords', 'signals']) as filter
      where coalesce(i.filters_json->filter, '[]') <> coalesce(job.config_snapshot_json->filter, '[]'))
    and i.filters_json->'companySize' is not distinct from job.config_snapshot_json->'companySize'
    and i.filters_json->'companyType' is not distinct from job.config_snapshot_json->'companyType';
$$;

create function kodnexus_private.discovery_worker_fence(scope_id uuid, target_job_id uuid, token uuid, expected_revision integer)
returns public.discovery_jobs language plpgsql set search_path = '' as $$
declare job public.discovery_jobs;
begin
  select * into job from public.discovery_jobs where workspace_id = scope_id and id = target_job_id for update;
  if not found or job.status <> 'running' or token is null or job.lease_token is distinct from token
    or job.revision is distinct from expected_revision or job.lease_expires_at <= clock_timestamp() then
    raise exception 'STALE_DISCOVERY_LEASE' using errcode = '40001';
  end if;
  return job;
end;
$$;

create function kodnexus_private.discovery_worker_release(job public.discovery_jobs, result_status text, reason text, retry_seconds integer default null)
returns jsonb language plpgsql set search_path = '' as $$
declare saved public.discovery_jobs;
begin
  update public.discovery_jobs j set status = result_status, current_stage = result_status,
    lease_token = null, lease_expires_at = null, revision = j.revision + 1,
    attempt_count = case when job.status = 'running' and (result_status = 'paused' or reason = 'Provider backoff')
      then greatest(0, j.attempt_count - 1) else j.attempt_count end,
    next_attempt_at = case when retry_seconds is not null then clock_timestamp() + make_interval(secs => retry_seconds) end,
    error_message = reason, progress_pct = case when result_status = 'completed' then 100 else least(j.progress_pct, 99) end
  where j.workspace_id = job.workspace_id and j.id = job.id returning * into saved;
  perform kodnexus_private.discovery_worker_audit(saved, case when result_status = 'queued' then 'retried' else result_status end,
    jsonb_build_object('reason', reason));
  return jsonb_build_object('state', result_status);
end;
$$;

create function public.claim_discovery_work(scope_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare job public.discovery_jobs; target integer;
begin
  select j.* into job from public.discovery_jobs j
  where j.workspace_id = scope_id and j.config_snapshot_json->'countries' ? 'United Kingdom'
    and not (j.config_snapshot_json->'countries' ? 'India')
    and exists (select 1 from jsonb_array_elements(case when jsonb_typeof(j.config_snapshot_json->'usableSources') = 'array'
      then j.config_snapshot_json->'usableSources' else '[]'::jsonb end) as source
      where replace(source->>'providerKey', '-', '_') = 'companies_house' and source->'countries' ? 'United Kingdom')
    and ((j.status = 'running' and (j.lease_expires_at is null or j.lease_expires_at <= clock_timestamp()))
      or (j.status in ('queued', 'paused') and not j.is_paused_manually
        and (j.next_attempt_at is null or j.next_attempt_at <= clock_timestamp())
        and kodnexus_private.discovery_worker_target(j) is not null
        and kodnexus_private.discovery_worker_source(j) is not null
        and (j.error_message is distinct from 'Source quota exhausted' or exists (
          select 1 from public.data_sources s where s.id = kodnexus_private.discovery_worker_source(j)
            and s.quota_used < 2147483647 and (s.quota_limit is null or s.quota_used < s.quota_limit)))))
  order by j.updated_at, j.id limit 1 for update of j skip locked;
  if not found then return jsonb_build_object('state', 'idle'); end if;
  target := kodnexus_private.discovery_worker_target(job);
  if job.is_paused_manually or target is null or kodnexus_private.discovery_worker_source(job) is null then
    return kodnexus_private.discovery_worker_release(job, 'paused', 'Campaign, source, or job paused');
  end if;
  if job.attempt_count >= 3 then
    return kodnexus_private.discovery_worker_release(job, 'failed', 'Retry budget exhausted');
  end if;
  if job.status = 'running' then
    return kodnexus_private.discovery_worker_release(job, 'queued', 'Expired lease recovered', 15 * (2 ^ greatest(job.attempt_count - 1, 0))::integer);
  end if;
  update public.discovery_jobs j set status = 'running', current_stage = 'fetching_companies_house',
    started_at = coalesce(j.started_at, clock_timestamp()), lease_token = gen_random_uuid(),
    lease_expires_at = clock_timestamp() + interval '90 seconds', revision = j.revision + 1,
    attempt_count = j.attempt_count + 1, next_attempt_at = null, error_message = null, progress_pct = least(j.progress_pct, 99)
  where j.workspace_id = scope_id and j.id = job.id returning * into job;
  perform kodnexus_private.discovery_worker_audit(job, 'claim');
  return jsonb_build_object('state', 'running', 'jobId', job.id, 'leaseToken', job.lease_token,
    'revision', job.revision, 'snapshot', job.config_snapshot_json, 'checkpoint', job.checkpoint_json, 'target', target);
end;
$$;

create function public.reserve_discovery_request(scope_id uuid, target_job_id uuid, token uuid, expected_revision integer, credential_hash text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare job public.discovery_jobs; source_id uuid; request_at timestamptz; wait_ms numeric;
begin
  job := kodnexus_private.discovery_worker_fence(scope_id, target_job_id, token, expected_revision);
  if job.current_stage = 'awaiting_provider_page' then
    raise exception 'Page already reserved' using errcode = '23514';
  end if;
  source_id := kodnexus_private.discovery_worker_source(job);
  if job.is_paused_manually or source_id is null or kodnexus_private.discovery_worker_target(job) is null then
    return kodnexus_private.discovery_worker_release(job, 'paused', 'Campaign, source, or job paused');
  end if;
  if coalesce((job.checkpoint_json->>'pages')::integer, 0) >= 3
    or coalesce((job.checkpoint_json->>'imported')::integer, 0) >= kodnexus_private.discovery_worker_target(job) then
    return kodnexus_private.discovery_worker_release(job, 'completed', null);
  end if;
  insert into kodnexus_private.discovery_provider_pacing values (credential_hash, clock_timestamp()) on conflict do nothing;
  select p.next_request_at into request_at from kodnexus_private.discovery_provider_pacing p
    where p.credential_hash = reserve_discovery_request.credential_hash for update;
  wait_ms := ceil(extract(epoch from (request_at - clock_timestamp())) * 1000);
  if wait_ms > 2000 then
    return kodnexus_private.discovery_worker_release(job, 'queued', 'Provider backoff', ceil(wait_ms / 1000.0)::integer);
  elsif wait_ms > 0 then
    return jsonb_build_object('state', 'wait', 'waitMs', wait_ms);
  end if;
  update public.data_sources s set quota_used = s.quota_used + 1 where s.workspace_id = scope_id and s.id = source_id
    and s.is_enabled and s.quota_used < 2147483647 and (s.quota_limit is null or s.quota_used < s.quota_limit);
  if not found then
    return kodnexus_private.discovery_worker_release(job, 'paused', 'Source quota exhausted', 300);
  end if;
  update kodnexus_private.discovery_provider_pacing p set next_request_at = clock_timestamp() + interval '1 second'
    where p.credential_hash = reserve_discovery_request.credential_hash;
  update public.discovery_jobs j set current_stage = 'awaiting_provider_page', revision = j.revision + 1,
    lease_expires_at = clock_timestamp() + interval '90 seconds'
    where j.workspace_id = scope_id and j.id = target_job_id returning * into job;
  return jsonb_build_object('state', 'reserved', 'revision', job.revision);
end;
$$;

create function public.persist_discovery_page(scope_id uuid, target_job_id uuid, token uuid, expected_revision integer,
  candidates jsonb, scanned integer, exhausted boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  job public.discovery_jobs; saved public.discovery_jobs; target integer; item jsonb; lead_key uuid;
  external_key text; domain text; imported integer; matched integer; pages integer; page_imported integer := 0;
begin
  job := kodnexus_private.discovery_worker_fence(scope_id, target_job_id, token, expected_revision);
  if job.current_stage <> 'awaiting_provider_page' then
    raise exception 'Page has no request reservation' using errcode = '23514';
  end if;
  target := kodnexus_private.discovery_worker_target(job);
  if job.is_paused_manually or target is null or kodnexus_private.discovery_worker_source(job) is null then
    return kodnexus_private.discovery_worker_release(job, 'paused', 'Campaign, source, or job paused');
  end if;
  if jsonb_typeof(candidates) is distinct from 'array' or scanned is null or scanned not between 0 and 25
    or jsonb_array_length(candidates) > scanned or exhausted is null or (scanned = 0 and not exhausted) then
    raise exception 'Invalid discovery page' using errcode = '23514';
  end if;
  imported := coalesce((job.checkpoint_json->>'imported')::integer, 0);
  matched := coalesce((job.checkpoint_json->>'matched')::integer, 0);
  pages := coalesce((job.checkpoint_json->>'pages')::integer, 0) + 1;
  if pages > 3 then raise exception 'Discovery page limit reached' using errcode = '23514'; end if;
  -- Serialize provenance resolution across campaigns within the same workspace.
  perform pg_advisory_xact_lock(hashtextextended('discovery-page:' || scope_id::text, 0));
  for item in select value from jsonb_array_elements(candidates) loop
    exit when imported >= target;
    external_key := item->>'externalId';
    domain := item->>'normalizedDomain';
    if jsonb_typeof(item->'externalId') is distinct from 'string' or external_key !~ '^[A-Z0-9]{1,16}$'
      or nullif(btrim(item->>'companyName'), '') is null then
      raise exception 'Invalid Companies House candidate' using errcode = '23514';
    end if;
    select r.lead_id into lead_key from public.lead_source_records r where r.workspace_id = scope_id
      and r.provider_key = 'companies_house' and r.external_id = external_key;
    if found then matched := matched + 1; continue; end if;

    insert into public.leads (workspace_id, campaign_id, company_name, website_url, normalized_domain, country,
      region_state, city, industry, pipeline_stage, legal_eligibility)
    values (scope_id, job.campaign_id, item->>'companyName', item->>'websiteUrl', domain, 'United Kingdom',
      item->>'region', item->>'city', item->>'industry', 'Contact Pending', 'Unknown')
    on conflict (workspace_id, normalized_domain) do nothing returning id into lead_key;
    if found then imported := imported + 1; page_imported := page_imported + 1;
    else
      select l.id into strict lead_key from public.leads l where l.workspace_id = scope_id and l.normalized_domain = domain;
      matched := matched + 1;
    end if;
    insert into public.lead_source_records (workspace_id, lead_id, provider_key, external_id, source_url, metadata_json)
    values (scope_id, lead_key, 'companies_house', external_key,
      'https://find-and-update.company-information.service.gov.uk/company/' || external_key,
      jsonb_build_object('sicCodes', coalesce(item->'sicCodes', '[]'), 'jobId', target_job_id));
  end loop;

  update public.discovery_jobs j set current_stage = 'page_persisted',
    progress_pct = greatest(j.progress_pct, least(99, floor(pages * 100.0 / 3))),
    checkpoint_json = j.checkpoint_json || jsonb_build_object('offset', coalesce((j.checkpoint_json->>'offset')::integer, 0) + scanned,
      'pages', pages, 'imported', imported, 'matched', matched),
    revision = j.revision + 1, lease_expires_at = clock_timestamp() + interval '90 seconds'
  where j.workspace_id = scope_id and j.id = target_job_id returning * into saved;
  perform kodnexus_private.discovery_worker_audit(saved, 'page_persisted', jsonb_build_object('pageImported', page_imported, 'scanned', scanned));
  if exhausted or pages >= 3 or imported >= target then
    perform kodnexus_private.discovery_worker_release(saved, 'completed', null);
    return jsonb_build_object('state', 'completed', 'checkpoint', saved.checkpoint_json);
  end if;
  return jsonb_build_object('state', 'running', 'revision', saved.revision, 'checkpoint', saved.checkpoint_json);
end;
$$;

create function public.fail_discovery_attempt(scope_id uuid, target_job_id uuid, token uuid, expected_revision integer,
  credential_hash text, reason_code text, retry_seconds integer, rate_limited boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare job public.discovery_jobs; delay_seconds integer;
begin
  job := kodnexus_private.discovery_worker_fence(scope_id, target_job_id, token, expected_revision);
  if reason_code is null or reason_code not in ('provider_rate_limited', 'provider_unavailable', 'provider_rejected', 'invalid_provider_response', 'unsupported_icp', 'worker_error') then
    raise exception 'Invalid worker failure reason' using errcode = '23514';
  end if;
  delay_seconds := greatest(15 * (2 ^ greatest(job.attempt_count - 1, 0))::integer, coalesce(retry_seconds, 0));
  if rate_limited then
    update kodnexus_private.discovery_provider_pacing p set next_request_at = greatest(p.next_request_at, clock_timestamp() + make_interval(secs => delay_seconds))
      where p.credential_hash = fail_discovery_attempt.credential_hash;
  end if;
  if job.is_paused_manually or kodnexus_private.discovery_worker_target(job) is null
    or kodnexus_private.discovery_worker_source(job) is null then
    return kodnexus_private.discovery_worker_release(job, 'paused', 'Campaign, source, or job paused');
  end if;
  if retry_seconds is null or job.attempt_count >= 3 then
    return kodnexus_private.discovery_worker_release(job, 'failed', reason_code);
  end if;
  return kodnexus_private.discovery_worker_release(job, 'queued', reason_code, delay_seconds);
end;
$$;

-- Existing authenticated PATCH grants are limited to this flag. Do not change the campaign flag.
create function kodnexus_private.request_discovery_pause() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.is_paused_manually is not distinct from old.is_paused_manually then return new; end if;
  if new.is_paused_manually and old.status = 'queued' then
    new.status := 'paused'; new.current_stage := 'paused'; new.revision := old.revision + 1;
  elsif not new.is_paused_manually and old.status = 'paused'
    and kodnexus_private.discovery_worker_target(new) is not null then
    new.status := 'queued'; new.current_stage := 'queued'; new.revision := old.revision + 1;
  end if;
  return new;
end;
$$;
create trigger request_discovery_pause before update of is_paused_manually on public.discovery_jobs
  for each row execute function kodnexus_private.request_discovery_pause();

revoke all on function kodnexus_private.discovery_worker_audit(public.discovery_jobs, text, jsonb),
  kodnexus_private.discovery_worker_source(public.discovery_jobs), kodnexus_private.discovery_worker_target(public.discovery_jobs),
  kodnexus_private.discovery_worker_fence(uuid, uuid, uuid, integer),
  kodnexus_private.discovery_worker_release(public.discovery_jobs, text, text, integer),
  kodnexus_private.request_discovery_pause() from public, anon, authenticated, service_role;
revoke all on function public.claim_discovery_work(uuid), public.reserve_discovery_request(uuid, uuid, uuid, integer, text),
  public.persist_discovery_page(uuid, uuid, uuid, integer, jsonb, integer, boolean),
  public.fail_discovery_attempt(uuid, uuid, uuid, integer, text, text, integer, boolean) from public, anon, authenticated, service_role;
grant execute on function public.claim_discovery_work(uuid), public.reserve_discovery_request(uuid, uuid, uuid, integer, text),
  public.persist_discovery_page(uuid, uuid, uuid, integer, jsonb, integer, boolean),
  public.fail_discovery_attempt(uuid, uuid, uuid, integer, text, text, integer, boolean) to service_role;

commit;
