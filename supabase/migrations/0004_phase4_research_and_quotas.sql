begin;

create table public.company_research_findings (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  lead_id uuid not null,
  provider_used text not null check (provider_used in ('gemini', 'groq')),
  business_summary text not null check (btrim(business_summary) <> ''),
  detected_gaps_json jsonb not null default '[]'::jsonb
    check (jsonb_typeof(detected_gaps_json) = 'array'),
  recommended_service_id uuid,
  opportunity_score numeric not null check (opportunity_score between 0 and 100),
  service_fit_score numeric not null check (service_fit_score between 0 and 100),
  confidence_score numeric not null check (confidence_score between 0 and 100),
  contact_quality_score numeric not null check (contact_quality_score between 0 and 100),
  evidence_json jsonb not null default '[]'::jsonb check (jsonb_typeof(evidence_json) = 'array'),
  created_at timestamptz not null default now(),
  foreign key (workspace_id, lead_id)
    references public.leads (workspace_id, id) on delete cascade,
  foreign key (workspace_id, recommended_service_id)
    references public.company_offerings (workspace_id, id) on delete set null (recommended_service_id)
);

create index company_research_findings_lead_idx
  on public.company_research_findings (workspace_id, lead_id, created_at desc, id);
create index company_research_findings_service_idx
  on public.company_research_findings (workspace_id, recommended_service_id)
  where recommended_service_id is not null;

create table public.ai_provider_quotas (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete restrict,
  provider text not null check (provider in ('gemini', 'groq')),
  window_type text not null check (window_type in ('minute', 'day', 'month')),
  requests_used bigint not null default 0 check (requests_used between 0 and 9007199254740991),
  requests_limit bigint check (requests_limit between 0 and 9007199254740991),
  tokens_used bigint not null default 0 check (tokens_used between 0 and 9007199254740991),
  resets_at timestamptz,
  updated_at timestamptz not null default now(),
  unique (workspace_id, provider, window_type)
);

create function kodnexus_private.touch_ai_provider_quota_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

revoke all on function kodnexus_private.touch_ai_provider_quota_updated_at() from public;

create trigger ai_provider_quotas_refresh_updated_at before update on public.ai_provider_quotas
  for each row execute function kodnexus_private.touch_ai_provider_quota_updated_at();

alter table public.company_research_findings enable row level security;
alter table public.ai_provider_quotas enable row level security;

revoke all on public.company_research_findings, public.ai_provider_quotas
  from public, anon, authenticated, service_role;

grant select on public.company_research_findings, public.ai_provider_quotas to authenticated;
grant select, insert, update, delete
  on public.company_research_findings, public.ai_provider_quotas to service_role;

create policy company_research_findings_read_members on public.company_research_findings
  for select to authenticated
  using (kodnexus_private.current_workspace_role(workspace_id) is not null);

create policy ai_provider_quotas_read_operators on public.ai_provider_quotas
  for select to authenticated
  using (
    kodnexus_private.current_workspace_role(workspace_id) in ('Founder', 'Admin', 'Business Developer', 'Researcher')
  );

commit;
