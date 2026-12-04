begin;

alter table kodnexus_private.research_website_cache
  add column lookup_outcome text check (lookup_outcome in ('matched', 'no_candidates', 'fetch_failed', 'identity_mismatch', 'provider_error')),
  add column candidate_count integer check (candidate_count between 0 and 9),
  add column failure_detail text check (failure_detail in ('page_unavailable', 'registration_conflict', 'identity_not_proven',
    'no_eligible_urls', 'search_unconfigured', 'search_deferred', 'search_failed')),
  add column ttl_seconds integer check (ttl_seconds in (900, 86400, 2592000)),
  add column landing_paths text[] not null default '{}' check (cardinality(landing_paths) <= 5);

alter function public.research_website_lookup(uuid, uuid, uuid, text, text, boolean, integer) set schema kodnexus_private;
revoke all on function kodnexus_private.research_website_lookup(uuid, uuid, uuid, text, text, boolean, integer)
  from public, anon, authenticated, service_role;

create function public.research_website_lookup(scope_id uuid, target_job_id uuid, token uuid,
  operation text, website text default null, searched boolean default false, retry_seconds integer default null,
  diagnostics jsonb default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  result jsonb; company text; cache kodnexus_private.research_website_cache;
  outcome text := diagnostics->>'lookupOutcome'; candidates text := diagnostics->>'candidateCount';
  detail text := diagnostics->>'failureDetail'; ttl integer; paths text[];
begin
  result := kodnexus_private.research_website_lookup(scope_id, target_job_id, token, operation, website, searched, retry_seconds);
  if result->>'state' not in ('hit', 'negative', 'saved') then return result; end if;
  select r.external_id into company from public.research_jobs j
    join public.lead_source_records r using (workspace_id, lead_id)
    where (j.workspace_id, j.id, r.provider_key) = (scope_id, target_job_id, 'companies_house')
      and r.external_id ~ '^[A-Z0-9]{1,16}$' order by r.external_id limit 1;

  if operation = 'save' then
    if diagnostics is not null then
      if jsonb_typeof(diagnostics) is distinct from 'object'
        or outcome is null or outcome not in ('matched', 'no_candidates', 'fetch_failed', 'identity_mismatch', 'provider_error')
        or (outcome = 'matched') is distinct from (website is not null)
        or candidates is null or candidates !~ '^[0-9]$'
        or (outcome = 'matched') is distinct from (detail is null)
        or jsonb_typeof(diagnostics->'landingPaths') is distinct from 'array'
      then raise exception 'Invalid website diagnostics' using errcode = '23514'; end if;
      paths := array(select jsonb_array_elements_text(diagnostics->'landingPaths'));
      if cardinality(paths) > 5 or (website is null and cardinality(paths) > 0)
        or exists (select 1 from unnest(paths) path where path is null or path !~*
          '^/(about(-us)?|contact(-us)?|privacy(-policy|-notice)?|legal(-notice)?|terms(-and-conditions|-of-use)?|company-information|imprint|team)/?$')
      then raise exception 'Invalid website landing paths' using errcode = '23514'; end if;
      ttl := case outcome when 'matched' then 2592000 when 'fetch_failed' then 900 when 'provider_error' then 900 else 86400 end;
    end if;
    update kodnexus_private.research_website_cache c set lookup_outcome = outcome, candidate_count = candidates::integer,
      failure_detail = detail, ttl_seconds = ttl, landing_paths = coalesce(paths, '{}'),
      expires_at = coalesce(clock_timestamp() + make_interval(secs => ttl), c.expires_at)
      where (c.workspace_id, c.company_number) = (scope_id, company);
    return result;
  end if;

  select * into cache from kodnexus_private.research_website_cache
    where (workspace_id, company_number) = (scope_id, company);
  if cache.lookup_outcome is null then return result; end if;
  return result || jsonb_build_object('lookupOutcome', cache.lookup_outcome, 'landingPaths', cache.landing_paths);
end;
$$;
revoke all on function public.research_website_lookup(uuid, uuid, uuid, text, text, boolean, integer, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.research_website_lookup(uuid, uuid, uuid, text, text, boolean, integer, jsonb) to service_role;

alter function public.persist_discovery_page(uuid, uuid, uuid, integer, jsonb, integer, boolean) set schema kodnexus_private;
revoke all on function kodnexus_private.persist_discovery_page(uuid, uuid, uuid, integer, jsonb, integer, boolean)
  from public, anon, authenticated, service_role;

create function public.persist_discovery_page(scope_id uuid, target_job_id uuid, token uuid, expected_revision integer,
  candidates jsonb, scanned integer, exhausted boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare saved jsonb;
begin
  saved := kodnexus_private.persist_discovery_page(scope_id, target_job_id, token, expected_revision, candidates, scanned, exhausted);
  if saved->>'state' not in ('running', 'completed') then return saved; end if;
  update public.lead_source_records r set metadata_json = r.metadata_json || jsonb_strip_nulls(jsonb_build_object(
    'registered_office_street', case when jsonb_typeof(item->'registered_office_street') = 'string'
      and length(item->>'registered_office_street') between 1 and 160 then item->>'registered_office_street' end,
    'registered_office_postcode', case when item->>'registered_office_postcode' ~ '^(GIR|[A-Z]{1,2}[0-9][A-Z0-9]?) [0-9][A-Z]{2}$'
      then item->>'registered_office_postcode' end
  ))
  from jsonb_array_elements(candidates) as rows(item)
  where r.workspace_id = scope_id and r.provider_key = 'companies_house' and r.external_id = item->>'externalId'
    and r.metadata_json->>'jobId' = target_job_id::text
    and (item ? 'registered_office_street' or item ? 'registered_office_postcode');
  return saved;
end;
$$;
revoke all on function public.persist_discovery_page(uuid, uuid, uuid, integer, jsonb, integer, boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.persist_discovery_page(uuid, uuid, uuid, integer, jsonb, integer, boolean) to service_role;

alter function public.persist_research_result(uuid, uuid, uuid, text, text, jsonb, jsonb) rename to persist_routed_research_result;
alter function public.persist_routed_research_result(uuid, uuid, uuid, text, text, jsonb, jsonb) set schema kodnexus_private;
revoke all on function kodnexus_private.persist_routed_research_result(uuid, uuid, uuid, text, text, jsonb, jsonb)
  from public, anon, authenticated, service_role;

create function public.persist_research_result(scope_id uuid, target_job_id uuid, token uuid,
  provider_key text, model_name text, result jsonb, evidence jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare job public.research_jobs; saved jsonb; before_count integer; after_count integer;
begin
  job := kodnexus_private.research_fence(scope_id, target_job_id, token);
  select count(*) into before_count from public.lead_contacts
    where (workspace_id, lead_id) = (scope_id, job.lead_id) and public_source_evidence is not null;
  saved := kodnexus_private.persist_routed_research_result(scope_id, target_job_id, token, provider_key, model_name, result, evidence);
  if saved->>'state' is distinct from 'completed' then return saved; end if;
  select count(*) into after_count from public.lead_contacts
    where (workspace_id, lead_id) = (scope_id, job.lead_id) and public_source_evidence is not null;
  return saved || jsonb_build_object('persistedContacts', greatest(0, after_count - before_count));
end;
$$;
revoke all on function public.persist_research_result(uuid, uuid, uuid, text, text, jsonb, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.persist_research_result(uuid, uuid, uuid, text, text, jsonb, jsonb) to service_role;

notify pgrst, 'reload schema';

commit;
