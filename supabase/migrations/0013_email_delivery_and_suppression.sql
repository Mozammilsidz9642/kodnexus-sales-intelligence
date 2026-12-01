begin;

create table public.outbound_deliveries (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  lead_id uuid not null,
  draft_id uuid not null,
  provider text not null check (provider in ('resend', 'smtp')),
  provider_message_id text,
  idempotency_key text not null unique,
  dispatch_key text not null,
  recipient_email text not null,
  approved_hash text not null,
  delivery_status text not null check (delivery_status in
    ('leased', 'released', 'dispatching', 'sent', 'delivered', 'failed', 'unknown', 'accepted_review', 'bounced', 'complained', 'unsubscribed')),
  lease_token uuid,
  lease_expires_at timestamptz,
  attempt_count integer not null default 0 check (attempt_count between 0 and 1),
  dispatch_day date,
  sent_at timestamptz,
  error_message text,
  updated_at timestamptz not null default now(),
  unique (workspace_id, draft_id),
  unique (provider, provider_message_id),
  unique (workspace_id, id),
  foreign key (workspace_id, lead_id, draft_id)
    references public.email_drafts_and_queue (workspace_id, lead_id, id) on delete restrict,
  check ((delivery_status in ('leased', 'dispatching')) = (lease_token is not null and lease_expires_at is not null))
);
create index outbound_delivery_lease_idx on public.outbound_deliveries (workspace_id, lease_expires_at)
  where delivery_status in ('leased', 'dispatching');
create unique index outbound_attempt_dispatch_key on public.outbound_deliveries (workspace_id, dispatch_key)
  where attempt_count > 0;

create table public.outreach_daily_delivery_counts (
  workspace_id uuid not null references public.workspaces (id) on delete restrict,
  utc_day date not null,
  attempts integer not null default 0 check (attempts >= 0),
  accepted integer not null default 0 check (accepted between 0 and attempts),
  primary key (workspace_id, utc_day)
);

create table public.outreach_inbound_events (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  delivery_id uuid not null,
  source text not null check (source in ('manual', 'relay', 'resend')),
  event_key text not null check (length(event_key) between 1 and 200),
  kind text not null check (kind in ('reply', 'interested', 'hard_bounce', 'complaint', 'unsubscribe', 'delivered')),
  received_at timestamptz not null default now(),
  unique (workspace_id, source, event_key),
  foreign key (workspace_id, delivery_id) references public.outbound_deliveries (workspace_id, id) on delete restrict
);

alter table public.outbound_deliveries enable row level security;
alter table public.outreach_inbound_events enable row level security;
alter table public.outreach_daily_delivery_counts enable row level security;
revoke all on public.outbound_deliveries, public.outreach_inbound_events, public.outreach_daily_delivery_counts from public, anon, authenticated, service_role;
grant select (id, workspace_id, lead_id, draft_id, provider, provider_message_id, delivery_status, attempt_count, sent_at, error_message, updated_at)
  on public.outbound_deliveries to authenticated;
grant select (id, workspace_id, delivery_id, source, kind, received_at) on public.outreach_inbound_events to authenticated;
create policy outbound_delivery_read on public.outbound_deliveries for select to authenticated
  using (kodnexus_private.current_workspace_role(workspace_id) is not null);
create policy outreach_inbound_read on public.outreach_inbound_events for select to authenticated
  using (kodnexus_private.current_workspace_role(workspace_id) is not null);
revoke insert, update on public.email_drafts_and_queue, public.email_replies from service_role;

create function kodnexus_private.delivery_log(message public.outbound_deliveries, action_name text, details jsonb)
returns void language plpgsql set search_path = '' as $$
begin
  insert into public.audit_logs (workspace_id, actor_user_id, actor_role, action, entity_type, entity_id, metadata_json)
  values (message.workspace_id, auth.uid(), kodnexus_private.current_workspace_role(message.workspace_id),
    'delivery_worker.' || action_name, 'lead', message.lead_id,
    jsonb_build_object('deliveryId', message.id, 'draftId', message.draft_id, 'provider', message.provider) || details);
  if action_name in ('sent', 'accepted_review', 'failed', 'unknown', 'reply', 'interested', 'hard_bounce', 'complaint', 'unsubscribe') then
    insert into public.lead_activity_events (workspace_id, lead_id, event_type, description)
    values (message.workspace_id, message.lead_id, 'delivery_worker.' || action_name, 'Email delivery: ' || replace(action_name, '_', ' '));
  end if;
end;
$$;

create function kodnexus_private.delivery_block(draft public.email_drafts_and_queue) returns text
language plpgsql stable set search_path = '' as $$
declare reason text;
begin
  reason := kodnexus_private.outreach_block(draft.workspace_id, draft.lead_id, draft.contact_id, draft.recipient_email);
  if reason is not null then return reason; end if;
  if not draft.email_approved or draft.content_hash is null or draft.approved_snapshot_hash is distinct from draft.content_hash
    or draft.recipient_reviewed_at is distinct from (select reviewed_at from public.outreach_recipient_reviews
      where workspace_id = draft.workspace_id and contact_id = draft.contact_id)
    or not coalesce((select decision = 'approved' and invalidated_at is null and snapshot_hash = draft.content_hash
      from public.approval_records where workspace_id = draft.workspace_id and entity_id = draft.lead_id
        and draft_id = draft.id and stage = 'email_approval' order by decided_at desc, id desc limit 1), false)
  then return 'stage_b_required'; end if;
  return null;
end;
$$;

create function kodnexus_private.delivery_usage(scope_id uuid, day_utc date) returns bigint
language sql stable set search_path = '' as $$
  select coalesce((select attempts from public.outreach_daily_delivery_counts where workspace_id = scope_id and utc_day = day_utc), 0)
    + (select count(*) from public.email_drafts_and_queue d where d.workspace_id = scope_id and d.status = 'sent'
      and d.sent_at >= day_utc::timestamp at time zone 'UTC'
      and d.sent_at < (day_utc + 1)::timestamp at time zone 'UTC'
      and not exists (select 1 from public.outbound_deliveries m where m.workspace_id = scope_id and m.draft_id = d.id));
$$;

create function public.claim_email_delivery(scope_id uuid, provider_key text, authorized_sender text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare scope public.workspaces; draft public.email_drafts_and_queue; message public.outbound_deliveries;
  day_utc date;
begin
  if provider_key is null or provider_key not in ('resend', 'smtp') or authorized_sender is null then
    raise exception 'Provider and sender required' using errcode = '23514'; end if;
  select * into scope from public.workspaces where id = scope_id for update;
  if not found then return jsonb_build_object('state', 'idle'); end if;
  day_utc := (clock_timestamp() at time zone 'UTC')::date;
  -- After the external boundary, an expired lease is reconciliation-only. Never call the provider again.
  for message in update public.outbound_deliveries set delivery_status = 'unknown', error_message = 'dispatch_lease_expired',
    lease_token = null, lease_expires_at = null, updated_at = now()
    where workspace_id = scope_id and delivery_status = 'dispatching' and lease_expires_at <= clock_timestamp()
    returning * loop
    update public.email_drafts_and_queue set status = 'blocked', error_detail = 'dispatch_lease_expired'
      where workspace_id = scope_id and id = message.draft_id and status = 'sending';
    perform kodnexus_private.delivery_log(message, 'unknown', jsonb_build_object('reason', 'dispatch_lease_expired'));
  end loop;
  if scope.emergency_kill_switch then return jsonb_build_object('state', 'paused', 'reason', 'kill_switch'); end if;
  if kodnexus_private.delivery_usage(scope_id, day_utc) +
    (select count(*) from public.outbound_deliveries m where m.workspace_id = scope_id and m.delivery_status = 'leased'
      and m.lease_expires_at > clock_timestamp()) >= scope.daily_send_cap
    then return jsonb_build_object('state', 'paused', 'reason', 'daily_cap'); end if;
  select d.* into draft from public.email_drafts_and_queue d
    where d.workspace_id = scope_id and d.status = 'queued' and (d.scheduled_for is null or d.scheduled_for <= clock_timestamp())
      and lower(btrim(d.sender_email)) = lower(btrim(authorized_sender)) and kodnexus_private.delivery_block(d) is null
      and not exists (select 1 from public.outbound_deliveries m where m.workspace_id = scope_id and m.draft_id = d.id
        and (m.attempt_count > 0 or (m.delivery_status = 'leased' and m.lease_expires_at > clock_timestamp())))
      and not exists (select 1 from public.outbound_deliveries m where m.workspace_id = scope_id and m.dispatch_key = d.send_key
        and m.attempt_count > 0)
    order by coalesce(d.scheduled_for, d.queued_at, d.created_at), d.id limit 1 for update of d skip locked;
  if not found then return jsonb_build_object('state', 'idle'); end if;
  insert into public.outbound_deliveries (workspace_id, lead_id, draft_id, provider, idempotency_key, dispatch_key, recipient_email, approved_hash,
    delivery_status, lease_token, lease_expires_at)
  values (scope_id, draft.lead_id, draft.id, provider_key, 'outreach/' || draft.id, draft.send_key, lower(btrim(draft.recipient_email)), draft.content_hash,
    'leased', gen_random_uuid(), clock_timestamp() + interval '90 seconds')
  on conflict (workspace_id, draft_id) do update set provider = excluded.provider, approved_hash = excluded.approved_hash,
    dispatch_key = excluded.dispatch_key, recipient_email = excluded.recipient_email,
    delivery_status = 'leased', lease_token = excluded.lease_token, lease_expires_at = excluded.lease_expires_at,
    error_message = null, updated_at = now()
  where outbound_deliveries.attempt_count = 0 returning * into message;
  if not found then return jsonb_build_object('state', 'idle'); end if;
  perform kodnexus_private.delivery_log(message, 'claimed', '{}');
  return jsonb_build_object('state', 'leased', 'deliveryId', message.id, 'token', message.lease_token);
end;
$$;

create function public.begin_email_delivery(scope_id uuid, delivery_id uuid, token uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare message public.outbound_deliveries; draft public.email_drafts_and_queue; reason text; cap integer;
  day_utc date;
begin
  select daily_send_cap into cap from public.workspaces where id = scope_id for update;
  day_utc := (clock_timestamp() at time zone 'UTC')::date;
  select * into message from public.outbound_deliveries where workspace_id = scope_id and id = delivery_id for update;
  if not found or message.delivery_status <> 'leased' or token is null or token is distinct from message.lease_token
    or message.lease_expires_at <= clock_timestamp() then raise exception 'Stale email lease' using errcode = '40001'; end if;
  select * into strict draft from public.email_drafts_and_queue where workspace_id = scope_id and id = message.draft_id for update;
  reason := case when draft.status <> 'queued' or draft.content_hash is distinct from message.approved_hash
      or draft.send_key is distinct from message.dispatch_key or draft.scheduled_for > clock_timestamp() then 'draft_changed'
    else kodnexus_private.delivery_block(draft) end;
  if reason is null and kodnexus_private.delivery_usage(scope_id, day_utc) >= cap then reason := 'daily_cap'; end if;
  if reason is not null then
    update public.outbound_deliveries set delivery_status = 'released', lease_token = null, lease_expires_at = null,
      error_message = reason, updated_at = now() where id = message.id;
    perform kodnexus_private.delivery_log(message, 'blocked', jsonb_build_object('reason', reason));
    return jsonb_build_object('state', 'blocked', 'reason', reason);
  end if;
  insert into public.outreach_daily_delivery_counts values (scope_id, day_utc, 1, 0)
    on conflict (workspace_id, utc_day) do update set attempts = outreach_daily_delivery_counts.attempts + 1;
  update public.outbound_deliveries set delivery_status = 'dispatching', attempt_count = 1, dispatch_day = day_utc,
    lease_expires_at = clock_timestamp() + interval '90 seconds', updated_at = now() where id = message.id;
  update public.email_drafts_and_queue set status = 'sending' where workspace_id = scope_id and id = draft.id;
  return jsonb_build_object('state', 'dispatching', 'key', message.idempotency_key,
    'from', draft.sender_email, 'to', draft.recipient_email, 'subject', draft.subject, 'body', draft.body);
end;
$$;

create function public.finish_email_delivery(scope_id uuid, delivery_id uuid, token uuid, result text, message_id text default null,
  failure_code text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare message public.outbound_deliveries; draft public.email_drafts_and_queue; reason text; cap integer;
  day_utc date;
begin
  select daily_send_cap into cap from public.workspaces where id = scope_id for update;
  day_utc := (clock_timestamp() at time zone 'UTC')::date;
  select * into message from public.outbound_deliveries where workspace_id = scope_id and id = delivery_id for update;
  if not found or message.delivery_status <> 'dispatching' or token is null or token is distinct from message.lease_token
    then raise exception 'Stale email lease' using errcode = '40001'; end if;
  if result is null or result not in ('accepted', 'failed', 'unknown')
    or (result = 'accepted' and (message_id is null or length(btrim(message_id)) not between 1 and 255))
    or (result <> 'accepted' and (failure_code is null or failure_code !~ '^[a-z0-9_]{1,60}$'))
  then raise exception 'Invalid delivery result' using errcode = '23514'; end if;
  select * into strict draft from public.email_drafts_and_queue where workspace_id = scope_id and id = message.draft_id for update;
  if result = 'accepted' then
    reason := case when draft.status <> 'sending' or draft.content_hash is distinct from message.approved_hash
        then 'draft_changed' else kodnexus_private.delivery_block(draft) end;
    if reason is null and (message.dispatch_day <> day_utc or kodnexus_private.delivery_usage(scope_id, day_utc) > cap)
      then reason := 'daily_cap'; end if;
    update public.outreach_daily_delivery_counts set accepted = accepted + 1 where workspace_id = scope_id and utc_day = message.dispatch_day;
    if reason is null then
      begin
        update public.email_drafts_and_queue set status = 'sent', sent_at = now(), error_detail = null
          where workspace_id = scope_id and id = draft.id;
        update public.leads set pipeline_stage = 'Contacted' where workspace_id = scope_id and id = message.lead_id
          and pipeline_stage in ('Newly Discovered', 'Researched', 'Contact Pending', 'Qualified', 'Approved for Outreach', 'Outreach Drafted', 'Email Approved');
      exception when check_violation then
        reason := 'dispatch_guard_changed';
      end;
    end if;
    result := case when reason is null then 'sent' else 'accepted_review' end;
  else
    reason := failure_code;
  end if;
  if result <> 'sent' then
    update public.email_drafts_and_queue set status = case when result = 'failed' then 'failed' else 'blocked' end, error_detail = reason
      where workspace_id = scope_id and id = draft.id and status = 'sending';
  end if;
  update public.outbound_deliveries set delivery_status = result, provider_message_id = case when result in ('sent', 'accepted_review') then message_id end,
    sent_at = case when result in ('sent', 'accepted_review') then clock_timestamp() end,
    error_message = reason, lease_token = null, lease_expires_at = null, updated_at = now()
    where id = message.id returning * into message;
  perform kodnexus_private.delivery_log(message, result, jsonb_build_object('reason', reason, 'providerMessageId', message.provider_message_id));
  return jsonb_build_object('state', result, 'reason', reason);
end;
$$;

create function kodnexus_private.guard_delivery_requeue() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.status = 'queued' and exists (select 1 from public.outbound_deliveries m
    where m.workspace_id = new.workspace_id and m.attempt_count > 0
      and (m.draft_id = new.id or m.dispatch_key = new.send_key)) then
    raise exception 'An earlier delivery attempt exists' using errcode = '23505';
  end if;
  return new;
end;
$$;
create trigger guard_delivery_requeue before update of status on public.email_drafts_and_queue
  for each row when (new.status = 'queued') execute function kodnexus_private.guard_delivery_requeue();

create function kodnexus_private.cancel_suppressed_delivery_queue() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform 1 from public.workspaces where id = new.workspace_id for update;
  update public.email_drafts_and_queue d set status = 'cancelled', send_key = null, queued_at = null,
    error_detail = 'recipient_suppressed'
  from public.leads l where (l.workspace_id, l.id) = (d.workspace_id, d.lead_id) and d.workspace_id = new.workspace_id
    and d.status = 'queued' and kodnexus_private.outreach_suppressed(d.workspace_id, d.recipient_email, l.normalized_domain);
  update public.outbound_deliveries m set delivery_status = 'released', lease_token = null, lease_expires_at = null,
    error_message = 'recipient_suppressed', updated_at = now()
    from public.email_drafts_and_queue d where m.workspace_id = new.workspace_id and m.delivery_status = 'leased'
      and (d.workspace_id, d.id) = (m.workspace_id, m.draft_id) and d.status = 'cancelled';
  return null;
end;
$$;
create trigger cancel_suppressed_delivery_queue after insert or update of email_or_domain, source on public.suppression_entries
  for each row execute function kodnexus_private.cancel_suppressed_delivery_queue();

create function kodnexus_private.protect_automatic_suppression() returns trigger
language plpgsql set search_path = '' as $$
begin
  if old.source = 'delivery_inbound' then raise exception 'Inbound suppression requires documented reinstatement' using errcode = '42501'; end if;
  return old;
end;
$$;
create trigger protect_automatic_suppression before delete on public.suppression_entries
  for each row execute function kodnexus_private.protect_automatic_suppression();
create policy reserve_inbound_suppression_source on public.suppression_entries as restrictive for insert to authenticated
  with check (source <> 'delivery_inbound');

create function kodnexus_private.ingest_delivery_event(scope_id uuid, target_delivery uuid, event_source text, external_event text,
  event_kind text, excerpt text, expected_recipient text) returns jsonb
language plpgsql set search_path = '' as $$
declare message public.outbound_deliveries; draft public.email_drafts_and_queue; event_id uuid;
  mailbox text; reply_class text; assigned_member uuid;
begin
  if event_source is null or event_source not in ('manual', 'relay', 'resend') or external_event is null
    or length(btrim(external_event)) not between 1 and 200 or event_kind is null or event_kind not in
      ('reply', 'interested', 'hard_bounce', 'complaint', 'unsubscribe', 'delivered') or length(excerpt) > 1500
  then raise exception 'Invalid inbound event' using errcode = '23514'; end if;
  perform 1 from public.workspaces where id = scope_id for update;
  select * into message from public.outbound_deliveries where workspace_id = scope_id and id = target_delivery for update;
  if not found or message.provider_message_id is null then return jsonb_build_object('state', 'unmatched'); end if;
  select * into strict draft from public.email_drafts_and_queue where workspace_id = scope_id and id = message.draft_id;
  mailbox := message.recipient_email;
  if expected_recipient is not null and mailbox <> lower(btrim(expected_recipient)) then
    return jsonb_build_object('state', 'unmatched'); end if;
  if event_kind = 'reply' and btrim(split_part(excerpt, E'\n', 1), E' \r\t') ~*
    '^(please[[:space:]]+)?(unsubscribe( me)?|stop (emailing|contacting) me|remove me( from (your|the) (mailing|email) list)?)[.!]?$'
  then event_kind := 'unsubscribe'; end if;
  insert into public.outreach_inbound_events (workspace_id, delivery_id, source, event_key, kind)
    values (scope_id, message.id, event_source, external_event, event_kind)
    on conflict (workspace_id, source, event_key) do nothing returning id into event_id;
  if event_id is null then return jsonb_build_object('state', 'duplicate'); end if;

  if event_kind = 'delivered' then
    update public.outbound_deliveries set delivery_status = 'delivered', updated_at = now()
      where id = message.id and delivery_status = 'sent';
    perform kodnexus_private.delivery_log(message, 'delivered', jsonb_build_object('eventId', event_id));
    return jsonb_build_object('state', 'recorded', 'id', event_id);
  end if;
  select assigned_to_member_id into assigned_member from public.leads where (workspace_id, id) = (scope_id, message.lead_id);
  reply_class := case event_kind when 'interested' then 'Interested' when 'hard_bounce' then 'Bounce'
    when 'unsubscribe' then 'Unsubscribe' when 'complaint' then 'Unsubscribe' else 'Other' end;
  insert into public.email_replies (workspace_id, lead_id, outreach_id, classification, body_excerpt, assigned_to_member_id)
    values (scope_id, message.lead_id, draft.id, reply_class, nullif(btrim(excerpt), ''), assigned_member);
  if event_kind in ('hard_bounce', 'complaint', 'unsubscribe') then
    insert into public.suppression_entries (workspace_id, email_or_domain, reason, source)
      values (scope_id, mailbox, event_kind, 'delivery_inbound')
      on conflict (workspace_id, email_or_domain) do update set source = excluded.source, reason = excluded.reason;
    update public.outbound_deliveries set delivery_status = case event_kind when 'hard_bounce' then 'bounced'
      when 'complaint' then 'complained' else 'unsubscribed' end, updated_at = now()
      where id = message.id and (delivery_status not in ('complained', 'unsubscribed') or event_kind <> 'hard_bounce');
    if event_kind in ('complaint', 'unsubscribe') then
      update public.leads set opted_out = true, pipeline_stage = case when archived or pipeline_stage = 'Archived'
        then pipeline_stage else 'Do Not Contact' end where (workspace_id, id) = (scope_id, message.lead_id);
      update public.follow_up_tasks set status = 'cancelled' where workspace_id = scope_id and lead_id = message.lead_id
        and status = 'open' and title = 'Follow up on interested reply';
    else
      update public.leads set pipeline_stage = 'Contact Pending' where (workspace_id, id) = (scope_id, message.lead_id)
        and not archived and not opted_out and pipeline_stage in ('Contacted', 'Follow-up Due');
    end if;
  else
    update public.leads set pipeline_stage = 'Replied' where (workspace_id, id) = (scope_id, message.lead_id)
      and not archived and not opted_out and pipeline_stage in ('Contacted', 'Follow-up Due');
    if event_kind = 'interested' and exists (select 1 from public.leads l where (l.workspace_id, l.id) = (scope_id, message.lead_id)
      and not l.archived and not l.opted_out and l.pipeline_stage not in ('Do Not Contact', 'Archived')
      and not kodnexus_private.outreach_suppressed(scope_id, mailbox, l.normalized_domain))
      and not exists (select 1 from public.follow_up_tasks where workspace_id = scope_id and lead_id = message.lead_id
        and status = 'open' and title = 'Follow up on interested reply')
    then insert into public.follow_up_tasks (workspace_id, lead_id, title, due_date, assigned_to_member_id)
      values (scope_id, message.lead_id, 'Follow up on interested reply', (now() at time zone 'UTC')::date + 1, assigned_member);
    end if;
  end if;
  perform kodnexus_private.delivery_log(message, event_kind, jsonb_build_object('eventId', event_id, 'source', event_source));
  return jsonb_build_object('state', 'recorded', 'id', event_id);
end;
$$;

create function public.record_outreach_inbound(scope_id uuid, target_delivery uuid, external_event text, event_kind text, excerpt text)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null or coalesce(kodnexus_private.current_workspace_role(scope_id), '') not in ('Founder', 'Admin', 'Business Developer')
  then raise exception 'Sales workspace access required' using errcode = '42501'; end if;
  if event_kind = 'delivered' then raise exception 'Provider delivery receipt required' using errcode = '23514'; end if;
  return kodnexus_private.ingest_delivery_event(scope_id, target_delivery, 'manual', external_event, event_kind, excerpt, null);
end;
$$;

create function public.ingest_outreach_webhook(provider_key text, provider_id text, event_source text,
  external_event text, event_kind text, excerpt text, recipient text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare message public.outbound_deliveries;
begin
  if event_source is null or event_source not in ('relay', 'resend') or recipient is null then
    raise exception 'Webhook source and recipient required' using errcode = '23514'; end if;
  select * into message from public.outbound_deliveries where provider = provider_key and provider_message_id = provider_id;
  if not found then return jsonb_build_object('state', 'unmatched'); end if;
  return kodnexus_private.ingest_delivery_event(message.workspace_id, message.id, event_source, external_event, event_kind, excerpt, recipient);
end;
$$;

revoke all on function kodnexus_private.delivery_log(public.outbound_deliveries, text, jsonb),
  kodnexus_private.delivery_block(public.email_drafts_and_queue), kodnexus_private.delivery_usage(uuid, date),
  kodnexus_private.guard_delivery_requeue(),
  kodnexus_private.cancel_suppressed_delivery_queue(), kodnexus_private.protect_automatic_suppression(),
  kodnexus_private.ingest_delivery_event(uuid, uuid, text, text, text, text, text),
  public.claim_email_delivery(uuid, text, text), public.begin_email_delivery(uuid, uuid, uuid),
  public.finish_email_delivery(uuid, uuid, uuid, text, text, text), public.record_outreach_inbound(uuid, uuid, text, text, text),
  public.ingest_outreach_webhook(text, text, text, text, text, text, text) from public, anon, authenticated, service_role;
grant execute on function public.claim_email_delivery(uuid, text, text), public.begin_email_delivery(uuid, uuid, uuid),
  public.finish_email_delivery(uuid, uuid, uuid, text, text, text), public.ingest_outreach_webhook(text, text, text, text, text, text, text)
  to service_role;
grant execute on function public.record_outreach_inbound(uuid, uuid, text, text, text) to authenticated;

commit;
