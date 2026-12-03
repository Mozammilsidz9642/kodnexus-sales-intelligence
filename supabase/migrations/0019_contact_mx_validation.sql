begin;

alter table public.lead_contacts
  add column mx_status text not null default 'unverified' check (mx_status in ('available', 'unavailable', 'unverified')),
  add column mx_checked_at timestamptz;

alter function public.persist_research_result(uuid, uuid, uuid, text, text, jsonb, jsonb) rename to persist_contact_research_result;
alter function public.persist_contact_research_result(uuid, uuid, uuid, text, text, jsonb, jsonb) set schema kodnexus_private;
revoke all on function kodnexus_private.persist_contact_research_result(uuid, uuid, uuid, text, text, jsonb, jsonb)
  from public, anon, authenticated, service_role;

create function public.persist_research_result(scope_id uuid, target_job_id uuid, token uuid,
  provider_key text, model_name text, result jsonb, evidence jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  saved jsonb; target uuid; domain text; site text := evidence #>> '{workflow,website}';
  mail jsonb := evidence->'domainMail'; status text; checked timestamptz;
begin
  saved := kodnexus_private.persist_contact_research_result(scope_id, target_job_id, token, provider_key, model_name, result, evidence);
  if saved->>'state' is distinct from 'completed' or site is null or site !~ '^https://[a-z0-9.-]+$' then return saved; end if;
  domain := regexp_replace(substr(site, 9), '^www[.]', '');
  status := mail->>'mxStatus';
  if domain is distinct from mail->>'domain' or status is null or status not in ('available', 'unavailable', 'unverified')
    or mail->'mailboxExistenceVerified' is distinct from 'false'::jsonb
    or coalesce(mail->>'checkedAt', '') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{3}Z$'
  then return saved; end if;
  begin
    checked := (mail->>'checkedAt')::timestamptz;
  exception when invalid_datetime_format or datetime_field_overflow then return saved;
  end;
  select j.lead_id into target from public.research_jobs j join public.leads l
    on (l.workspace_id, l.id) = (j.workspace_id, j.lead_id)
    where (j.workspace_id, j.id, l.normalized_domain) = (scope_id, target_job_id, domain);
  if target is not null then
    -- An MX observation never changes mailbox confirmation or recipient review.
    update public.lead_contacts c set mx_status = status, mx_checked_at = checked
      where (c.workspace_id, c.lead_id) = (scope_id, target)
        and split_part(lower(c.email), '@', 2) = domain and c.public_source_evidence is not null
        and (c.mx_checked_at is null or c.mx_checked_at <= checked);
  end if;
  return saved;
end;
$$;
revoke all on function public.persist_research_result(uuid, uuid, uuid, text, text, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.persist_research_result(uuid, uuid, uuid, text, text, jsonb, jsonb) to service_role;

commit;
