-- Cast manager listing emails to the declared text type.
-- Depends on 20261116140000_close_home_request_api.sql.
-- Hosted auth.users.email is character varying(255). RETURN QUERY does not
-- coerce that value into the text column of admin_list_managers().
-- The signature, owner check, security definer, search path, and privileges stay.
-- Auth tables are left unchanged.

do $$
begin
  if to_regprocedure('public.admin_list_managers()') is null then
    raise exception 'admin_list_managers must exist before its email cast';
  end if;
end $$;

create or replace function public.admin_list_managers()
returns table (
  user_id uuid,
  email text,
  is_active boolean,
  branch_id text,
  branch_name text
)
language plpgsql
volatile
security definer
set search_path = pg_catalog, public, private
as $$
#variable_conflict use_column
begin
  perform private.require_active_owner();

  return query
  select
    assignment.user_id,
    account.email::text,
    assignment.is_active,
    membership.branch_id,
    studio.name
  from public.admin_assignments assignment
  join auth.users account on account.id = assignment.user_id
  left join public.manager_branches membership
    on membership.user_id = assignment.user_id
   and membership.is_active
  left join public.branches studio on studio.id = membership.branch_id
  where assignment.role = 'manager'
  order by account.email, assignment.user_id;
end;
$$;
