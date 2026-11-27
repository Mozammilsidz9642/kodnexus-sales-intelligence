begin;

-- Support workspace-scoped foreign keys without changing earlier migrations.
create unique index campaigns_workspace_id_id_idx on public.campaigns (workspace_id, id);
create unique index workspace_members_workspace_id_id_idx on public.workspace_members (workspace_id, id);

create table public.data_sources (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete restrict,
  provider_key text not null check (provider_key ~ '^[a-z0-9][a-z0-9_-]*$'),
  name text not null check (btrim(name) <> ''),
  geo_scope text[] not null check (cardinality(geo_scope) > 0),
  is_enabled boolean not null default false,
  quota_used integer not null default 0 check (quota_used >= 0),
  quota_limit integer check (quota_limit >= 0),
  updated_at timestamptz not null default now(),
  unique (workspace_id, provider_key),
  check (quota_limit is null or quota_used <= quota_limit)
);

create table public.discovery_jobs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete restrict,
  campaign_id uuid not null,
  trigger_type text not null check (trigger_type in ('manual', 'scheduled', 'retry')),
  status text not null default 'queued'
    check (status in ('queued', 'running', 'paused', 'completed', 'failed', 'cancelled')),
  current_stage text not null default 'queued' check (btrim(current_stage) <> ''),
  progress_pct numeric not null default 0 check (progress_pct between 0 and 100),
  config_snapshot_json jsonb not null default '{"excludeIndiaDefault": true}'::jsonb
    check (
      jsonb_typeof(config_snapshot_json) = 'object'
      and coalesce(jsonb_typeof(config_snapshot_json -> 'excludeIndiaDefault') = 'boolean', false)
    ),
  checkpoint_json jsonb not null default '{}'::jsonb check (jsonb_typeof(checkpoint_json) = 'object'),
  is_paused_manually boolean not null default false,
  error_message text,
  started_at timestamptz,
  updated_at timestamptz not null default now(),
  foreign key (workspace_id, campaign_id)
    references public.campaigns (workspace_id, id) on delete restrict
);

create table public.leads (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete restrict,
  campaign_id uuid,
  company_name text not null check (btrim(company_name) <> ''),
  website_url text check (website_url ~* '^https?://[^[:space:]]+$'),
  normalized_domain text check (
    length(normalized_domain) <= 253
    and normalized_domain !~ '^www[.][^.]+[.]'
    and normalized_domain ~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?[.])+[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$'
  ),
  country text,
  region_state text,
  city text,
  industry text,
  sub_industry text,
  company_size text,
  company_type text,
  pipeline_stage text not null default 'Newly Discovered' check (btrim(pipeline_stage) <> ''),
  priority text,
  assigned_to_member_id uuid,
  lead_approved boolean not null default false,
  lead_approved_by uuid,
  lead_approved_at timestamptz,
  legal_eligibility text not null default 'Unknown' check (legal_eligibility in ('Unknown', 'Eligible', 'Ineligible')),
  opted_out boolean not null default false,
  archived boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, id),
  -- Leads with no known domain can coexist. Known domains are unique within a workspace.
  unique (workspace_id, normalized_domain),
  foreign key (workspace_id, campaign_id)
    references public.campaigns (workspace_id, id) on delete restrict,
  foreign key (workspace_id, assigned_to_member_id)
    references public.workspace_members (workspace_id, id) on delete set null (assigned_to_member_id),
  foreign key (workspace_id, lead_approved_by)
    references public.workspace_members (workspace_id, user_id) on delete set null (lead_approved_by)
);

create table public.lead_contacts (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  lead_id uuid not null,
  full_name text,
  designation text,
  email text check (btrim(email) <> ''),
  contact_type text,
  mx_valid boolean,
  mailbox_confirmed boolean not null default false,
  verification_status text not null default 'Contact Pending' check (btrim(verification_status) <> ''),
  source_ref text,
  created_at timestamptz not null default now(),
  check (not mailbox_confirmed or email is not null),
  foreign key (workspace_id, lead_id)
    references public.leads (workspace_id, id) on delete cascade
);

create index discovery_jobs_campaign_idx on public.discovery_jobs (workspace_id, campaign_id);
create index discovery_jobs_queue_idx on public.discovery_jobs (status, updated_at, id)
  where status in ('queued', 'running', 'paused');
create index leads_campaign_idx on public.leads (workspace_id, campaign_id);
create index leads_assigned_member_idx on public.leads (workspace_id, assigned_to_member_id);
create index leads_approver_idx on public.leads (workspace_id, lead_approved_by);
create index lead_contacts_lead_idx on public.lead_contacts (workspace_id, lead_id);

create function kodnexus_private.touch_discovery_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

revoke all on function kodnexus_private.touch_discovery_updated_at() from public;

create trigger data_sources_refresh_updated_at before update on public.data_sources
  for each row execute function kodnexus_private.touch_discovery_updated_at();
create trigger discovery_jobs_refresh_updated_at before update on public.discovery_jobs
  for each row execute function kodnexus_private.touch_discovery_updated_at();
create trigger leads_refresh_updated_at before update on public.leads
  for each row execute function kodnexus_private.touch_discovery_updated_at();

alter table public.data_sources enable row level security;
alter table public.discovery_jobs enable row level security;
alter table public.leads enable row level security;
alter table public.lead_contacts enable row level security;

revoke all on public.data_sources, public.discovery_jobs, public.leads, public.lead_contacts
  from public, anon, authenticated, service_role;

grant select on public.data_sources, public.discovery_jobs, public.leads, public.lead_contacts
  to authenticated;

grant insert (workspace_id, provider_key, name, geo_scope, is_enabled, quota_limit),
  update (name, geo_scope, is_enabled, quota_limit) on public.data_sources to authenticated;

-- The worker owns job status and checkpoints. Authenticated operators can enqueue or request pause/resume.
grant insert (workspace_id, campaign_id, trigger_type, config_snapshot_json),
  update (is_paused_manually) on public.discovery_jobs to authenticated;

-- Approval, legal eligibility, opt-out and contact verification state use trusted service writes.
grant insert (
    workspace_id, campaign_id, company_name, website_url, normalized_domain, country, region_state,
    city, industry, sub_industry, company_size, company_type, pipeline_stage, priority,
    assigned_to_member_id, archived
  ),
  update (
    campaign_id, company_name, website_url, normalized_domain, country, region_state, city, industry,
    sub_industry, company_size, company_type, pipeline_stage, priority, assigned_to_member_id, archived
  ) on public.leads to authenticated;

grant insert (workspace_id, lead_id, full_name, designation, email, contact_type, source_ref),
  update (full_name, designation, contact_type, source_ref) on public.lead_contacts to authenticated;

grant select, insert, update, delete
  on public.data_sources, public.discovery_jobs, public.leads, public.lead_contacts to service_role;

create policy data_sources_read_members on public.data_sources
  for select to authenticated
  using (kodnexus_private.current_workspace_role(workspace_id) is not null);

create policy data_sources_manage on public.data_sources
  for all to authenticated
  using (kodnexus_private.current_workspace_role(workspace_id) in ('Founder', 'Admin'))
  with check (kodnexus_private.current_workspace_role(workspace_id) in ('Founder', 'Admin'));

create policy discovery_jobs_read_members on public.discovery_jobs
  for select to authenticated
  using (kodnexus_private.current_workspace_role(workspace_id) is not null);

create policy discovery_jobs_enqueue on public.discovery_jobs
  for insert to authenticated
  with check (
    trigger_type in ('manual', 'retry')
    and kodnexus_private.current_workspace_role(workspace_id) in ('Founder', 'Admin', 'Business Developer', 'Researcher')
  );

create policy discovery_jobs_request_pause on public.discovery_jobs
  for update to authenticated
  using (
    status in ('queued', 'running', 'paused')
    and kodnexus_private.current_workspace_role(workspace_id) in ('Founder', 'Admin', 'Business Developer', 'Researcher')
  );

create policy leads_read_members on public.leads
  for select to authenticated
  using (kodnexus_private.current_workspace_role(workspace_id) is not null);

create policy leads_write_operators on public.leads
  for all to authenticated
  using (kodnexus_private.current_workspace_role(workspace_id) in ('Founder', 'Admin', 'Business Developer', 'Researcher'))
  with check (kodnexus_private.current_workspace_role(workspace_id) in ('Founder', 'Admin', 'Business Developer', 'Researcher'));

create policy lead_contacts_read_members on public.lead_contacts
  for select to authenticated
  using (kodnexus_private.current_workspace_role(workspace_id) is not null);

create policy lead_contacts_write_operators on public.lead_contacts
  for all to authenticated
  using (kodnexus_private.current_workspace_role(workspace_id) in ('Founder', 'Admin', 'Business Developer', 'Researcher'))
  with check (kodnexus_private.current_workspace_role(workspace_id) in ('Founder', 'Admin', 'Business Developer', 'Researcher'));

commit;
