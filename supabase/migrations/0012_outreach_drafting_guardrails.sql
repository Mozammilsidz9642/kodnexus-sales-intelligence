begin;

create table public.outreach_recipient_reviews (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  lead_id uuid not null,
  contact_id uuid not null,
  email text not null,
  source_ref text not null,
  subscriber_type text not null check (subscriber_type in ('corporate', 'individual', 'unknown')),
  basis text not null check (basis in ('consent', 'legitimate_interests', 'blocked')),
  evidence text not null check (length(btrim(evidence)) between 1 and 1500),
  reviewed_by uuid,
  reviewed_at timestamptz not null default now(),
  unique (workspace_id, contact_id),
  check (basis = 'blocked' or subscriber_type = 'corporate' or (subscriber_type = 'individual' and basis = 'consent')),
  foreign key (workspace_id, lead_id, contact_id) references public.lead_contacts (workspace_id, lead_id, id) on delete cascade,
  foreign key (workspace_id, reviewed_by) references public.workspace_members (workspace_id, id) on delete set null (reviewed_by)
);

alter table public.email_drafts_and_queue
  add column recipient_source_ref text,
  add column recipient_reviewed_at timestamptz,
  add column generation_provider text check (generation_provider in ('gemini', 'groq')),
  add column generation_model text,
  add column follow_up_angle text,
  add column personalization_citations jsonb not null default '[]' check (jsonb_typeof(personalization_citations) = 'array');
grant update (contact_id) on public.email_drafts_and_queue to authenticated;

create table public.outreach_draft_jobs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  lead_id uuid not null,
  contact_id uuid not null,
  sender_email text not null,
  subject_hash text,
  status text not null default 'queued' check (status in ('queued', 'running', 'completed', 'failed')),
  attempt_count integer not null default 0 check (attempt_count between 0 and 3),
  next_attempt_at timestamptz not null default now(),
  lease_token uuid,
  lease_expires_at timestamptz,
  reserved_providers text[] not null default '{}',
  error_code text,
  updated_at timestamptz not null default now(),
  check ((status = 'running') = (lease_token is not null and lease_expires_at is not null)),
  foreign key (workspace_id, lead_id, contact_id) references public.lead_contacts (workspace_id, lead_id, id) on delete cascade
);
create unique index outreach_one_pending_draft on public.outreach_draft_jobs (workspace_id, lead_id, contact_id)
  where status in ('queued', 'running');
create index outreach_drafts_claim_idx on public.outreach_draft_jobs (workspace_id, next_attempt_at, lease_expires_at, id)
  where status in ('queued', 'running');

alter table public.outreach_recipient_reviews enable row level security;
alter table public.outreach_draft_jobs enable row level security;
revoke all on public.outreach_recipient_reviews, public.outreach_draft_jobs from public, anon, authenticated, service_role;
grant select (id, workspace_id, lead_id, contact_id, email, source_ref, subscriber_type, basis, reviewed_by, reviewed_at)
  on public.outreach_recipient_reviews to authenticated;
grant select (id, workspace_id, lead_id, contact_id, status, attempt_count, next_attempt_at, error_code, updated_at)
  on public.outreach_draft_jobs to authenticated;
create policy outreach_recipient_reviews_read on public.outreach_recipient_reviews for select to authenticated
  using (kodnexus_private.current_workspace_role(workspace_id) is not null);
create policy outreach_draft_jobs_read on public.outreach_draft_jobs for select to authenticated
  using (kodnexus_private.current_workspace_role(workspace_id) is not null);

-- Both the draft worker and dispatch boundary evaluate the current contact, lead and campaign.
create function kodnexus_private.outreach_suppressed(scope_id uuid, recipient text, lead_domain text)
returns boolean language sql stable set search_path = '' as $$
  select exists (select 1 from public.suppression_entries s
    cross join lateral (select lower(btrim(recipient)) as mailbox, split_part(lower(btrim(recipient)), '@', 2) as domain) k
    where s.workspace_id = scope_id and (s.email_or_domain in (k.mailbox, k.domain, lead_domain)
      or right(k.domain, length(s.email_or_domain) + 1) = '.' || s.email_or_domain
      or right(lead_domain, length(s.email_or_domain) + 1) = '.' || s.email_or_domain));
$$;

create function kodnexus_private.outreach_block(scope_id uuid, target_lead_id uuid, target_contact_id uuid, recipient text)
returns text language plpgsql stable set search_path = '' as $$
declare state record; mailbox text := lower(btrim(recipient));
begin
  select l.archived, l.opted_out, l.pipeline_stage, l.country, l.normalized_domain, l.legal_eligibility,
    w.emergency_kill_switch, c.status as campaign_status, c.is_paused_manually, o.is_active,
    case when jsonb_typeof(i.filters_json->'excludeIndia') = 'boolean'
      then (i.filters_json->>'excludeIndia')::boolean else w.exclude_india_default end as exclude_india
  into state from public.leads l
  join public.workspaces w on w.id = l.workspace_id
  left join public.campaigns c on (c.workspace_id, c.id) = (l.workspace_id, l.campaign_id)
  left join public.icp_profiles i on (i.workspace_id, i.id) = (c.workspace_id, c.icp_id)
  left join public.company_offerings o on (o.workspace_id, o.id) = (c.workspace_id, c.offering_id)
  where (l.workspace_id, l.id) = (scope_id, target_lead_id);
  if not found or state.archived or state.opted_out or state.pipeline_stage in ('Archived', 'Do Not Contact') then return 'lead_unavailable'; end if;
  if state.emergency_kill_switch then return 'kill_switch'; end if;
  if state.campaign_status is distinct from 'Active' or state.is_paused_manually or state.is_active is distinct from true
    then return 'campaign_inactive'; end if;
  if state.exclude_india and lower(btrim(state.country)) in ('india', 'in', 'ind', 'republic of india') then return 'india_excluded'; end if;
  if kodnexus_private.outreach_suppressed(scope_id, mailbox, state.normalized_domain) then return 'suppressed'; end if;
  if not kodnexus_private.has_live_lead_approval(scope_id, target_lead_id) then return 'stage_a_required'; end if;
  if state.legal_eligibility <> 'Eligible' then return 'legal_ineligible'; end if;
  if mailbox is null or mailbox !~ '^[^@[:space:]]+@[^@[:space:]]+[.][^@[:space:]]+$' or not exists (
    select 1 from public.lead_contacts c join public.outreach_recipient_reviews r
      on (r.workspace_id, r.lead_id, r.contact_id) = (c.workspace_id, c.lead_id, c.id)
    where (c.workspace_id, c.lead_id, c.id) = (scope_id, target_lead_id, target_contact_id)
      and lower(btrim(c.email)) = mailbox and r.email = mailbox and r.source_ref = c.source_ref and r.basis <> 'blocked'
  ) then return 'recipient_review_required'; end if;
  return null;
end;
$$;

create function public.outreach_draft_check(scope_id uuid, target_draft_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('blockReason', kodnexus_private.outreach_block(d.workspace_id, d.lead_id, d.contact_id, d.recipient_email),
    'suppressed', kodnexus_private.outreach_suppressed(d.workspace_id, d.recipient_email, l.normalized_domain))
  from public.email_drafts_and_queue d join public.leads l on (l.workspace_id, l.id) = (d.workspace_id, d.lead_id)
  where (d.workspace_id, d.id) = (scope_id, target_draft_id) and kodnexus_private.current_workspace_role(scope_id) is not null;
$$;
revoke all on function public.outreach_draft_check(uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.outreach_draft_check(uuid, uuid) to authenticated;
create view public.outreach_draft_compliance with (security_invoker = true) as
  select d.id, d.workspace_id, d.created_at, checked.value->>'blockReason' as block_reason,
    (checked.value->>'suppressed')::boolean as suppressed
  from public.email_drafts_and_queue d
  cross join lateral public.outreach_draft_check(d.workspace_id, d.id) as checked(value);
revoke all on public.outreach_draft_compliance from public, anon, authenticated, service_role;
grant select on public.outreach_draft_compliance to authenticated;

create function public.review_outreach_recipient(scope_id uuid, target_contact_id uuid, subscriber text, legal_basis text, review_evidence text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare reviewer uuid; subject public.lead_contacts; review_id uuid;
begin
  select id into reviewer from public.workspace_members where workspace_id = scope_id and user_id = auth.uid()
    and status = 'active' and role in ('Founder', 'Admin');
  if reviewer is null then raise exception 'Workspace manager required' using errcode = '42501'; end if;
  select * into subject from public.lead_contacts where (workspace_id, id) = (scope_id, target_contact_id) for share;
  if not found or subject.email is null or lower(btrim(subject.email)) !~ '^[^@[:space:]]+@[^@[:space:]]+[.][^@[:space:]]+$'
    or nullif(btrim(subject.source_ref), '') is null or subscriber is null or legal_basis is null or review_evidence is null
    or subscriber not in ('corporate', 'individual', 'unknown') or legal_basis not in ('consent', 'legitimate_interests', 'blocked')
    or length(btrim(review_evidence)) not between 1 and 1500
    or (legal_basis <> 'blocked' and not (subscriber = 'corporate' or (subscriber = 'individual' and legal_basis = 'consent')))
  then raise exception 'Explicit recipient provenance and compatible legal basis required' using errcode = '23514'; end if;
  insert into public.outreach_recipient_reviews (workspace_id, lead_id, contact_id, email, source_ref, subscriber_type, basis, evidence, reviewed_by)
  values (scope_id, subject.lead_id, subject.id, lower(btrim(subject.email)), subject.source_ref, subscriber, legal_basis, btrim(review_evidence), reviewer)
  on conflict (workspace_id, contact_id) do update set email = excluded.email, source_ref = excluded.source_ref,
    subscriber_type = excluded.subscriber_type, basis = excluded.basis, evidence = excluded.evidence, reviewed_by = excluded.reviewed_by,
    reviewed_at = clock_timestamp()
  returning id into review_id;
  update public.leads set legal_eligibility = case when legal_basis = 'blocked' then 'Ineligible' else 'Eligible' end
    where (workspace_id, id) = (scope_id, subject.lead_id);
  update public.approval_records a set invalidated_at = now()
    where a.workspace_id = scope_id and a.stage = 'email_approval' and a.invalidated_at is null
      and exists (select 1 from public.email_drafts_and_queue d where d.id = a.draft_id and d.contact_id = subject.id
        and d.status in ('approved', 'queued'));
  update public.email_drafts_and_queue set status = 'draft', email_approved = false, email_approved_by = null,
    approved_snapshot_hash = null, send_key = null, queued_at = null
    where workspace_id = scope_id and contact_id = subject.id and status in ('approved', 'queued');
  insert into public.audit_logs (workspace_id, actor_user_id, actor_role, action, entity_type, entity_id, metadata_json)
    values (scope_id, auth.uid(), kodnexus_private.current_workspace_role(scope_id),
      'outreach.recipient_reviewed', 'lead', subject.lead_id, jsonb_build_object('contactId', subject.id, 'basis', legal_basis));
  return review_id;
end;
$$;

-- Runs after guard_live_draft, which invalidates approval and rehashes critical edits.
create function kodnexus_private.guard_outreach_draft() returns trigger
language plpgsql security definer set search_path = '' as $$
declare reason text; review public.outreach_recipient_reviews; day_start timestamptz; cap integer; canonical_time text;
  critical_edit boolean := tg_op = 'INSERT' or
  (old.contact_id, old.sender_email, old.recipient_email, old.subject, old.body, old.scheduled_for) is distinct from
  (new.contact_id, new.sender_email, new.recipient_email, new.subject, new.body, new.scheduled_for);
begin
  if tg_op = 'INSERT' and new.status <> 'draft' then raise exception 'Draft must start unapproved' using errcode = '23514'; end if;
  if not critical_edit and new.status not in ('approved', 'queued', 'sending', 'sent') then return new; end if;
  -- Cancellation must remain available even after a workspace or recipient becomes blocked.
  if not critical_edit and old.status = 'queued' and new.status = 'approved' then return new; end if;
  if new.sender_email !~ '^[^@[:space:]]+@[^@[:space:]]+[.][^@[:space:]]+$'
    then raise exception 'Valid sender required' using errcode = '23514'; end if;
  reason := kodnexus_private.outreach_block(new.workspace_id, new.lead_id, new.contact_id, new.recipient_email);
  if reason is not null then raise exception 'Outreach blocked: %', reason using errcode = '23514', detail = reason; end if;
  select * into strict review from public.outreach_recipient_reviews
    where (workspace_id, contact_id) = (new.workspace_id, new.contact_id);
  if critical_edit or new.status = 'approved' then
    new.recipient_source_ref := review.source_ref;
    new.recipient_reviewed_at := review.reviewed_at;
  end if;
  if tg_op = 'INSERT' then
    new.scheduled_for := date_trunc('milliseconds', new.scheduled_for);
    canonical_time := to_char(new.scheduled_for at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
    new.content_hash := encode(sha256(convert_to('[' || to_json(new.sender_email)::text || ',' ||
      to_json(new.recipient_email)::text || ',' || to_json(new.subject)::text || ',' || to_json(new.body)::text || ',' ||
      coalesce(to_json(canonical_time)::text, 'null') || ']', 'UTF8')), 'hex');
    new.email_approved := false;
    new.email_approved_by := null;
    new.approved_snapshot_hash := null;
    new.send_key := null;
    new.queued_at := null;
  end if;
  if new.status not in ('queued', 'sending', 'sent') then return new; end if;
  if (new.status = 'queued' and old.status not in ('approved', 'queued'))
    or (new.status = 'sending' and (old.status <> 'queued' or new.scheduled_for > now()))
    or (new.status = 'sent' and old.status <> 'sending')
    or new.recipient_reviewed_at is distinct from review.reviewed_at or not new.email_approved
    or new.content_hash is null or new.approved_snapshot_hash is distinct from new.content_hash
    or not coalesce((select decision = 'approved' and invalidated_at is null and snapshot_hash = new.content_hash
      from public.approval_records where workspace_id = new.workspace_id and entity_id = new.lead_id and draft_id = new.id
        and stage = 'email_approval' order by decided_at desc, id desc limit 1), false)
  then raise exception 'Current Stage B approval and recipient review required' using errcode = '23514', detail = 'stage_b_required'; end if;
  if new.status = 'sent' then new.sent_at := clock_timestamp(); end if;
  perform pg_advisory_xact_lock(hashtextextended(new.workspace_id::text || ':outreach_dispatch', 0));
  select daily_send_cap into cap from public.workspaces where id = new.workspace_id;
  day_start := date_trunc('day', case new.status when 'queued' then greatest(coalesce(new.scheduled_for, now()), now())
    when 'sent' then new.sent_at else now() end, 'UTC');
  if (select count(*) from public.email_drafts_and_queue q where q.workspace_id = new.workspace_id and q.id <> new.id
    and q.status in ('queued', 'sending', 'sent')
    and (case when q.status = 'sent' then q.sent_at else greatest(coalesce(q.scheduled_for, q.queued_at, q.created_at), now()) end)
      >= day_start
    and (case when q.status = 'sent' then q.sent_at else greatest(coalesce(q.scheduled_for, q.queued_at, q.created_at), now()) end)
      < day_start + interval '24 hours') >= cap
  then raise exception 'Workspace daily cap reached' using errcode = '23514', detail = 'daily_cap'; end if;
  return new;
end;
$$;
create trigger guard_outreach_draft before insert or update of contact_id, sender_email, recipient_email, subject, body, scheduled_for, status, sent_at
  on public.email_drafts_and_queue for each row execute function kodnexus_private.guard_outreach_draft();

revoke insert on public.approval_records from service_role;

-- Research and outreach share the same atomic workspace counters and rate-limit cooldowns.
create function kodnexus_private.reserve_workspace_ai_quota(scope_id uuid, provider_key text, token_budget integer)
returns jsonb language plpgsql set search_path = '' as $$
declare quota public.ai_provider_quotas; clock_time timestamptz; next_reset timestamptz; blocked_until timestamptz;
  configured boolean := false; checked_ids uuid[] := '{}';
begin
  if provider_key is null or provider_key not in ('gemini', 'groq') or token_budget is null or token_budget not between 1 and 32768 then
    raise exception 'Invalid quota reservation' using errcode = '23514';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(scope_id::text || ':research:' || provider_key, 0));
  clock_time := clock_timestamp();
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
  return jsonb_build_object('state', 'reserved');
end;
$$;

create or replace function public.reserve_research_quota(scope_id uuid, target_job_id uuid, token uuid, provider_key text, token_budget integer)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare job public.research_jobs; reservation jsonb;
begin
  job := kodnexus_private.research_fence(scope_id, target_job_id, token);
  if provider_key = any(job.reserved_providers) then raise exception 'Duplicate reservation' using errcode = '23514'; end if;
  if not exists (select 1 from public.workspaces where id = scope_id and not emergency_kill_switch for share) then
    return jsonb_build_object('state', 'paused', 'reason', 'kill_switch', 'retryAt', clock_timestamp() + interval '5 minutes');
  end if;
  if kodnexus_private.research_subject(scope_id, job.lead_id) is null then
    return jsonb_build_object('state', 'blocked', 'reason', 'lead_unavailable');
  end if;
  reservation := kodnexus_private.reserve_workspace_ai_quota(scope_id, provider_key, token_budget);
  if reservation->>'state' = 'reserved' then
    update public.research_jobs set reserved_providers = array_append(reserved_providers, provider_key),
      lease_expires_at = clock_timestamp() + interval '150 seconds' where id = job.id;
    perform kodnexus_private.research_audit(scope_id, job.lead_id, 'quota_reserved',
      jsonb_build_object('jobId', job.id, 'provider', provider_key, 'tokens', token_budget));
  end if;
  return reservation;
end;
$$;

create function kodnexus_private.outreach_subject(scope_id uuid, target_lead_id uuid, target_contact_id uuid) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'companyName', l.company_name, 'campaignName', c.name,
    'offering', jsonb_build_object('name', o.name, 'description', o.description),
    'research', jsonb_build_object('id', r.id, 'summary', r.summary, 'painPoints', r.pain_points,
      'recommendedAngle', r.recommended_angle, 'sourceUrls', r.source_urls, 'sources', coalesce(r.raw_evidence_json->'sources', '[]'),
      'coverage', r.raw_evidence_json->>'coverage', 'citedIds', coalesce(r.raw_evidence_json->'citedIds', '[]'), 'updatedAt', r.updated_at),
    'approval', a.snapshot_hash, 'recipientReview', rr.reviewed_at)
  from public.leads l
  join public.campaigns c on (c.workspace_id, c.id) = (l.workspace_id, l.campaign_id)
  join public.company_offerings o on (o.workspace_id, o.id) = (c.workspace_id, c.offering_id)
  join public.company_research r on (r.workspace_id, r.lead_id) = (l.workspace_id, l.id)
  join public.outreach_recipient_reviews rr on (rr.workspace_id, rr.lead_id, rr.contact_id) = (l.workspace_id, l.id, target_contact_id)
  join lateral (select snapshot_hash from public.approval_records where workspace_id = l.workspace_id and entity_id = l.id
    and stage = 'lead_approval' order by decided_at desc, id desc limit 1) a on true
  where (l.workspace_id, l.id) = (scope_id, target_lead_id) and cardinality(r.source_urls) > 0;
$$;

create function kodnexus_private.outreach_event(job public.outreach_draft_jobs, event_name text, details jsonb) returns void
language plpgsql set search_path = '' as $$
begin
  insert into public.audit_logs (workspace_id, actor_user_id, actor_role, action, entity_type, entity_id, metadata_json)
    values (job.workspace_id, auth.uid(), kodnexus_private.current_workspace_role(job.workspace_id),
      'outreach_worker.' || event_name, 'lead', job.lead_id, jsonb_build_object('jobId', job.id, 'contactId', job.contact_id) || details);
  if event_name in ('queued', 'claimed', 'retry', 'failed', 'completed') then
    insert into public.lead_activity_events (workspace_id, lead_id, event_type, description)
      values (job.workspace_id, job.lead_id, 'outreach_worker.' || event_name, 'AI outreach draft ' || event_name);
  end if;
end;
$$;

create function public.enqueue_outreach_draft(scope_id uuid, target_contact_id uuid, sender text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare contact public.lead_contacts; job public.outreach_draft_jobs; reason text;
begin
  if auth.uid() is null or coalesce(kodnexus_private.current_workspace_role(scope_id), '') not in ('Founder', 'Admin', 'Business Developer') then
    raise exception 'Workspace sales access required' using errcode = '42501';
  end if;
  select * into contact from public.lead_contacts where (workspace_id, id) = (scope_id, target_contact_id);
  if not found then raise exception 'Contact unavailable' using errcode = '23514', detail = 'recipient_review_required'; end if;
  if sender is null or length(sender) > 254 or sender !~ '^[^@[:space:]]+@[^@[:space:]]+[.][^@[:space:]]+$' then
    raise exception 'Valid sender required' using errcode = '23514';
  end if;
  reason := kodnexus_private.outreach_block(scope_id, contact.lead_id, contact.id, contact.email);
  if reason is null and kodnexus_private.outreach_subject(scope_id, contact.lead_id, contact.id) is null then reason := 'research_required'; end if;
  if reason is not null then raise exception 'Outreach blocked: %', reason using errcode = '23514', detail = reason; end if;
  insert into public.outreach_draft_jobs (workspace_id, lead_id, contact_id, sender_email)
    values (scope_id, contact.lead_id, contact.id, sender) returning * into job;
  perform kodnexus_private.outreach_event(job, 'queued', '{}');
  return jsonb_build_object('id', job.id, 'status', job.status);
end;
$$;

create function kodnexus_private.outreach_job_subject(job public.outreach_draft_jobs) returns jsonb
language plpgsql set search_path = '' as $$
declare recipient text; reason text; subject jsonb;
begin
  select email into recipient from public.lead_contacts where (workspace_id, lead_id, id) = (job.workspace_id, job.lead_id, job.contact_id);
  reason := kodnexus_private.outreach_block(job.workspace_id, job.lead_id, job.contact_id, recipient);
  if reason is null then
    subject := kodnexus_private.outreach_subject(job.workspace_id, job.lead_id, job.contact_id);
    reason := case when subject is null then 'research_required' when job.subject_hash is not null
      and job.subject_hash <> encode(sha256(convert_to(subject::text, 'UTF8')), 'hex') then 'context_changed' end;
  end if;
  if reason is not null then return jsonb_build_object('state', 'blocked', 'reason', reason); end if;
  return jsonb_build_object('state', 'allowed', 'subject', subject, 'recipient', recipient);
end;
$$;

create function kodnexus_private.release_outreach_job(job public.outreach_draft_jobs, reason text, retry_at timestamptz)
returns jsonb language plpgsql set search_path = '' as $$
declare saved public.outreach_draft_jobs;
  unspent boolean := cardinality(job.reserved_providers) = 0 and reason in ('quota', 'quota_unconfigured', 'kill_switch');
begin
  update public.outreach_draft_jobs set
    status = case when retry_at is not null and (job.attempt_count < 3 or unspent) then 'queued' else 'failed' end,
    next_attempt_at = coalesce(greatest(retry_at, clock_timestamp() + make_interval(secs => 15 * (2 ^ greatest(job.attempt_count - 1, 0))::integer)), now()),
    attempt_count = case when unspent then greatest(0, job.attempt_count - 1) else job.attempt_count end,
    error_code = reason, subject_hash = null, lease_token = null, lease_expires_at = null, reserved_providers = '{}', updated_at = now()
    where id = job.id returning * into saved;
  perform kodnexus_private.outreach_event(saved, case when saved.status = 'queued' then 'retry' else 'failed' end,
    jsonb_build_object('reason', reason));
  return jsonb_build_object('state', saved.status, 'reason', reason);
end;
$$;

create function public.claim_outreach_draft(scope_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare job public.outreach_draft_jobs; context jsonb; subject jsonb;
begin
  if not exists (select 1 from public.workspaces where id = scope_id and not emergency_kill_switch) then
    return jsonb_build_object('state', 'paused');
  end if;
  select j.* into job from public.outreach_draft_jobs j where j.workspace_id = scope_id and
    ((j.status = 'queued' and j.next_attempt_at <= clock_timestamp())
      or (j.status = 'running' and j.lease_expires_at <= clock_timestamp()))
    order by next_attempt_at, id limit 1 for update of j skip locked;
  if not found then return jsonb_build_object('state', 'idle'); end if;
  if job.status = 'running' then return kodnexus_private.release_outreach_job(job, 'expired_lease', clock_timestamp()); end if;
  context := kodnexus_private.outreach_job_subject(job);
  if context->>'state' = 'blocked' then
    return kodnexus_private.release_outreach_job(job, context->>'reason',
      case when context->>'reason' = 'kill_switch' then now() + interval '5 minutes' end);
  end if;
  subject := context->'subject';
  update public.outreach_draft_jobs set status = 'running', attempt_count = attempt_count + 1,
    lease_token = gen_random_uuid(), lease_expires_at = clock_timestamp() + interval '120 seconds',
    subject_hash = encode(sha256(convert_to(subject::text, 'UTF8')), 'hex'), updated_at = now(), error_code = null
    where id = job.id returning * into job;
  perform kodnexus_private.outreach_event(job, 'claimed', '{}');
  return (subject - 'recipientReview' - 'approval') || jsonb_build_object('state', 'running', 'jobId', job.id, 'leaseToken', job.lease_token);
end;
$$;

create function kodnexus_private.outreach_fence(scope_id uuid, target_job_id uuid, token uuid) returns public.outreach_draft_jobs
language plpgsql set search_path = '' as $$
declare job public.outreach_draft_jobs;
begin
  select * into job from public.outreach_draft_jobs where workspace_id = scope_id and id = target_job_id for update;
  if not found or token is null or job.lease_token is distinct from token or job.status <> 'running' or job.lease_expires_at <= clock_timestamp()
  then raise exception 'Stale outreach draft lease' using errcode = '40001'; end if;
  return job;
end;
$$;

create function public.reserve_outreach_quota(scope_id uuid, target_job_id uuid, token uuid, provider_key text, token_budget integer)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare job public.outreach_draft_jobs; context jsonb; reservation jsonb;
begin
  job := kodnexus_private.outreach_fence(scope_id, target_job_id, token);
  if provider_key = any(job.reserved_providers) then raise exception 'Duplicate reservation' using errcode = '23514'; end if;
  perform 1 from public.workspaces where id = scope_id for share;
  context := kodnexus_private.outreach_job_subject(job);
  if context->>'state' = 'blocked' then return context; end if;
  reservation := kodnexus_private.reserve_workspace_ai_quota(scope_id, provider_key, token_budget);
  if reservation->>'state' = 'reserved' then
    update public.outreach_draft_jobs set reserved_providers = array_append(reserved_providers, provider_key),
      lease_expires_at = clock_timestamp() + interval '120 seconds' where id = job.id;
    perform kodnexus_private.outreach_event(job, 'quota_reserved', jsonb_build_object('provider', provider_key, 'tokens', token_budget));
  end if;
  return reservation;
end;
$$;

create function public.retry_outreach_draft(scope_id uuid, target_job_id uuid, token uuid, reason text,
  retry_at timestamptz, rate_limited_provider text default null, release_job boolean default true)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare job public.outreach_draft_jobs;
begin
  job := kodnexus_private.outreach_fence(scope_id, target_job_id, token);
  if reason is null or reason not in ('quota', 'quota_unconfigured', 'kill_switch', 'lead_unavailable', 'campaign_inactive',
    'india_excluded', 'suppressed', 'stage_a_required', 'legal_ineligible', 'recipient_review_required', 'research_required',
    'context_changed', 'rate_limited', 'provider_unavailable', 'provider_rejected', 'invalid_output')
  then raise exception 'Invalid outreach failure reason' using errcode = '23514'; end if;
  if reason = 'rate_limited' and retry_at is not null and rate_limited_provider = any(job.reserved_providers) then
    perform pg_advisory_xact_lock(hashtextextended(scope_id::text || ':research:' || rate_limited_provider, 0));
    insert into kodnexus_private.research_provider_cooldowns values (scope_id, rate_limited_provider, retry_at)
    on conflict (workspace_id, provider) do update set until_at = greatest(research_provider_cooldowns.until_at, excluded.until_at);
    perform kodnexus_private.outreach_event(job, 'rate_limited', jsonb_build_object('provider', rate_limited_provider, 'retryAt', retry_at));
  end if;
  if not release_job then return jsonb_build_object('state', 'running'); end if;
  return kodnexus_private.release_outreach_job(job, reason, retry_at);
end;
$$;

create function public.persist_outreach_draft(scope_id uuid, target_job_id uuid, token uuid, provider_key text, model_name text, output jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare job public.outreach_draft_jobs; context jsonb; draft_id uuid;
begin
  job := kodnexus_private.outreach_fence(scope_id, target_job_id, token);
  if provider_key is null or not (provider_key = any(job.reserved_providers)) then
    raise exception 'Draft provider must reserve quota' using errcode = '23514';
  end if;
  perform 1 from public.workspaces where id = scope_id for share;
  context := kodnexus_private.outreach_job_subject(job);
  if context->>'state' = 'blocked' then return context; end if;
  if coalesce(length(btrim(output->>'subject')), 0) not between 1 and 180 or coalesce(length(btrim(output->>'body')), 0) not between 1 and 1600
    or coalesce(length(btrim(output->>'followUpAngle')), 0) not between 1 and 600 or coalesce(length(model_name), 0) not between 1 and 120
    or jsonb_typeof(output->'citations') is distinct from 'array' or jsonb_array_length(output->'citations') not between 1 and 3
    or exists (select 1 from jsonb_array_elements_text(output->'citations') as reference
      where not ((context->'subject'->'research'->'sourceUrls') ? reference))
  then raise exception 'Draft must cite saved research' using errcode = '23514'; end if;
  insert into public.email_drafts_and_queue (workspace_id, lead_id, contact_id, sender_email, recipient_email, subject, body,
    generation_provider, generation_model, follow_up_angle, personalization_citations)
    values (scope_id, job.lead_id, job.contact_id, job.sender_email, context->>'recipient', output->>'subject',
      output->>'body', provider_key, model_name, output->>'followUpAngle', output->'citations') returning id into draft_id;
  update public.outreach_draft_jobs set status = 'completed', lease_token = null, lease_expires_at = null,
    reserved_providers = '{}', updated_at = now() where id = job.id;
  perform kodnexus_private.outreach_event(job, 'completed', jsonb_build_object('draftId', draft_id, 'provider', provider_key, 'model', model_name));
  return jsonb_build_object('state', 'completed', 'draftId', draft_id);
end;
$$;

revoke all on function kodnexus_private.outreach_suppressed(uuid, text, text), kodnexus_private.outreach_block(uuid, uuid, uuid, text), kodnexus_private.guard_outreach_draft(),
  kodnexus_private.reserve_workspace_ai_quota(uuid, text, integer), kodnexus_private.outreach_subject(uuid, uuid, uuid),
  kodnexus_private.outreach_event(public.outreach_draft_jobs, text, jsonb), kodnexus_private.outreach_job_subject(public.outreach_draft_jobs),
  kodnexus_private.release_outreach_job(public.outreach_draft_jobs, text, timestamptz), kodnexus_private.outreach_fence(uuid, uuid, uuid),
  public.review_outreach_recipient(uuid, uuid, text, text, text), public.enqueue_outreach_draft(uuid, uuid, text),
  public.claim_outreach_draft(uuid), public.reserve_outreach_quota(uuid, uuid, uuid, text, integer),
  public.retry_outreach_draft(uuid, uuid, uuid, text, timestamptz, text, boolean), public.persist_outreach_draft(uuid, uuid, uuid, text, text, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.review_outreach_recipient(uuid, uuid, text, text, text), public.enqueue_outreach_draft(uuid, uuid, text) to authenticated;
grant execute on function public.claim_outreach_draft(uuid), public.reserve_outreach_quota(uuid, uuid, uuid, text, integer),
  public.retry_outreach_draft(uuid, uuid, uuid, text, timestamptz, text, boolean), public.persist_outreach_draft(uuid, uuid, uuid, text, text, jsonb)
  to service_role;

commit;
