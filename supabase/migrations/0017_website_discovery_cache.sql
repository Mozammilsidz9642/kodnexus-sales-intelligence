begin;

create table kodnexus_private.research_website_cache (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  company_number text not null check (company_number ~ '^[A-Z0-9]{1,16}$'),
  website_url text check (length(website_url) <= 261 and website_url ~ '^https://[a-z0-9.-]+$'),
  expires_at timestamptz not null,
  primary key (workspace_id, company_number)
);

-- Tavily keys can share an account allowance. All workers in this database share one budget.
create table kodnexus_private.website_search_budget (
  singleton boolean primary key default true check (singleton),
  credit_month date not null,
  reserved_searches integer not null check (reserved_searches between 0 and 900),
  next_request_at timestamptz not null default '-infinity'
);
revoke all on kodnexus_private.research_website_cache, kodnexus_private.website_search_budget
  from public, anon, authenticated, service_role;

create function public.research_website_lookup(scope_id uuid, target_job_id uuid, token uuid,
  operation text, website text default null, searched boolean default false, retry_seconds integer default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  job public.research_jobs;
  company text;
  cache kodnexus_private.research_website_cache;
  budget kodnexus_private.website_search_budget;
  current_time_utc timestamptz;
  month_utc date;
begin
  job := kodnexus_private.research_fence(scope_id, target_job_id, token);
  if operation = 'backoff' then
    if retry_seconds is null or retry_seconds < 1 then raise exception 'Invalid website retry' using errcode = '23514'; end if;
    update kodnexus_private.website_search_budget set next_request_at = greatest(next_request_at,
      clock_timestamp() + make_interval(secs => least(retry_seconds, 604800))) where singleton;
    return jsonb_build_object('state', 'deferred');
  end if;
  if not exists (select 1 from public.workspaces where id = scope_id and not emergency_kill_switch)
    or kodnexus_private.research_subject(scope_id, job.lead_id) is null then return jsonb_build_object('state', 'unavailable'); end if;
  select external_id into company from public.lead_source_records
    where (workspace_id, lead_id, provider_key) = (scope_id, job.lead_id, 'companies_house')
      and external_id ~ '^[A-Z0-9]{1,16}$' order by external_id limit 1;
  if company is null then return jsonb_build_object('state', 'unavailable'); end if;

  if operation = 'read' or operation = 'reserve' then
    select * into cache from kodnexus_private.research_website_cache
      where (workspace_id, company_number) = (scope_id, company) and expires_at > clock_timestamp();
    if found then return jsonb_build_object('state', case when cache.website_url is null then 'negative' else 'hit' end,
      'website', cache.website_url); end if;
    if operation = 'read' then return jsonb_build_object('state', 'miss'); end if;
  end if;
  if operation = 'save' then
    insert into kodnexus_private.research_website_cache (workspace_id, company_number, website_url, expires_at)
    values (scope_id, company, website, clock_timestamp() + case when website is not null then interval '30 days'
      when searched then interval '1 day' else interval '1 hour' end)
    on conflict (workspace_id, company_number) do update set website_url = excluded.website_url, expires_at = excluded.expires_at;
    return jsonb_build_object('state', 'saved');
  end if;
  if operation is distinct from 'reserve' then raise exception 'Invalid website lookup operation' using errcode = '23514'; end if;

  month_utc := date_trunc('month', clock_timestamp() at time zone 'UTC')::date;
  insert into kodnexus_private.website_search_budget (credit_month, reserved_searches)
    values (month_utc, 0) on conflict (singleton) do nothing;
  select * into budget from kodnexus_private.website_search_budget where singleton for update;
  current_time_utc := clock_timestamp();
  month_utc := date_trunc('month', current_time_utc at time zone 'UTC')::date;
  if budget.next_request_at > current_time_utc or (budget.credit_month = month_utc and budget.reserved_searches >= 900) then
    return jsonb_build_object('state', 'deferred');
  end if;
  update kodnexus_private.website_search_budget set credit_month = month_utc,
    reserved_searches = case when budget.credit_month = month_utc then budget.reserved_searches + 1 else 1 end,
    next_request_at = current_time_utc + interval '1 second' where singleton;
  return jsonb_build_object('state', 'reserved');
end;
$$;
revoke all on function public.research_website_lookup(uuid, uuid, uuid, text, text, boolean, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.research_website_lookup(uuid, uuid, uuid, text, text, boolean, integer) to service_role;

commit;
