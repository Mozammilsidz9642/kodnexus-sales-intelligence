begin;

create index workspace_members_pending_invitation_email_idx
  on public.workspace_members (lower(email)) where status = 'invited' and user_id is null;

-- Only the API can call this after exchanging the email OTP with Supabase Auth.
-- Bind invitations to the current verified Auth email, never to client metadata.
create function public.accept_workspace_invitations(verified_user_id uuid)
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  verified_email text;
  invitation record;
begin
  select lower(btrim(email)) into verified_email
    from auth.users
    where id = verified_user_id and email_confirmed_at is not null;
  if coalesce(verified_email, '') = '' then return false; end if;

  for invitation in
    update public.workspace_members as member
    set user_id = verified_user_id, status = 'active'
    where lower(member.email) = verified_email and member.status = 'invited' and member.user_id is null
      and not exists (
        select 1 from public.workspace_members as existing
        where existing.workspace_id = member.workspace_id and existing.user_id = verified_user_id
      )
    returning member.id, member.workspace_id, member.role
  loop
    insert into public.audit_logs (workspace_id, actor_user_id, actor_role, action, entity_type, entity_id)
    values (invitation.workspace_id, verified_user_id, invitation.role,
      'workspace.invitation_accepted', 'workspace_members', invitation.id);
  end loop;

  return exists (select 1 from public.workspace_members
    where user_id = verified_user_id and status = 'active');
end;
$$;

revoke all on function public.accept_workspace_invitations(uuid) from public, anon, authenticated, service_role;
grant execute on function public.accept_workspace_invitations(uuid) to service_role;

create function kodnexus_private.audit_workspace_membership() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  actor_id uuid := auth.uid();
  actor_role text;
  member public.workspace_members%rowtype;
  action_name text;
begin
  if actor_id is null then return null; end if;
  member := case when tg_op = 'DELETE' then old else new end;
  actor_role := case when tg_op <> 'INSERT' and actor_id = old.user_id then old.role
    else kodnexus_private.current_workspace_role(member.workspace_id) end;
  action_name := case
    when tg_op = 'DELETE' then 'workspace.member_removed'
    when tg_op = 'INSERT' and member.status = 'invited' then 'workspace.member_invited'
    when tg_op = 'UPDATE' and old.status <> 'inactive' and member.status = 'inactive' then 'workspace.member_deactivated'
    else 'workspace_members.' || lower(tg_op)
  end;
  insert into public.audit_logs (workspace_id, actor_user_id, actor_role, action, entity_type, entity_id)
  values (member.workspace_id, actor_id, actor_role, action_name, 'workspace_members', member.id);
  return null;
end;
$$;
revoke all on function kodnexus_private.audit_workspace_membership() from public;
drop trigger audit_workspace_members on public.workspace_members;
create trigger audit_workspace_members after insert or update or delete on public.workspace_members
for each row execute function kodnexus_private.audit_workspace_membership();

commit;
