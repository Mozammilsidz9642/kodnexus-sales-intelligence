begin;

create table public.workspaces (
  id uuid primary key default gen_random_uuid(),
  name text not null check (btrim(name) <> ''),
  slug text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  exclude_india_default boolean not null default true,
  daily_send_cap integer not null default 0 check (daily_send_cap >= 0),
  emergency_kill_switch boolean not null default false,
  created_at timestamptz not null default now()
);

create table public.workspace_members (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete restrict,
  user_id uuid references auth.users (id) on delete restrict,
  email text not null check (btrim(email) <> ''),
  full_name text,
  title text,
  role text not null check (role in ('Founder', 'Admin', 'Business Developer', 'Researcher', 'Viewer')),
  status text not null default 'invited' check (status in ('invited', 'active', 'inactive')),
  created_at timestamptz not null default now(),
  unique (workspace_id, user_id),
  check (status <> 'active' or user_id is not null)
);

create unique index workspace_members_workspace_email_idx
  on public.workspace_members (workspace_id, lower(email));

create index workspace_members_active_founders_idx on public.workspace_members (workspace_id)
  where role = 'Founder' and status = 'active';

create table public.audit_logs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete restrict,
  actor_user_id uuid,
  actor_role text check (actor_role in ('Founder', 'Admin', 'Business Developer', 'Researcher', 'Viewer')),
  action text not null check (btrim(action) <> ''),
  entity_type text not null check (btrim(entity_type) <> ''),
  entity_id uuid,
  metadata_json jsonb not null default '{}'::jsonb check (jsonb_typeof(metadata_json) = 'object'),
  created_at timestamptz not null default now()
);

create index audit_logs_workspace_created_idx on public.audit_logs (workspace_id, created_at desc, id);

alter table public.workspaces enable row level security;
alter table public.workspace_members enable row level security;
alter table public.audit_logs enable row level security;

revoke all on public.workspaces, public.workspace_members, public.audit_logs
  from public, anon, authenticated, service_role;

grant select on public.workspaces, public.workspace_members, public.audit_logs to authenticated;
grant update (name, slug, exclude_india_default, daily_send_cap, emergency_kill_switch)
  on public.workspaces to authenticated;
grant insert (workspace_id, email, full_name, title, role)
  on public.workspace_members to authenticated;
grant update (full_name, title, role, status) on public.workspace_members to authenticated;
grant delete on public.workspace_members to authenticated;

grant select, insert, update on public.workspaces to service_role;
grant select, insert, delete on public.workspace_members to service_role;
grant update (user_id, email, full_name, title, role, status)
  on public.workspace_members to service_role;
grant select, insert on public.audit_logs to service_role;

create schema kodnexus_private;
revoke all on schema kodnexus_private from public;

-- The definer lookup avoids re-entering the membership policies.
create function kodnexus_private.current_workspace_role(target_workspace_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select member.role
  from public.workspace_members as member
  where member.workspace_id = target_workspace_id
    and member.user_id = (select auth.uid())
    and member.status = 'active';
$$;

revoke all on function kodnexus_private.current_workspace_role(uuid) from public;
grant execute on function kodnexus_private.current_workspace_role(uuid) to authenticated;

create policy workspaces_read_members on public.workspaces
  for select to authenticated
  using (kodnexus_private.current_workspace_role(id) is not null);

create policy workspaces_update_managers on public.workspaces
  for update to authenticated
  using (kodnexus_private.current_workspace_role(id) in ('Founder', 'Admin'))
  with check (kodnexus_private.current_workspace_role(id) in ('Founder', 'Admin'));

create policy workspace_members_read_self_or_managers on public.workspace_members
  for select to authenticated
  using (
    case kodnexus_private.current_workspace_role(workspace_id)
      when 'Founder' then true
      when 'Admin' then true
      else kodnexus_private.current_workspace_role(workspace_id) is not null
        and user_id = (select auth.uid())
    end
  );

create policy workspace_members_invite on public.workspace_members
  for insert to authenticated
  with check (
    status = 'invited'
    and user_id is null
    and (
      kodnexus_private.current_workspace_role(workspace_id) = 'Founder'
      or (role <> 'Founder' and kodnexus_private.current_workspace_role(workspace_id) = 'Admin')
    )
  );

create policy workspace_members_update on public.workspace_members
  for update to authenticated
  using (
    kodnexus_private.current_workspace_role(workspace_id) = 'Founder'
    or (role <> 'Founder' and kodnexus_private.current_workspace_role(workspace_id) = 'Admin')
  )
  with check (
    kodnexus_private.current_workspace_role(workspace_id) = 'Founder'
    or (role <> 'Founder' and kodnexus_private.current_workspace_role(workspace_id) = 'Admin')
  );

create policy workspace_members_delete on public.workspace_members
  for delete to authenticated
  using (
    kodnexus_private.current_workspace_role(workspace_id) = 'Founder'
    or (role <> 'Founder' and kodnexus_private.current_workspace_role(workspace_id) = 'Admin')
  );

create policy audit_logs_read_managers on public.audit_logs
  for select to authenticated
  using (kodnexus_private.current_workspace_role(workspace_id) in ('Founder', 'Admin'));

create function kodnexus_private.require_active_founder()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  target_workspace_id uuid;
begin
  if tg_op = 'INSERT' then
    target_workspace_id := new.id;
  else
    target_workspace_id := old.workspace_id;
  end if;

  -- Force concurrent Founder reductions to update the same row. With a stale
  -- repeatable-read snapshot, PostgreSQL rejects the second update.
  update public.workspaces as workspace
  set name = workspace.name
  where workspace.id = target_workspace_id;

  if found and not exists (
    select 1
    from public.workspace_members as member
    where member.workspace_id = target_workspace_id
      and member.role = 'Founder'
      and member.status = 'active'
  ) then
    raise exception 'Workspace must retain at least one active Founder'
      using errcode = '23514';
  end if;

  return null;
end;
$$;

revoke all on function kodnexus_private.require_active_founder() from public;

-- Trusted onboarding inserts the workspace and initial active Founder together.
create constraint trigger workspaces_require_initial_founder
  after insert on public.workspaces
  deferrable initially deferred
  for each row
  execute function kodnexus_private.require_active_founder();

create trigger workspace_members_guard_founder_updates
  after update on public.workspace_members
  for each row
  when (
    old.role = 'Founder' and old.status = 'active'
    and (
      new.role <> 'Founder' or new.status <> 'active'
      or new.workspace_id <> old.workspace_id
    )
  )
  execute function kodnexus_private.require_active_founder();

create trigger workspace_members_guard_founder_deletes
  after delete on public.workspace_members
  for each row
  when (old.role = 'Founder' and old.status = 'active')
  execute function kodnexus_private.require_active_founder();

commit;
