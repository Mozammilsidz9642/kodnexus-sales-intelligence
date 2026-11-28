begin;

create function public.create_workspace_with_founder(
  workspace_name text, workspace_slug text, founder_user_id uuid, founder_email text
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  workspace public.workspaces%rowtype;
  membership public.workspace_members%rowtype;
begin
  insert into public.workspaces (name, slug) values (workspace_name, workspace_slug)
  returning * into workspace;

  insert into public.workspace_members (workspace_id, user_id, email, role, status)
  values (workspace.id, founder_user_id, founder_email, 'Founder', 'active')
  returning * into membership;

  insert into public.audit_logs (workspace_id, actor_user_id, actor_role, action, entity_type, entity_id)
  values (workspace.id, founder_user_id, 'Founder', 'workspace.created', 'workspace', workspace.id);

  return jsonb_build_object(
    'workspace', jsonb_build_object('id', workspace.id, 'name', workspace.name, 'slug', workspace.slug),
    'membership', jsonb_build_object('id', membership.id, 'workspaceId', workspace.id,
      'userId', founder_user_id, 'role', membership.role, 'status', membership.status)
  );
end;
$$;

revoke all on function public.create_workspace_with_founder(text, text, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.create_workspace_with_founder(text, text, uuid, text) to service_role;

commit;
