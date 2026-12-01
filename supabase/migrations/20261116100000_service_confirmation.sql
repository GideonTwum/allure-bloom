-- Owner confirmation of one treatment.
-- Depends on 20261106104500_service_management.sql.
-- Forward-only. Earlier migrations are unchanged.
-- No new table, role, or offering is created.
-- Confirmation sets verification_status and last_verified_at.
-- It does not write public.branch_services, so an offering does not become bookable.

create or replace function public.admin_confirm_service(target_service text)
returns text
language plpgsql
volatile
security definer
set search_path = pg_catalog, public, private
as $$
declare
  clean_name text;
  clean_description text;
  clean_category text;
  clean_kind text;
begin
  perform private.require_active_owner();
  perform private.lock_service_row(target_service);

  select btrim(service.name), btrim(service.description), service.category, service.service_type
    into clean_name, clean_description, clean_category, clean_kind
  from public.services service
  where service.id = target_service;

  if clean_name is null then
    raise exception 'service does not exist';
  end if;
  if char_length(clean_name) < 2 or char_length(clean_name) > 80 then
    raise exception 'enter a service name';
  end if;
  if char_length(clean_description) < 1 or char_length(clean_description) > 600 then
    raise exception 'enter a service description';
  end if;
  if clean_category not in ('lashes', 'nails', 'brows', 'spa', 'salon', 'makeup') then
    raise exception 'choose a service category';
  end if;
  if clean_kind not in ('treatment', 'addon') then
    raise exception 'choose a service type';
  end if;

  update public.services service
  set
    verification_status = 'studio_confirmed',
    last_verified_at = (clock_timestamp() at time zone 'Africa/Accra')::date
  where service.id = target_service;

  return target_service;
end;
$$;

revoke all on function public.admin_confirm_service(text)
  from public, anon, authenticated, service_role;

grant execute on function public.admin_confirm_service(text) to authenticated;

comment on function public.admin_confirm_service(text) is
  'Active owner confirms the saved treatment. The caller role and studio are not arguments. Offerings are not updated, so confirmation does not make a studio bookable.';
