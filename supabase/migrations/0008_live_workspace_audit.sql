begin;

-- Keep approval metadata server-owned and invalidate it whenever the reviewed fields change.
create function kodnexus_private.invalidate_company_profile_approval() returns trigger
language plpgsql set search_path = '' as $$
begin
  if (old.website_url, old.summary, old.target_markets, old.capabilities, old.opportunities)
     is distinct from (new.website_url, new.summary, new.target_markets, new.capabilities, new.opportunities) then
    new.approved_by := null;
    new.approved_at := null;
  end if;
  return new;
end;
$$;
revoke all on function kodnexus_private.invalidate_company_profile_approval() from public;
create trigger company_profiles_invalidate_approval before update on public.company_profiles
for each row execute function kodnexus_private.invalidate_company_profile_approval();

create function public.approve_company_profile(target_workspace_id uuid, expected_updated_at timestamptz) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  actor_id uuid := auth.uid();
begin
  if actor_id is null or coalesce(kodnexus_private.current_workspace_role(target_workspace_id), '') not in ('Founder', 'Admin') then
    raise exception 'Company profile approval requires workspace manager access' using errcode = '42501';
  end if;
  update public.company_profiles
    set approved_by = actor_id, approved_at = now()
    where workspace_id = target_workspace_id and updated_at = expected_updated_at and approved_at is null;
  return found;
end;
$$;
revoke all on function public.approve_company_profile(uuid, timestamptz) from public, anon, authenticated, service_role;
grant execute on function public.approve_company_profile(uuid, timestamptz) to authenticated;

-- Audit the committed row change in the same transaction. The caller cannot insert audit rows directly.
create function kodnexus_private.record_live_workspace_change() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  actor_id uuid := auth.uid();
  row_data jsonb;
  scope_id uuid;
  actor_role text;
  action_name text;
begin
  if actor_id is null then return null; end if;
  row_data := case when tg_op = 'DELETE' then to_jsonb(old) else to_jsonb(new) end;
  scope_id := (case when tg_table_name = 'workspaces' then row_data->>'id' else row_data->>'workspace_id' end)::uuid;
  actor_role := kodnexus_private.current_workspace_role(scope_id);
  action_name := tg_table_name || '.' || lower(tg_op);
  if tg_table_name = 'workspace_members' then
    if tg_op = 'INSERT' and row_data->>'status' = 'invited' then action_name := 'workspace.member_invited'; end if;
    if tg_op <> 'INSERT' and old.user_id = actor_id then actor_role := old.role; end if;
  elsif tg_table_name = 'company_profiles' and tg_op = 'UPDATE' then
    if old.approved_at is null and new.approved_at is not null then action_name := 'company_profile.approved'; end if;
  end if;
  insert into public.audit_logs (workspace_id, actor_user_id, actor_role, action, entity_type, entity_id)
  values (scope_id, actor_id, actor_role, action_name, tg_table_name, (row_data->>'id')::uuid);
  return null;
end;
$$;
revoke all on function kodnexus_private.record_live_workspace_change() from public;

create trigger audit_workspace_settings after update on public.workspaces for each row
when ((old.name, old.slug, old.exclude_india_default, old.daily_send_cap, old.emergency_kill_switch)
  is distinct from (new.name, new.slug, new.exclude_india_default, new.daily_send_cap, new.emergency_kill_switch))
execute function kodnexus_private.record_live_workspace_change();
create trigger audit_workspace_members after insert or update or delete on public.workspace_members
for each row execute function kodnexus_private.record_live_workspace_change();
create trigger audit_company_profiles after insert or update or delete on public.company_profiles
for each row execute function kodnexus_private.record_live_workspace_change();
create trigger audit_company_offerings after insert or update or delete on public.company_offerings
for each row execute function kodnexus_private.record_live_workspace_change();
create trigger audit_icp_profiles after insert or update or delete on public.icp_profiles
for each row execute function kodnexus_private.record_live_workspace_change();
create trigger audit_campaigns after insert or update or delete on public.campaigns
for each row execute function kodnexus_private.record_live_workspace_change();

commit;
