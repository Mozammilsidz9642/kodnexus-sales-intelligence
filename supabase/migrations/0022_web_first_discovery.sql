begin;

alter table public.campaigns
  add column discovery_strategy text not null default 'registry_first' check (discovery_strategy in ('registry_first', 'web_first')),
  add column web_first_locality text check (length(btrim(web_first_locality)) between 1 and 80);
grant insert (discovery_strategy, web_first_locality), update (discovery_strategy, web_first_locality)
  on public.campaigns to authenticated;

-- Snapshots come from the saved campaign for both operator and scheduler jobs.
create function kodnexus_private.stamp_discovery_strategy() returns trigger
language plpgsql security definer set search_path = '' as $$
declare strategy text; locality text;
begin
  select c.discovery_strategy, c.web_first_locality into strategy, locality
    from public.campaigns c where (c.workspace_id, c.id) = (new.workspace_id, new.campaign_id);
  if not found then return new; end if;
  new.config_snapshot_json := new.config_snapshot_json || jsonb_build_object(
    'discoveryStrategy', strategy, 'webFirstLocality', locality);
  return new;
end;
$$;
revoke all on function kodnexus_private.stamp_discovery_strategy() from public, anon, authenticated, service_role;
create trigger stamp_discovery_strategy before insert on public.discovery_jobs
  for each row execute function kodnexus_private.stamp_discovery_strategy();

create function public.reserve_web_first_search(scope_id uuid, target_job_id uuid, token uuid, expected_revision integer,
  retry_seconds integer default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare job public.discovery_jobs; budget kodnexus_private.website_search_budget; monthly_window date;
  current_time_utc timestamptz; source_id uuid;
begin
  job := kodnexus_private.discovery_worker_fence(scope_id, target_job_id, token, expected_revision);
  if job.config_snapshot_json->>'discoveryStrategy' is distinct from 'web_first' then
    raise exception 'Requires Web-First discovery' using errcode = '23514';
  end if;
  source_id := kodnexus_private.discovery_worker_source(job);
  if job.is_paused_manually or kodnexus_private.discovery_worker_target(job) is null
    or source_id is null
    or not exists (select 1 from public.workspaces where id = scope_id and not emergency_kill_switch)
  then return kodnexus_private.discovery_worker_release(job, 'paused', 'Campaign, source, or job paused'); end if;

  if retry_seconds is not null then
    if job.current_stage <> 'awaiting_provider_page' or retry_seconds < 1 then
      raise exception 'Invalid Web-First retry' using errcode = '23514';
    end if;
    update kodnexus_private.website_search_budget set next_request_at = greatest(next_request_at,
      clock_timestamp() + make_interval(secs => least(retry_seconds, 86400))) where singleton;
    if job.attempt_count >= 3 then
      return kodnexus_private.discovery_worker_release(job, 'failed', 'Tavily provider unavailable');
    end if;
    return kodnexus_private.discovery_worker_release(job, 'queued', 'Tavily provider unavailable', least(retry_seconds, 86400));
  end if;
  if job.current_stage = 'awaiting_provider_page' then
    raise exception 'Page already reserved' using errcode = '23514';
  end if;
  if coalesce((job.checkpoint_json->>'pages')::integer, 0) >= 1 then
    return kodnexus_private.discovery_worker_release(job, 'completed', null);
  end if;
  if not exists (select 1 from public.data_sources s where s.workspace_id = scope_id and s.id = source_id
    and s.is_enabled and s.quota_used < 2147483647 and (s.quota_limit is null or s.quota_used < s.quota_limit))
  then return kodnexus_private.discovery_worker_release(job, 'paused', 'Source quota exhausted', 300); end if;

  monthly_window := date_trunc('month', clock_timestamp() at time zone 'UTC')::date;
  insert into kodnexus_private.website_search_budget (credit_month, reserved_searches)
    values (monthly_window, 0) on conflict (singleton) do nothing;
  select * into budget from kodnexus_private.website_search_budget where singleton for update;
  current_time_utc := clock_timestamp();
  monthly_window := date_trunc('month', current_time_utc at time zone 'UTC')::date;
  if budget.credit_month = monthly_window and budget.reserved_searches >= 900 then
    return kodnexus_private.discovery_worker_release(job, 'queued', 'Provider backoff',
      greatest(1, ceil(extract(epoch from ((monthly_window + interval '1 month') at time zone 'UTC') - current_time_utc))::int));
  end if;
  if budget.next_request_at > current_time_utc then
    return kodnexus_private.discovery_worker_release(job, 'queued', 'Provider backoff',
      greatest(1, ceil(extract(epoch from budget.next_request_at - current_time_utc))::int));
  end if;
  update kodnexus_private.website_search_budget set credit_month = monthly_window,
    reserved_searches = case when budget.credit_month = monthly_window then budget.reserved_searches + 1 else 1 end,
    next_request_at = current_time_utc + interval '1 second' where singleton;
  update public.discovery_jobs j set current_stage = 'awaiting_provider_page', revision = j.revision + 1,
    lease_expires_at = clock_timestamp() + interval '90 seconds',
    checkpoint_json = j.checkpoint_json || jsonb_build_object('webFirstRegistryRequests', 0)
    where (j.workspace_id, j.id) = (scope_id, target_job_id) returning * into job;
  return jsonb_build_object('state', 'reserved', 'revision', job.revision);
end;
$$;

create function public.reserve_web_first_registry_request(scope_id uuid, target_job_id uuid, token uuid,
  expected_revision integer, credential_hash text) returns jsonb language plpgsql security definer set search_path = '' as $$
declare job public.discovery_jobs; source_id uuid; request_at timestamptz; wait_ms numeric; used integer;
begin
  job := kodnexus_private.discovery_worker_fence(scope_id, target_job_id, token, expected_revision);
  if job.config_snapshot_json->>'discoveryStrategy' is distinct from 'web_first' or job.current_stage <> 'awaiting_provider_page' then
    raise exception 'Web-First search must be reserved' using errcode = '23514';
  end if;
  source_id := kodnexus_private.discovery_worker_source(job);
  if job.is_paused_manually or source_id is null or kodnexus_private.discovery_worker_target(job) is null
    or not exists (select 1 from public.workspaces where id = scope_id and not emergency_kill_switch)
  then return kodnexus_private.discovery_worker_release(job, 'paused', 'Campaign, source, or job paused'); end if;
  used := coalesce((job.checkpoint_json->>'webFirstRegistryRequests')::integer, 5);
  if used >= 5 then raise exception 'Web-First registry request limit reached' using errcode = '23514'; end if;
  insert into kodnexus_private.discovery_provider_pacing values (credential_hash, clock_timestamp()) on conflict do nothing;
  select p.next_request_at into request_at from kodnexus_private.discovery_provider_pacing p
    where p.credential_hash = reserve_web_first_registry_request.credential_hash for update;
  wait_ms := ceil(extract(epoch from (request_at - clock_timestamp())) * 1000);
  if wait_ms > 2000 then
    return kodnexus_private.discovery_worker_release(job, 'queued', 'Provider backoff', ceil(wait_ms / 1000)::int);
  elsif wait_ms > 0 then
    return jsonb_build_object('state', 'wait', 'waitMs', wait_ms);
  end if;
  update public.data_sources s set quota_used = s.quota_used + 1 where s.workspace_id = scope_id and s.id = source_id
    and s.is_enabled and s.quota_used < 2147483647 and (s.quota_limit is null or s.quota_used < s.quota_limit);
  if not found then return kodnexus_private.discovery_worker_release(job, 'paused', 'Source quota exhausted', 300); end if;
  update kodnexus_private.discovery_provider_pacing p set next_request_at = clock_timestamp() + interval '1 second'
    where p.credential_hash = reserve_web_first_registry_request.credential_hash;
  update public.discovery_jobs j set checkpoint_json = j.checkpoint_json || jsonb_build_object('webFirstRegistryRequests', used + 1)
    where (j.workspace_id, j.id) = (scope_id, target_job_id);
  return jsonb_build_object('state', 'reserved');
end;
$$;

-- Keep legacy ingestion and provenance handling, and enforce additional Web-First ownership checks under its own workspace lock.
alter function public.persist_discovery_page(uuid, uuid, uuid, integer, jsonb, integer, boolean) rename to persist_registry_discovery_page;
alter function public.persist_registry_discovery_page(uuid, uuid, uuid, integer, jsonb, integer, boolean) set schema kodnexus_private;
revoke all on function kodnexus_private.persist_registry_discovery_page(uuid, uuid, uuid, integer, jsonb, integer, boolean)
  from public, anon, authenticated, service_role;

create function public.persist_discovery_page(scope_id uuid, target_job_id uuid, token uuid, expected_revision integer,
  candidates jsonb, scanned integer, exhausted boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare job public.discovery_jobs; item jsonb; lead_key uuid; target integer;
  imported integer := 0; matched integer := 0; skipped integer := 0;
begin
  job := kodnexus_private.discovery_worker_fence(scope_id, target_job_id, token, expected_revision);
  if job.config_snapshot_json->>'discoveryStrategy' is distinct from 'web_first' then
    return kodnexus_private.persist_registry_discovery_page(scope_id, target_job_id, token, expected_revision, candidates, scanned, exhausted);
  end if;
  if not exists (select 1 from public.workspaces where id = scope_id and not emergency_kill_switch) then
    return kodnexus_private.discovery_worker_release(job, 'paused', 'Workspace kill switch');
  end if;
  if jsonb_typeof(candidates) is distinct from 'array' or scanned is null or scanned not between 0 and 5
    or jsonb_array_length(candidates) > scanned or exhausted is distinct from true
    or jsonb_array_length(candidates) > coalesce((job.checkpoint_json->>'webFirstRegistryRequests')::int, 0)
    or exists (
      select 1 from jsonb_array_elements(candidates) as entry(payload) where
        jsonb_typeof(payload->'externalId') is distinct from 'string'
        or coalesce(payload->>'externalId', '') !~ '^([0-9]{8}|[A-Z]{2}[0-9]{6})$'
        or nullif(btrim(payload->>'companyName'), '') is null
        or coalesce(payload->>'websiteUrl', '') !~ '^https://([a-z0-9-]+\.)+[a-z][a-z0-9-]*$'
        or length(payload->>'websiteUrl') > 261
        or payload->>'normalizedDomain' is distinct from regexp_replace(substr(payload->>'websiteUrl', 9), '^(www\.)+', '')
        or coalesce(payload->>'normalizedDomain', '') !~ '^([a-z0-9-]+\.)+[a-z][a-z0-9-]*$'
        or length(payload->>'websiteSourceUrl') > 512
        or coalesce(payload->>'websiteSourceUrl', '') ~ '[[:space:]?#]'
        or not starts_with(coalesce(payload->>'websiteSourceUrl', ''), (payload->>'websiteUrl') || '/'))
  then raise exception 'Invalid verified Web-First page' using errcode = '23514'; end if;

  if job.current_stage <> 'awaiting_provider_page' or job.checkpoint_json->'webFirstRegistryRequests' is null then
    raise exception 'Web-First search must be reserved' using errcode = '23514';
  end if;
  target := kodnexus_private.discovery_worker_target(job);
  if job.is_paused_manually or target is null or kodnexus_private.discovery_worker_source(job) is null then
    return kodnexus_private.discovery_worker_release(job, 'paused', 'Campaign, source, or job paused');
  end if;
  -- Share the Registry-First ingestion lock. Domain collisions with manual inserts are skipped by ON CONFLICT.
  perform pg_advisory_xact_lock(hashtextextended('discovery-page:' || scope_id::text, 0));
  for item in select value from jsonb_array_elements(candidates) loop
    exit when imported >= target;
    if exists (select 1 from jsonb_array_elements(candidates) other
      where (other->>'externalId' <> item->>'externalId' and other->>'normalizedDomain' = item->>'normalizedDomain')
        or (other->>'externalId' = item->>'externalId' and other->>'normalizedDomain' <> item->>'normalizedDomain'))
    then skipped := skipped + 1; continue; end if;

    select r.lead_id into lead_key from public.lead_source_records r
      where (r.workspace_id, r.provider_key, r.external_id) = (scope_id, 'companies_house', item->>'externalId');
    if found then
      matched := matched + 1;
      if not exists (select 1 from public.leads l where (l.workspace_id, l.id, l.normalized_domain, l.website_url) =
        (scope_id, lead_key, item->>'normalizedDomain', item->>'websiteUrl')) then continue; end if;
    else
      insert into public.leads (workspace_id, campaign_id, company_name, website_url, normalized_domain, country,
        region_state, city, industry, pipeline_stage, legal_eligibility)
      values (scope_id, job.campaign_id, item->>'companyName', item->>'websiteUrl', item->>'normalizedDomain', 'United Kingdom',
        item->>'region', item->>'city', item->>'industry', 'Contact Pending', 'Unknown')
      on conflict (workspace_id, normalized_domain) do nothing returning id into lead_key;
      if not found then skipped := skipped + 1; continue; end if;
      imported := imported + 1;
      insert into public.lead_source_records (workspace_id, lead_id, provider_key, external_id, source_url, metadata_json)
      values (scope_id, lead_key, 'companies_house', item->>'externalId',
        'https://find-and-update.company-information.service.gov.uk/company/' || (item->>'externalId'),
        jsonb_strip_nulls(jsonb_build_object('jobId', target_job_id, 'sicCodes', coalesce(item->'sicCodes', '[]'),
          'webFirstProofUrl', item->>'websiteSourceUrl',
          'registered_office_street', left(item->>'registered_office_street', 160),
          'registered_office_postcode', case when item->>'registered_office_postcode' ~ '^(GIR|[A-Z]{1,2}[0-9][A-Z0-9]?) [0-9][A-Z]{2}$'
            then item->>'registered_office_postcode' end)));
    end if;
    insert into public.lead_source_records (workspace_id, lead_id, provider_key, external_id, source_url, metadata_json)
    values (scope_id, lead_key, 'tavily_web_first', item->>'externalId', item->>'websiteSourceUrl',
      jsonb_build_object('jobId', target_job_id, 'websiteUrl', item->>'websiteUrl'))
    on conflict (workspace_id, provider_key, external_id) do nothing;
  end loop;

  update public.discovery_jobs j set current_stage = 'page_persisted',
    checkpoint_json = j.checkpoint_json || jsonb_build_object('offset', scanned, 'pages', 1, 'imported', imported,
      'matched', matched, 'domainConflicts', skipped)
    where (j.workspace_id, j.id) = (scope_id, target_job_id) returning * into job;
  perform kodnexus_private.discovery_worker_audit(job, 'page_persisted',
    jsonb_build_object('strategy', 'web_first', 'scanned', scanned, 'pageImported', imported, 'domainConflicts', skipped));
  perform kodnexus_private.discovery_worker_release(job, 'completed', null);
  return jsonb_build_object('state', 'completed', 'checkpoint', job.checkpoint_json, 'domainConflicts', skipped);
end;
$$;

revoke all on function public.reserve_web_first_search(uuid, uuid, uuid, integer, integer),
  public.reserve_web_first_registry_request(uuid, uuid, uuid, integer, text),
  public.persist_discovery_page(uuid, uuid, uuid, integer, jsonb, integer, boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.reserve_web_first_search(uuid, uuid, uuid, integer, integer),
  public.reserve_web_first_registry_request(uuid, uuid, uuid, integer, text),
  public.persist_discovery_page(uuid, uuid, uuid, integer, jsonb, integer, boolean) to service_role;

commit;
