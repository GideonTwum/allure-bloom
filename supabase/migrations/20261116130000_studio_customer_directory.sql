-- Studio customer directory.
-- Depends on 20261116120000_walk_in_completion_guard.sql.
-- A customer appears only when that customer has an appointment at the studio.
-- The caller must already be owner or manager of that studio.
-- Auth users, email, passwords, and tokens are not read.

create or replace function public.list_studio_customers(
  target_branch text,
  search_text text,
  page_size integer,
  page_offset integer
)
returns table (
  customer_id uuid,
  full_name text,
  phone text,
  appointment_count integer,
  latest_starts_at timestamptz,
  total_count bigint
)
language plpgsql
stable
security definer
set search_path = pg_catalog, public, private
as $$
declare
  needle text;
  name_pattern text;
  phone_digits text;
  phone_query text;
  limited integer;
  skipped integer;
begin
  perform private.require_studio_staff(target_branch);
  needle := btrim(coalesce(search_text, ''));
  if char_length(needle) > 80 or needle ~ '[[:cntrl:]]' then
    raise exception 'that customer search is not valid';
  end if;
  if page_size is null or page_size < 1 or page_size > 50
    or page_offset is null or page_offset < 0 or page_offset > 10000
  then
    raise exception 'that customer page is not valid';
  end if;
  limited := page_size;
  skipped := page_offset;
  needle := replace(replace(replace(needle, '\', '\\'), '%', '\%'), '_', '\_');
  name_pattern := case when needle = '' then null else '%' || needle || '%' end;
  phone_digits := regexp_replace(coalesce(search_text, ''), '[^0-9]', '', 'g');
  if phone_digits ~ '^0[0-9]{2,14}$' then
    phone_query := '233' || substring(phone_digits from 2);
  elsif phone_digits ~ '^[0-9]{3,15}$' then
    phone_query := phone_digits;
  else
    phone_query := null;
  end if;

  return query
  with studio_customers as (
    select
      profile.id as customer_id,
      profile.full_name,
      profile.phone,
      count(appointment.id)::integer as appointment_count,
      max(appointment.starts_at) as latest_starts_at
    from public.appointments appointment
    join public.customer_profiles profile on profile.id = appointment.customer_id
    where appointment.branch_id = list_studio_customers.target_branch
      and (
        name_pattern is null
        or profile.full_name ilike name_pattern escape '\'
        or (phone_query is not null and profile.phone like '%' || phone_query || '%')
      )
    group by profile.id, profile.full_name, profile.phone
  ),
  paged as (
    select
      studio_customer.customer_id,
      studio_customer.full_name,
      studio_customer.phone,
      studio_customer.appointment_count,
      studio_customer.latest_starts_at,
      count(*) over () as total_count
    from studio_customers studio_customer
    order by studio_customer.latest_starts_at desc, studio_customer.full_name, studio_customer.customer_id
    limit limited
    offset skipped
  )
  select paged.customer_id, paged.full_name, paged.phone, paged.appointment_count, paged.latest_starts_at, paged.total_count
  from paged
  union all
  select null::uuid, null::text, null::text, null::integer, null::timestamptz, count(*)::bigint
  from studio_customers
  where not exists (select 1 from paged);
end;
$$;

create or replace function public.read_studio_customer(
  target_branch text,
  target_customer uuid
)
returns table (
  customer_id uuid,
  full_name text,
  phone text
)
language plpgsql
stable
security definer
set search_path = pg_catalog, public, private
as $$
begin
  perform private.require_studio_staff(target_branch);
  if target_customer is null then
    raise exception 'not authorized';
  end if;
  return query
  select profile.id, profile.full_name, profile.phone
  from public.customer_profiles profile
  where profile.id = read_studio_customer.target_customer
    and exists (
      select 1
      from public.appointments appointment
      where appointment.customer_id = profile.id
        and appointment.branch_id = read_studio_customer.target_branch
    );
end;
$$;

create or replace function public.list_studio_customer_appointments(
  target_branch text,
  target_customer uuid,
  page_size integer,
  page_offset integer
)
returns table (
  id uuid,
  visit_type text,
  status text,
  starts_at timestamptz,
  service_name text,
  professional_name text,
  total_count bigint
)
language plpgsql
stable
security definer
set search_path = pg_catalog, public, private
as $$
declare
  limited integer;
  skipped integer;
begin
  perform private.require_studio_staff(target_branch);
  if target_customer is null then
    raise exception 'not authorized';
  end if;
  if page_size is null or page_size < 1 or page_size > 50
    or page_offset is null or page_offset < 0 or page_offset > 10000
  then
    raise exception 'that customer page is not valid';
  end if;
  limited := page_size;
  skipped := page_offset;

  return query
  with studio_visits as (
    select
      appointment.id,
      appointment.visit_type,
      appointment.status,
      appointment.starts_at,
      snapshot.service_name,
      coalesce(nullif(btrim(person.display_name), ''), person.full_name) as professional_name
    from public.appointments appointment
    left join public.appointment_services snapshot on snapshot.appointment_id = appointment.id
    left join public.professionals person on person.id = appointment.professional_id
    where appointment.branch_id = list_studio_customer_appointments.target_branch
      and appointment.customer_id = list_studio_customer_appointments.target_customer
  ),
  paged as (
    select
      studio_visit.id,
      studio_visit.visit_type,
      studio_visit.status,
      studio_visit.starts_at,
      studio_visit.service_name,
      studio_visit.professional_name,
      count(*) over () as total_count
    from studio_visits studio_visit
    order by studio_visit.starts_at desc, studio_visit.id
    limit limited
    offset skipped
  )
  select paged.id, paged.visit_type, paged.status, paged.starts_at, paged.service_name, paged.professional_name, paged.total_count
  from paged
  union all
  select null::uuid, null::text, null::text, null::timestamptz, null::text, null::text, count(*)::bigint
  from studio_visits
  where not exists (select 1 from paged);
end;
$$;

revoke all on function
  public.list_studio_customers(text, text, integer, integer),
  public.read_studio_customer(text, uuid),
  public.list_studio_customer_appointments(text, uuid, integer, integer)
from public, anon, authenticated, service_role;

grant execute on function public.list_studio_customers(text, text, integer, integer) to authenticated;
grant execute on function public.read_studio_customer(text, uuid) to authenticated;
grant execute on function public.list_studio_customer_appointments(text, uuid, integer, integer) to authenticated;

comment on function public.list_studio_customers(text, text, integer, integer) is
  'One page of customers who have an appointment at the caller''s studio. Name and phone come from that studio''s appointments. Another studio is not returned.';

comment on function public.read_studio_customer(text, uuid) is
  'Name and phone when the customer has an appointment at this studio. A customer known only at another studio returns no row.';

comment on function public.list_studio_customer_appointments(text, uuid, integer, integer) is
  'Appointment history for one customer at one studio. Service and professional come from that studio''s rows.';
