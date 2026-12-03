begin;

alter table public.lead_contacts add column public_source_evidence jsonb
  check (public_source_evidence is null or jsonb_typeof(public_source_evidence) = 'object');

alter function public.persist_research_result(uuid, uuid, uuid, text, text, jsonb, jsonb) rename to persist_workflow_research_result;
alter function public.persist_workflow_research_result(uuid, uuid, uuid, text, text, jsonb, jsonb) set schema kodnexus_private;
revoke all on function kodnexus_private.persist_workflow_research_result(uuid, uuid, uuid, text, text, jsonb, jsonb)
  from public, anon, authenticated, service_role;

create function public.persist_research_result(scope_id uuid, target_job_id uuid, token uuid,
  provider_key text, model_name text, result jsonb, evidence jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  saved jsonb; contacts jsonb := evidence #> '{workflow,contacts}'; legacy jsonb;
  site text := evidence #>> '{workflow,website}'; domain text; target uuid;
  contact jsonb; provenance jsonb; category text; email_address text; mailbox text;
  reference text; person_name text; person_role text; contact_key uuid; generic_found boolean := false;
begin
  if jsonb_typeof(contacts) is distinct from 'array' then
    return kodnexus_private.persist_workflow_research_result(scope_id, target_job_id, token, provider_key, model_name, result, evidence);
  end if;
  if not exists (select 1 from jsonb_array_elements(contacts) as entry(value) where value ? 'contactCategory') then
    return kodnexus_private.persist_workflow_research_result(scope_id, target_job_id, token, provider_key, model_name, result, evidence);
  end if;
  -- Preserve the old worker payload while validating enriched contacts before insertion.
  select coalesce(jsonb_agg(value order by ordinal), '[]'::jsonb) into legacy
    from jsonb_array_elements(contacts) with ordinality as entry(value, ordinal)
    where not (value ? 'contactCategory');
  saved := kodnexus_private.persist_workflow_research_result(scope_id, target_job_id, token, provider_key, model_name,
    result, jsonb_set(evidence, '{workflow,contacts}', legacy));
  if saved->>'state' is distinct from 'completed' or site is null or site !~ '^https://[a-z0-9.-]+$' then return saved; end if;

  select lead_id into target from public.research_jobs where (workspace_id, id) = (scope_id, target_job_id);
  domain := regexp_replace(substr(site, 9), '^www[.]', '');
  if not exists (select 1 from public.leads where (workspace_id, id, normalized_domain) = (scope_id, target, domain))
    then return saved; end if;

  for contact in select value from jsonb_array_elements(contacts) as entry(value) where value ? 'contactCategory' limit 20 loop
    category := contact->>'contactCategory';
    email_address := lower(contact->>'email');
    mailbox := split_part(email_address, '@', 1);
    reference := contact->>'source';
    person_name := nullif(btrim(contact->>'name'), '');
    person_role := nullif(btrim(contact->>'designation'), '');
    if category is null or category not in ('named_professional', 'generic_business', 'public_director')
      or contact->>'verificationStatus' is distinct from 'public_source_unverified'
      or reference is null or not starts_with(reference, site || '/') or length(reference) > 512
      or coalesce(length(btrim(contact->>'excerpt')), 0) not between 1 and 220
      or coalesce(contact->>'retrievedAt', '') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{3}Z$'
      or coalesce(length(person_role), 0) > 120
      or (category <> 'generic_business' and coalesce(length(person_name), 0) not between 5 and 120)
      or (category = 'public_director' and email_address is not null)
      or (category = 'generic_business' and email_address is null)
      or (email_address is not null and (split_part(email_address, '@', 2) <> domain
        or length(mailbox) not between 1 and 64 or email_address !~ '^[a-z0-9_.+-]+@[a-z0-9.-]+$'
        or mailbox ~ '(^|[._+-])(privacy|dpo|data[._-]?protection|gdpr|legal|compliance|abuse|security|postmaster|hostmaster|no[._-]?reply)([._+-]|$)'))
      or (category = 'generic_business' and mailbox !~ '^(info|contact|hello|enquiries|inquiries|office|sales|business|partnerships|press|support|studio|team)([.+-][a-z0-9]+)?$')
      or (category = 'named_professional' and mailbox !~ '^[a-z]+([.][a-z]+)?$')
    then continue; end if;

    provenance := jsonb_build_object('source', reference, 'excerpt', contact->>'excerpt', 'retrievedAt', contact->>'retrievedAt',
      'contactCategory', category, 'verificationStatus', 'public_source_unverified');
    select id into contact_key from public.lead_contacts c where (c.workspace_id, c.lead_id) = (scope_id, target)
      and ((email_address is not null and lower(c.email) = email_address) or
        (email_address is null and c.email is null and lower(c.full_name) = lower(person_name)))
      order by c.created_at, c.id limit 1;
    if contact_key is not null then
      update public.lead_contacts set public_source_evidence = provenance where (workspace_id, id) = (scope_id, contact_key)
        and source_ref = reference and (public_source_evidence is not null or verification_status = 'Public source / review required');
      continue;
    end if;

    insert into public.lead_contacts (workspace_id, lead_id, full_name, designation, email, contact_type,
      source_ref, verification_status, public_source_evidence)
    values (scope_id, target, person_name, person_role, email_address, case category
      when 'generic_business' then 'Published corporate mailbox' when 'public_director' then 'Public director'
      else case when email_address is null then 'Public team member' else 'Published named professional mailbox' end end,
      reference, 'public_source_unverified', provenance)
    returning id into contact_key;
    if email_address is not null then
      insert into public.outreach_recipient_reviews (workspace_id, lead_id, contact_id, email, source_ref, subscriber_type, basis, evidence)
      values (scope_id, target, contact_key, email_address, reference, 'unknown', 'blocked',
        'Published business email. Subscriber status and lawful basis require human review.');
    end if;
    generic_found := generic_found or category = 'generic_business';
  end loop;

  if generic_found then
    update public.leads set pipeline_stage = 'Researched' where (workspace_id, id) = (scope_id, target)
      and pipeline_stage = 'Contact Pending' and not lead_approved;
  end if;
  return saved;
end;
$$;
revoke all on function public.persist_research_result(uuid, uuid, uuid, text, text, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.persist_research_result(uuid, uuid, uuid, text, text, jsonb, jsonb) to service_role;

commit;
