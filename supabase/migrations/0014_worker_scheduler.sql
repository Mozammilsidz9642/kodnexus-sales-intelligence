begin;

create table public.worker_schedules (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  worker_kind text not null check (worker_kind in ('discovery', 'research', 'draft', 'delivery')),
  interval_seconds integer not null check (interval_seconds between 300 and 86400),
  enabled boolean not null default true,
  next_run_at timestamptz not null default now(),
  last_started_at timestamptz,
  last_finished_at timestamptz,
  last_outcome text,
  last_failure_at timestamptz,
  last_failure_code text,
  consecutive_failures integer not null default 0,
  lease_token uuid,
  lease_until timestamptz,
  run_mode text check (run_mode in ('scheduled', 'manual')),
  primary key (workspace_id, worker_kind),
  check ((lease_token is null) = (lease_until is null) and (lease_token is null) = (run_mode is null))
);
alter table public.worker_schedules enable row level security;
revoke all on public.worker_schedules from public, anon, authenticated, service_role;
grant select (workspace_id, worker_kind, interval_seconds, enabled, next_run_at, last_started_at, last_finished_at,
  last_outcome, last_failure_at, last_failure_code, consecutive_failures, lease_until) on public.worker_schedules to authenticated;
create policy worker_schedules_read on public.worker_schedules for select to authenticated
  using (kodnexus_private.current_workspace_role(workspace_id) is not null);

create function kodnexus_private.seed_worker_schedules() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.worker_schedules (workspace_id, worker_kind, interval_seconds) values
    (new.id, 'discovery', 300), (new.id, 'research', 300), (new.id, 'draft', 600), (new.id, 'delivery', 600);
  return null;
end;
$$;
insert into public.worker_schedules (workspace_id, worker_kind, interval_seconds)
select w.id, v.kind, v.seconds from public.workspaces w
cross join (values ('discovery', 300), ('research', 300), ('draft', 600), ('delivery', 600)) v(kind, seconds);
create trigger seed_worker_schedules after insert on public.workspaces
  for each row execute function kodnexus_private.seed_worker_schedules();

create function public.configure_worker_schedule(scope_id uuid, task text, seconds integer, active boolean) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null or coalesce(kodnexus_private.current_workspace_role(scope_id), '') not in ('Founder', 'Admin')
    then raise exception 'Workspace manager required' using errcode = '42501'; end if;
  if seconds is null or seconds not between 300 and 86400 or active is null
    then raise exception 'Invalid worker schedule' using errcode = '23514'; end if;
  update public.worker_schedules set interval_seconds = seconds, enabled = active,
    next_run_at = case when active and not enabled then clock_timestamp()
      when interval_seconds <> seconds and consecutive_failures = 0 and last_outcome is distinct from 'deferred'
        then greatest(clock_timestamp(), coalesce(last_finished_at, clock_timestamp()) + make_interval(secs => seconds))
      else next_run_at end
    where workspace_id = scope_id and worker_kind = task;
  if not found then return false; end if;
  insert into public.audit_logs (workspace_id, actor_user_id, actor_role, action, entity_type, metadata_json)
    values (scope_id, auth.uid(), kodnexus_private.current_workspace_role(scope_id), 'scheduler.configured', 'worker_schedule',
      jsonb_build_object('worker', task, 'intervalSeconds', seconds, 'enabled', active));
  return true;
end;
$$;

create function kodnexus_private.scheduler_backoff(seconds integer, failures integer) returns interval
language sql immutable set search_path = '' as $$
  select make_interval(secs => greatest(seconds, least(3600, seconds * (2 ^ least(6, failures))::integer)));
$$;

create function public.claim_worker_run(scope_id uuid, task text, execution_mode text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare schedule public.worker_schedules; run_clock timestamptz;
begin
  if execution_mode is null or execution_mode not in ('scheduled', 'manual')
    then raise exception 'Invalid worker mode' using errcode = '23514'; end if;
  select * into schedule from public.worker_schedules where workspace_id = scope_id and worker_kind = task for update skip locked;
  if not found then
    return jsonb_build_object('state', case when exists (select 1 from public.worker_schedules
      where workspace_id = scope_id and worker_kind = task) then 'busy' else 'unavailable' end);
  end if;
  run_clock := clock_timestamp();
  if schedule.lease_until > run_clock then return jsonb_build_object('state', 'busy'); end if;
  if schedule.lease_token is not null then
    update public.worker_schedules set lease_token = null, lease_until = null, run_mode = null,
      last_finished_at = run_clock, last_outcome = 'interrupted', last_failure_at = run_clock,
      last_failure_code = 'lease_expired', consecutive_failures = least(consecutive_failures + 1, 100),
      next_run_at = run_clock + kodnexus_private.scheduler_backoff(interval_seconds, consecutive_failures + 1)
      where workspace_id = scope_id and worker_kind = task returning * into schedule;
  end if;
  if execution_mode = 'scheduled' and not schedule.enabled then return jsonb_build_object('state', 'disabled'); end if;
  if execution_mode = 'scheduled' and schedule.next_run_at > run_clock then
    return jsonb_build_object('state', 'waiting', 'nextRunAt', schedule.next_run_at); end if;
  if not (task = 'delivery' and execution_mode = 'scheduled') and exists (
    select 1 from public.workspaces where id = scope_id and emergency_kill_switch) then
    update public.worker_schedules set last_outcome = 'paused', next_run_at = case when execution_mode = 'scheduled'
      then run_clock + make_interval(secs => interval_seconds) else next_run_at end
      where workspace_id = scope_id and worker_kind = task;
    return jsonb_build_object('state', 'paused');
  end if;
  update public.worker_schedules set lease_token = gen_random_uuid(), lease_until = run_clock + interval '5 minutes',
    run_mode = execution_mode, last_started_at = run_clock, last_outcome = 'running'
    where workspace_id = scope_id and worker_kind = task returning * into schedule;
  return jsonb_build_object('state', 'claimed', 'token', schedule.lease_token,
    'action', case when task = 'delivery' and execution_mode = 'scheduled' then 'reconcile' else 'run' end);
end;
$$;

create function public.renew_worker_run(scope_id uuid, task text, token uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare mode text; active boolean;
begin
  update public.worker_schedules set lease_until = clock_timestamp() + interval '5 minutes'
    where workspace_id = scope_id and worker_kind = task and lease_token = token and lease_until > clock_timestamp()
    returning run_mode, enabled into mode, active;
  if not found then raise exception 'Stale scheduler lease' using errcode = '40001'; end if;
  return jsonb_build_object('allowed', (mode = 'manual' or active)
    and ((task = 'delivery' and mode = 'scheduled') or not exists (
      select 1 from public.workspaces where id = scope_id and emergency_kill_switch)));
end;
$$;

create function public.finish_worker_run(scope_id uuid, task text, token uuid, outcome text, failure text default null)
returns boolean language plpgsql security definer set search_path = '' as $$
declare schedule public.worker_schedules; failures integer; finished_at timestamptz := clock_timestamp();
begin
  if outcome is null or outcome not in ('idle', 'completed', 'deferred', 'failed', 'paused', 'disabled', 'reconciled')
    or (failure is not null and failure not in ('worker_failed', 'configuration_missing', 'delivery_needs_review'))
    then raise exception 'Invalid worker outcome' using errcode = '23514'; end if;
  select * into schedule from public.worker_schedules where workspace_id = scope_id and worker_kind = task
    and lease_token = token and lease_until > clock_timestamp() for update;
  if not found then raise exception 'Stale scheduler lease' using errcode = '40001'; end if;
  failures := case when outcome = 'failed' then least(schedule.consecutive_failures + 1, 100)
    when outcome in ('paused', 'deferred', 'disabled') then schedule.consecutive_failures else 0 end;
  update public.worker_schedules set lease_token = null, lease_until = null, run_mode = null,
    last_finished_at = finished_at, last_outcome = outcome, consecutive_failures = failures,
    last_failure_at = case when failure is null then last_failure_at else finished_at end,
    last_failure_code = coalesce(failure, last_failure_code),
    next_run_at = case when schedule.run_mode = 'manual' then next_run_at
      when outcome = 'failed' then finished_at + kodnexus_private.scheduler_backoff(interval_seconds, failures)
      else finished_at + make_interval(secs => interval_seconds) end
    where workspace_id = scope_id and worker_kind = task;
  return true;
end;
$$;

-- Only the known UK adapter is scheduled. Lock the same campaign key as the operator queue guard.
create function public.seed_scheduled_discovery(scope_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare target record; day_start timestamptz := date_trunc('day', clock_timestamp(), 'UTC');
begin
  if exists (select 1 from public.workspaces where id = scope_id and emergency_kill_switch)
    then return jsonb_build_object('state', 'paused'); end if;
  select c.id, c.icp_id, c.offering_id, c.discovery_mode, c.daily_target, i.filters_json,
    w.exclude_india_default, s.provider_key into target
  from public.campaigns c
  join public.workspaces w on w.id = c.workspace_id
  join public.icp_profiles i on (i.workspace_id, i.id) = (c.workspace_id, c.icp_id)
  join public.company_offerings o on (o.workspace_id, o.id) = (c.workspace_id, c.offering_id) and o.is_active
  join lateral (select d.provider_key from public.data_sources d where d.workspace_id = c.workspace_id and d.is_enabled
    and replace(d.provider_key, '-', '_') = 'companies_house' and d.quota_used < coalesce(d.quota_limit, 2147483647)
    and exists (select 1 from unnest(d.geo_scope) country where lower(btrim(country)) in
      ('united kingdom', 'uk', 'gb', 'gbr', 'great britain', 'worldwide', 'global', '*')) order by d.id limit 1) s on true
  where c.workspace_id = scope_id and c.status = 'Active' and not c.is_paused_manually and c.discovery_mode in ('Automatic', 'Hybrid')
    and exists (select 1 from jsonb_array_elements_text(case when jsonb_typeof(i.filters_json->'countries') = 'array'
      then i.filters_json->'countries' else '[]' end) country where lower(btrim(country)) in ('united kingdom', 'uk', 'gb', 'gbr', 'great britain'))
    and not exists (select 1 from public.discovery_jobs j where (j.workspace_id, j.campaign_id) = (scope_id, c.id)
      and (j.status in ('queued', 'running', 'paused') or j.updated_at >= day_start))
  order by (select max(j.updated_at) from public.discovery_jobs j where (j.workspace_id, j.campaign_id) = (scope_id, c.id)) nulls first, c.id
  limit 1;
  if not found then return jsonb_build_object('state', 'idle'); end if;
  perform pg_advisory_xact_lock(hashtextextended(scope_id::text || ':' || target.id::text, 0));
  if exists (select 1 from public.discovery_jobs where workspace_id = scope_id and campaign_id = target.id
    and (status in ('queued', 'running', 'paused') or updated_at >= day_start)) then return jsonb_build_object('state', 'idle'); end if;
  insert into public.discovery_jobs (workspace_id, campaign_id, trigger_type, config_snapshot_json)
    values (scope_id, target.id, 'scheduled', target.filters_json || jsonb_build_object('icpId', target.icp_id, 'offeringId', target.offering_id,
      'discoveryMode', target.discovery_mode, 'dailyTarget', target.daily_target, 'excludeIndiaDefault', target.exclude_india_default,
      'excludeIndia', case when jsonb_typeof(target.filters_json->'excludeIndia') = 'boolean'
        then (target.filters_json->>'excludeIndia')::boolean else target.exclude_india_default end,
      'countries', jsonb_build_array('United Kingdom'), 'usableSources', jsonb_build_array(jsonb_build_object(
        'providerKey', target.provider_key, 'countries', jsonb_build_array('United Kingdom')))));
  return jsonb_build_object('state', 'queued');
end;
$$;

-- Scheduled delivery never claims a send. It only makes abandoned attempts visible, even with the kill switch on.
create function public.reconcile_scheduled_delivery(scope_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare message public.outbound_deliveries; recovered integer := 0;
begin
  perform 1 from public.workspaces where id = scope_id for update;
  for message in update public.outbound_deliveries set delivery_status = 'unknown', error_message = 'dispatch_lease_expired',
    lease_token = null, lease_expires_at = null, updated_at = now()
    where workspace_id = scope_id and delivery_status = 'dispatching' and lease_expires_at <= clock_timestamp()
    returning * loop
    update public.email_drafts_and_queue set status = 'blocked', error_detail = 'dispatch_lease_expired'
      where workspace_id = scope_id and id = message.draft_id and status = 'sending';
    perform kodnexus_private.delivery_log(message, 'unknown', jsonb_build_object('reason', 'dispatch_lease_expired'));
    recovered := recovered + 1;
  end loop;
  return jsonb_build_object('state', 'reconciled', 'recovered', recovered, 'liveDispatch', false);
end;
$$;

-- A project-wide pacing window is conservative when multiple workspaces use the same Resend account.
create table kodnexus_private.resend_pacing (
  singleton boolean primary key default true check (singleton),
  next_request_at timestamptz not null
);
insert into kodnexus_private.resend_pacing values (true, '-infinity');
alter table public.outbound_deliveries add column rate_deferrals integer not null default 0 check (rate_deferrals between 0 and 3);

alter function public.claim_email_delivery(uuid, text, text) rename to claim_email_delivery_v13;
alter function public.begin_email_delivery(uuid, uuid, uuid) rename to begin_email_delivery_v13;
revoke all on function public.claim_email_delivery_v13(uuid, text, text), public.begin_email_delivery_v13(uuid, uuid, uuid) from service_role;

create function public.claim_email_delivery(scope_id uuid, provider_key text, authorized_sender text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare until_at timestamptz;
begin
  if provider_key = 'resend' then
    select next_request_at into until_at from kodnexus_private.resend_pacing where singleton;
    if until_at > clock_timestamp() + interval '2 seconds' then
      return jsonb_build_object('state', 'paused', 'reason', 'resend_quota', 'retryAt', until_at);
    end if;
  end if;
  return public.claim_email_delivery_v13(scope_id, provider_key, authorized_sender);
end;
$$;

create function public.begin_email_delivery(scope_id uuid, delivery_id uuid, token uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare until_at timestamptz; wait_ms numeric; response jsonb;
begin
  if not exists (select 1 from public.outbound_deliveries where workspace_id = scope_id and id = delivery_id and provider = 'resend')
    then return public.begin_email_delivery_v13(scope_id, delivery_id, token); end if;
  select next_request_at into until_at from kodnexus_private.resend_pacing where singleton for update;
  if until_at > clock_timestamp() then
    wait_ms := ceil(extract(epoch from (until_at - clock_timestamp())) * 1000);
    if wait_ms <= 2000 then return jsonb_build_object('state', 'wait', 'waitMs', greatest(1, wait_ms)); end if;
    update public.outbound_deliveries set delivery_status = 'released', lease_token = null, lease_expires_at = null,
      error_message = 'resend_quota', updated_at = now()
      where workspace_id = scope_id and id = delivery_id and delivery_status = 'leased' and lease_token = token;
    return jsonb_build_object('state', 'blocked', 'reason', 'resend_quota');
  end if;
  response := public.begin_email_delivery_v13(scope_id, delivery_id, token);
  if response->>'state' = 'dispatching' then
    update kodnexus_private.resend_pacing set next_request_at = clock_timestamp() + interval '1 second' where singleton;
  end if;
  return response;
end;
$$;

create function public.defer_resend_delivery(scope_id uuid, delivery_id uuid, token uuid, retry_seconds integer)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare message public.outbound_deliveries; until_at timestamptz;
begin
  if retry_seconds is null or retry_seconds not between 1 and 2678400
    then raise exception 'Invalid Resend cooldown' using errcode = '23514'; end if;
  select next_request_at into until_at from kodnexus_private.resend_pacing where singleton for update;
  perform 1 from public.workspaces where id = scope_id for update;
  select * into message from public.outbound_deliveries where workspace_id = scope_id and id = delivery_id for update;
  if not found or message.provider <> 'resend' or message.delivery_status <> 'dispatching' or token is null
    or token is distinct from message.lease_token then raise exception 'Stale delivery lease' using errcode = '40001'; end if;
  until_at := greatest(until_at, clock_timestamp() + make_interval(secs => retry_seconds));
  update kodnexus_private.resend_pacing set next_request_at = until_at where singleton;
  if message.rate_deferrals >= 3 then
    return public.finish_email_delivery(scope_id, delivery_id, token, 'failed', null, 'resend_retry_budget_exhausted');
  end if;
  begin
    update public.outbound_deliveries set delivery_status = 'released', attempt_count = 0, rate_deferrals = rate_deferrals + 1,
      dispatch_day = null, lease_token = null, lease_expires_at = null, error_message = 'resend_quota', updated_at = now() where id = message.id;
    update public.email_drafts_and_queue set status = 'approved' where workspace_id = scope_id and id = message.draft_id and status = 'sending';
    if not found then raise check_violation; end if;
    update public.email_drafts_and_queue set status = 'queued', queued_at = clock_timestamp()
      where workspace_id = scope_id and id = message.draft_id;
    update public.outreach_daily_delivery_counts set attempts = attempts - 1
      where workspace_id = scope_id and utc_day = message.dispatch_day;
  exception when check_violation or unique_violation then
    return public.finish_email_delivery(scope_id, delivery_id, token, 'failed', null, 'resend_retry_blocked');
  end;
  perform kodnexus_private.delivery_log(message, 'rate_deferred', jsonb_build_object('retryAt', until_at));
  return jsonb_build_object('state', 'deferred', 'retryAt', until_at);
end;
$$;

revoke all on function public.claim_email_delivery(uuid, text, text), public.begin_email_delivery(uuid, uuid, uuid),
  public.defer_resend_delivery(uuid, uuid, uuid, integer) from public, anon, authenticated, service_role;
grant execute on function public.claim_email_delivery(uuid, text, text), public.begin_email_delivery(uuid, uuid, uuid),
  public.defer_resend_delivery(uuid, uuid, uuid, integer) to service_role;

revoke all on function kodnexus_private.seed_worker_schedules(), kodnexus_private.scheduler_backoff(integer, integer),
  public.configure_worker_schedule(uuid, text, integer, boolean), public.claim_worker_run(uuid, text, text),
  public.renew_worker_run(uuid, text, uuid), public.finish_worker_run(uuid, text, uuid, text, text),
  public.seed_scheduled_discovery(uuid), public.reconcile_scheduled_delivery(uuid) from public, anon, authenticated, service_role;
grant execute on function public.configure_worker_schedule(uuid, text, integer, boolean) to authenticated;
grant execute on function public.claim_worker_run(uuid, text, text), public.renew_worker_run(uuid, text, uuid),
  public.finish_worker_run(uuid, text, uuid, text, text), public.seed_scheduled_discovery(uuid), public.reconcile_scheduled_delivery(uuid) to service_role;

commit;
