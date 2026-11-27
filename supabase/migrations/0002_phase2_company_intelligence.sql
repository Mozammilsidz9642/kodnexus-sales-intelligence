begin;

create table public.company_profiles (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null unique references public.workspaces (id) on delete restrict,
  website_url text not null check (website_url ~* '^https?://[^[:space:]]+$'),
  summary text not null check (btrim(summary) <> ''),
  target_markets text[] not null default '{}',
  capabilities text[] not null default '{}',
  opportunities text[] not null default '{}',
  approved_by uuid references auth.users (id) on delete restrict,
  approved_at timestamptz,
  updated_at timestamptz not null default now(),
  unique (workspace_id, id),
  check ((approved_by is null) = (approved_at is null))
);

create table public.company_offerings (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  company_profile_id uuid not null,
  name text not null check (btrim(name) <> ''),
  category text not null check (btrim(category) <> ''),
  description text not null check (btrim(description) <> ''),
  target_industries text[] not null default '{}',
  is_active boolean not null default true,
  unique (workspace_id, id),
  foreign key (workspace_id, company_profile_id)
    references public.company_profiles (workspace_id, id) on delete restrict
);

create table public.icp_profiles (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete restrict,
  name text not null check (btrim(name) <> ''),
  -- Targeting fields use the same camelCase keys as the shared ICP filter schema.
  filters_json jsonb not null default '{"excludeIndia": true}'::jsonb
    check (
      jsonb_typeof(filters_json) = 'object'
      and (not (filters_json ? 'excludeIndia') or jsonb_typeof(filters_json -> 'excludeIndia') = 'boolean')
    ),
  min_opportunity_score numeric not null check (min_opportunity_score between 0 and 100),
  min_confidence_score numeric not null check (min_confidence_score between 0 and 100),
  created_at timestamptz not null default now(),
  unique (workspace_id, id)
);

create table public.campaigns (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete restrict,
  icp_id uuid not null,
  name text not null check (btrim(name) <> ''),
  offering_id uuid not null,
  discovery_mode text not null check (discovery_mode in ('Automatic', 'Manual', 'Hybrid')),
  daily_target integer not null check (daily_target > 0),
  status text not null default 'Draft' check (status in ('Draft', 'Active', 'Paused', 'Archived')),
  is_paused_manually boolean not null default false,
  created_at timestamptz not null default now(),
  foreign key (workspace_id, icp_id)
    references public.icp_profiles (workspace_id, id) on delete restrict,
  foreign key (workspace_id, offering_id)
    references public.company_offerings (workspace_id, id) on delete restrict
);

create index company_offerings_profile_idx
  on public.company_offerings (workspace_id, company_profile_id);
create index campaigns_icp_idx on public.campaigns (workspace_id, icp_id);
create index campaigns_offering_idx on public.campaigns (workspace_id, offering_id);

create function kodnexus_private.update_company_profile_timestamp()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

revoke all on function kodnexus_private.update_company_profile_timestamp() from public;

create trigger company_profiles_refresh_updated_at
  before update on public.company_profiles
  for each row execute function kodnexus_private.update_company_profile_timestamp();

alter table public.company_profiles enable row level security;
alter table public.company_offerings enable row level security;
alter table public.icp_profiles enable row level security;
alter table public.campaigns enable row level security;

revoke all on public.company_profiles, public.company_offerings, public.icp_profiles, public.campaigns
  from public, anon, authenticated, service_role;

grant select, delete on public.company_profiles, public.company_offerings, public.icp_profiles, public.campaigns
  to authenticated;

-- Approval metadata is written only by a trusted server-side approval flow.
grant insert (workspace_id, website_url, summary, target_markets, capabilities, opportunities),
  update (website_url, summary, target_markets, capabilities, opportunities)
  on public.company_profiles to authenticated;

grant insert (workspace_id, company_profile_id, name, category, description, target_industries, is_active),
  update (name, category, description, target_industries, is_active)
  on public.company_offerings to authenticated;

grant insert (workspace_id, name, filters_json, min_opportunity_score, min_confidence_score),
  update (name, filters_json, min_opportunity_score, min_confidence_score)
  on public.icp_profiles to authenticated;

grant insert (workspace_id, icp_id, name, offering_id, discovery_mode, daily_target, status, is_paused_manually),
  update (icp_id, name, offering_id, discovery_mode, daily_target, status, is_paused_manually)
  on public.campaigns to authenticated;

grant select, insert, update, delete
  on public.company_profiles, public.company_offerings, public.icp_profiles, public.campaigns
  to service_role;

create policy company_profiles_read_members on public.company_profiles
  for select to authenticated
  using (kodnexus_private.current_workspace_role(workspace_id) is not null);

create policy company_profiles_manage on public.company_profiles
  for all to authenticated
  using (kodnexus_private.current_workspace_role(workspace_id) in ('Founder', 'Admin'))
  with check (kodnexus_private.current_workspace_role(workspace_id) in ('Founder', 'Admin'));

create policy company_offerings_read_members on public.company_offerings
  for select to authenticated
  using (kodnexus_private.current_workspace_role(workspace_id) is not null);

create policy company_offerings_manage on public.company_offerings
  for all to authenticated
  using (kodnexus_private.current_workspace_role(workspace_id) in ('Founder', 'Admin'))
  with check (kodnexus_private.current_workspace_role(workspace_id) in ('Founder', 'Admin'));

create policy icp_profiles_read_members on public.icp_profiles
  for select to authenticated
  using (kodnexus_private.current_workspace_role(workspace_id) is not null);

create policy icp_profiles_manage on public.icp_profiles
  for all to authenticated
  using (kodnexus_private.current_workspace_role(workspace_id) in ('Founder', 'Admin', 'Business Developer'))
  with check (kodnexus_private.current_workspace_role(workspace_id) in ('Founder', 'Admin', 'Business Developer'));

create policy campaigns_read_members on public.campaigns
  for select to authenticated
  using (kodnexus_private.current_workspace_role(workspace_id) is not null);

create policy campaigns_manage on public.campaigns
  for all to authenticated
  using (kodnexus_private.current_workspace_role(workspace_id) in ('Founder', 'Admin', 'Business Developer'))
  with check (kodnexus_private.current_workspace_role(workspace_id) in ('Founder', 'Admin', 'Business Developer'));

commit;
