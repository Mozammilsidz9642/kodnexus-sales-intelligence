begin;

create unique index lead_contacts_workspace_lead_id_idx
  on public.lead_contacts (workspace_id, lead_id, id);

create table public.suppression_entries (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete restrict,
  email_or_domain text not null check (
    email_or_domain <> '' and email_or_domain = lower(btrim(email_or_domain))
  ),
  reason text not null check (btrim(reason) <> ''),
  source text not null check (btrim(source) <> ''),
  created_at timestamptz not null default now(),
  unique (workspace_id, email_or_domain)
);

create table public.email_drafts_and_queue (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  lead_id uuid not null,
  contact_id uuid,
  sender_email text not null check (btrim(sender_email) <> ''),
  recipient_email text not null check (btrim(recipient_email) <> ''),
  subject text not null check (btrim(subject) <> ''),
  body text not null check (btrim(body) <> ''),
  content_hash text check (content_hash ~ '^[0-9a-f]{64}$'),
  approved_snapshot_hash text check (approved_snapshot_hash ~ '^[0-9a-f]{64}$'),
  email_approved boolean not null default false,
  email_approved_by uuid,
  status text not null default 'draft'
    check (status in ('draft', 'approved', 'queued', 'sending', 'sent', 'failed', 'blocked', 'cancelled')),
  scheduled_for timestamptz,
  sent_at timestamptz,
  error_detail text,
  send_key text check (btrim(send_key) <> ''),
  created_at timestamptz not null default now(),
  unique (workspace_id, lead_id, id),
  unique (workspace_id, send_key),
  check (
    not email_approved or (
      content_hash is not null and approved_snapshot_hash is not null and content_hash = approved_snapshot_hash
    )
  ),
  check (status not in ('approved', 'queued', 'sending', 'sent') or email_approved),
  check (status not in ('queued', 'sending', 'sent') or send_key is not null),
  check ((status = 'sent') = (sent_at is not null)),
  foreign key (workspace_id, lead_id)
    references public.leads (workspace_id, id) on delete restrict,
  foreign key (workspace_id, lead_id, contact_id)
    references public.lead_contacts (workspace_id, lead_id, id) on delete set null (contact_id),
  foreign key (workspace_id, email_approved_by)
    references public.workspace_members (workspace_id, user_id) on delete set null (email_approved_by)
);

create index email_queue_due_idx on public.email_drafts_and_queue (scheduled_for, id)
  where status = 'queued';
create index email_queue_contact_idx on public.email_drafts_and_queue (workspace_id, lead_id, contact_id)
  where contact_id is not null;
create index email_queue_approver_idx on public.email_drafts_and_queue (workspace_id, email_approved_by)
  where email_approved_by is not null;

create table public.email_replies (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  lead_id uuid not null,
  outreach_id uuid not null,
  classification text not null
    check (classification in ('Interested', 'Question', 'Not Interested', 'Unsubscribe', 'Out of Office', 'Bounce', 'Other')),
  body_excerpt text,
  assigned_to_member_id uuid,
  handled boolean not null default false,
  received_at timestamptz not null default now(),
  foreign key (workspace_id, lead_id, outreach_id)
    references public.email_drafts_and_queue (workspace_id, lead_id, id) on delete restrict,
  foreign key (workspace_id, assigned_to_member_id)
    references public.workspace_members (workspace_id, id) on delete set null (assigned_to_member_id)
);

create index email_replies_outreach_idx on public.email_replies (workspace_id, lead_id, outreach_id);
create index email_replies_assignee_idx on public.email_replies (workspace_id, assigned_to_member_id)
  where assigned_to_member_id is not null;

create table public.follow_up_tasks (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  lead_id uuid not null,
  title text not null check (btrim(title) <> ''),
  due_date date not null,
  assigned_to_member_id uuid,
  status text not null default 'open' check (status in ('open', 'completed', 'cancelled')),
  created_at timestamptz not null default now(),
  foreign key (workspace_id, lead_id)
    references public.leads (workspace_id, id) on delete restrict,
  foreign key (workspace_id, assigned_to_member_id)
    references public.workspace_members (workspace_id, id) on delete set null (assigned_to_member_id)
);

create index follow_up_tasks_lead_idx on public.follow_up_tasks (workspace_id, lead_id, due_date);
create index follow_up_tasks_assignee_idx on public.follow_up_tasks (workspace_id, assigned_to_member_id)
  where assigned_to_member_id is not null;

create table public.meetings (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  lead_id uuid not null,
  title text not null check (btrim(title) <> ''),
  scheduled_at timestamptz not null,
  timezone text not null check (btrim(timezone) <> ''),
  meeting_url text check (meeting_url ~* '^https?://[^[:space:]]+$'),
  assigned_to_member_id uuid,
  status text not null default 'scheduled' check (status in ('scheduled', 'completed', 'cancelled')),
  notes text,
  created_at timestamptz not null default now(),
  foreign key (workspace_id, lead_id)
    references public.leads (workspace_id, id) on delete restrict,
  foreign key (workspace_id, assigned_to_member_id)
    references public.workspace_members (workspace_id, id) on delete set null (assigned_to_member_id)
);

create index meetings_lead_idx on public.meetings (workspace_id, lead_id, scheduled_at);
create index meetings_assignee_idx on public.meetings (workspace_id, assigned_to_member_id)
  where assigned_to_member_id is not null;

create table public.deals (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  lead_id uuid not null,
  client_name text not null check (btrim(client_name) <> ''),
  project_title text not null check (btrim(project_title) <> ''),
  estimated_value numeric check (estimated_value between 0 and 9007199254740991),
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  proposal_status text not null default 'not_started'
    check (proposal_status in ('not_started', 'draft', 'sent', 'accepted', 'declined')),
  negotiation_status text not null default 'not_started'
    check (negotiation_status in ('not_started', 'in_progress', 'agreed', 'ended')),
  outcome text not null default 'open' check (outcome in ('open', 'won', 'lost')),
  collected_revenue numeric not null default 0 check (collected_revenue between 0 and 9007199254740991),
  delivery_expenses numeric not null default 0 check (delivery_expenses between 0 and 9007199254740991),
  created_at timestamptz not null default now(),
  foreign key (workspace_id, lead_id)
    references public.leads (workspace_id, id) on delete restrict
);

create index deals_lead_idx on public.deals (workspace_id, lead_id, created_at desc);

alter table public.suppression_entries enable row level security;
alter table public.email_drafts_and_queue enable row level security;
alter table public.email_replies enable row level security;
alter table public.follow_up_tasks enable row level security;
alter table public.meetings enable row level security;
alter table public.deals enable row level security;

revoke all on public.suppression_entries, public.email_drafts_and_queue, public.email_replies,
  public.follow_up_tasks, public.meetings, public.deals from public, anon, authenticated, service_role;

grant select on public.suppression_entries, public.email_drafts_and_queue, public.email_replies,
  public.follow_up_tasks, public.meetings, public.deals to authenticated;
grant insert (workspace_id, lead_id, title, due_date, assigned_to_member_id, status),
  update (title, due_date, assigned_to_member_id, status) on public.follow_up_tasks to authenticated;
grant insert (workspace_id, lead_id, title, scheduled_at, timezone, meeting_url, assigned_to_member_id, status, notes),
  update (title, scheduled_at, timezone, meeting_url, assigned_to_member_id, status, notes)
  on public.meetings to authenticated;
grant insert (
    workspace_id, lead_id, client_name, project_title, estimated_value, currency,
    proposal_status, negotiation_status, outcome, collected_revenue, delivery_expenses
  ),
  update (
    client_name, project_title, estimated_value, currency, proposal_status,
    negotiation_status, outcome, collected_revenue, delivery_expenses
  ) on public.deals to authenticated;

-- The trusted service manages suppression, approval, dispatch, and reply state.
grant select, insert, update on public.email_drafts_and_queue, public.email_replies to service_role;
grant select, insert, update, delete on public.suppression_entries, public.follow_up_tasks,
  public.meetings, public.deals to service_role;

create policy suppression_entries_read_members on public.suppression_entries
  for select to authenticated
  using (kodnexus_private.current_workspace_role(workspace_id) is not null);
create policy email_queue_read_members on public.email_drafts_and_queue
  for select to authenticated
  using (kodnexus_private.current_workspace_role(workspace_id) is not null);
create policy email_replies_read_members on public.email_replies
  for select to authenticated
  using (kodnexus_private.current_workspace_role(workspace_id) is not null);
create policy follow_up_tasks_read_members on public.follow_up_tasks
  for select to authenticated
  using (kodnexus_private.current_workspace_role(workspace_id) is not null);
create policy meetings_read_members on public.meetings
  for select to authenticated
  using (kodnexus_private.current_workspace_role(workspace_id) is not null);
create policy deals_read_members on public.deals
  for select to authenticated
  using (kodnexus_private.current_workspace_role(workspace_id) is not null);

create policy follow_up_tasks_manage_sales on public.follow_up_tasks
  for all to authenticated
  using (kodnexus_private.current_workspace_role(workspace_id) in ('Founder', 'Admin', 'Business Developer'))
  with check (kodnexus_private.current_workspace_role(workspace_id) in ('Founder', 'Admin', 'Business Developer'));
create policy meetings_manage_sales on public.meetings
  for all to authenticated
  using (kodnexus_private.current_workspace_role(workspace_id) in ('Founder', 'Admin', 'Business Developer'))
  with check (kodnexus_private.current_workspace_role(workspace_id) in ('Founder', 'Admin', 'Business Developer'));
create policy deals_manage_sales on public.deals
  for all to authenticated
  using (kodnexus_private.current_workspace_role(workspace_id) in ('Founder', 'Admin', 'Business Developer'))
  with check (kodnexus_private.current_workspace_role(workspace_id) in ('Founder', 'Admin', 'Business Developer'));

commit;
