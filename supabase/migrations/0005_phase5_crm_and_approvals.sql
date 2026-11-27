begin;

create table public.lead_notes (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  lead_id uuid not null,
  author_member_id uuid,
  body text not null check (btrim(body) <> ''),
  created_at timestamptz not null default now(),
  foreign key (workspace_id, lead_id)
    references public.leads (workspace_id, id) on delete cascade,
  foreign key (workspace_id, author_member_id)
    references public.workspace_members (workspace_id, id) on delete set null (author_member_id)
);

create index lead_notes_timeline_idx on public.lead_notes (workspace_id, lead_id, created_at desc, id);
create index lead_notes_author_idx on public.lead_notes (workspace_id, author_member_id)
  where author_member_id is not null;

create table public.lead_tags (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  lead_id uuid not null,
  tag_label text not null check (btrim(tag_label) <> ''),
  foreign key (workspace_id, lead_id)
    references public.leads (workspace_id, id) on delete cascade
);

create unique index lead_tags_label_idx
  on public.lead_tags (workspace_id, lead_id, lower(btrim(tag_label)));

create table public.lead_activity_events (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  lead_id uuid not null,
  actor_member_id uuid,
  event_type text not null check (btrim(event_type) <> ''),
  description text not null check (btrim(description) <> ''),
  created_at timestamptz not null default now(),
  foreign key (workspace_id, lead_id)
    references public.leads (workspace_id, id) on delete cascade,
  foreign key (workspace_id, actor_member_id)
    references public.workspace_members (workspace_id, id) on delete set null (actor_member_id)
);

create index lead_activity_events_timeline_idx
  on public.lead_activity_events (workspace_id, lead_id, created_at desc, id);
create index lead_activity_events_actor_idx on public.lead_activity_events (workspace_id, actor_member_id)
  where actor_member_id is not null;

create table public.approval_records (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  -- Phase 5 scopes both stages to a lead. Stage B identifies the reviewed email by its snapshot hash.
  entity_type text not null check (entity_type = 'lead'),
  entity_id uuid not null,
  stage text not null check (stage in ('lead_approval', 'email_approval')),
  decision text not null check (decision in ('approved', 'rejected', 'revoked')),
  snapshot_hash text not null check (snapshot_hash ~ '^[0-9a-f]{64}$'),
  decided_by_member_id uuid,
  decided_at timestamptz not null default now(),
  invalidated_at timestamptz check (invalidated_at >= decided_at),
  foreign key (workspace_id, entity_id)
    references public.leads (workspace_id, id) on delete cascade,
  foreign key (workspace_id, decided_by_member_id)
    references public.workspace_members (workspace_id, id) on delete set null (decided_by_member_id)
);

create index approval_records_history_idx
  on public.approval_records (workspace_id, entity_id, stage, decided_at desc, id);
create index approval_records_reviewer_idx on public.approval_records (workspace_id, decided_by_member_id)
  where decided_by_member_id is not null;

alter table public.lead_notes enable row level security;
alter table public.lead_tags enable row level security;
alter table public.lead_activity_events enable row level security;
alter table public.approval_records enable row level security;

revoke all on public.lead_notes, public.lead_tags, public.lead_activity_events, public.approval_records
  from public, anon, authenticated, service_role;

grant select on public.lead_notes, public.lead_tags, public.lead_activity_events, public.approval_records
  to authenticated;
grant insert (workspace_id, lead_id, author_member_id, body) on public.lead_notes to authenticated;
grant insert (workspace_id, lead_id, tag_label), update (tag_label)
  on public.lead_tags to authenticated;
grant delete on public.lead_tags to authenticated;

-- The trusted server records activity and approval decisions after checking the human actor.
grant select, insert on public.lead_notes, public.lead_activity_events, public.approval_records
  to service_role;
grant update (invalidated_at) on public.approval_records to service_role;
grant select, insert, update, delete on public.lead_tags to service_role;

create policy lead_notes_read_members on public.lead_notes
  for select to authenticated
  using (kodnexus_private.current_workspace_role(workspace_id) is not null);

create policy lead_notes_insert_as_author on public.lead_notes
  for insert to authenticated
  with check (
    kodnexus_private.current_workspace_role(workspace_id) in ('Founder', 'Admin', 'Business Developer', 'Researcher')
    and exists (
      select 1 from public.workspace_members as author
      where author.workspace_id = lead_notes.workspace_id
        and author.id = lead_notes.author_member_id
        and author.user_id = (select auth.uid())
        and author.status = 'active'
    )
  );

create policy lead_tags_read_members on public.lead_tags
  for select to authenticated
  using (kodnexus_private.current_workspace_role(workspace_id) is not null);

create policy lead_tags_manage on public.lead_tags
  for all to authenticated
  using (kodnexus_private.current_workspace_role(workspace_id) in ('Founder', 'Admin', 'Business Developer'))
  with check (kodnexus_private.current_workspace_role(workspace_id) in ('Founder', 'Admin', 'Business Developer'));

create policy lead_activity_events_read_members on public.lead_activity_events
  for select to authenticated
  using (kodnexus_private.current_workspace_role(workspace_id) is not null);

create policy approval_records_read_members on public.approval_records
  for select to authenticated
  using (kodnexus_private.current_workspace_role(workspace_id) is not null);

commit;
