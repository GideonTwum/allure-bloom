-- Customer name and phone for the authenticated booking user.
-- The row id is auth.uid(). A browser-supplied customer id is not accepted.
-- This does not grant studio access and does not replace Supabase Auth.
-- Do not apply 20261106110000_booking_foundation.sql.

create table public.customer_profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  full_name text not null,
  phone text not null,
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  updated_at timestamptz not null default pg_catalog.clock_timestamp(),
  constraint customer_profiles_name check (
    char_length(full_name) between 2 and 80
    and full_name !~ '[[:cntrl:]]'
    and full_name ~ '^[[:alpha:]][[:alpha:] .''-]*$'
    and char_length(regexp_replace(full_name, '[^[:alpha:]]', '', 'g')) >= 2
  ),
  constraint customer_profiles_phone_e164 check (phone ~ '^\+[1-9][0-9]{7,14}$')
);

comment on table public.customer_profiles is
  'Name and phone for a booking customer. The id is the Supabase Auth user. A profile does not make the user an owner, manager, or other staff member. Appointment rows keep only the customer id.';

comment on column public.customer_profiles.phone is
  'E.164 phone. A Ghana number entered with a leading 0 is stored as +233. Other countries stay in their international form.';

alter table public.customer_profiles enable row level security;

revoke all on table public.customer_profiles from public, anon, authenticated, service_role;

grant select on table public.customer_profiles to authenticated;

create policy customer_profiles_select_own
  on public.customer_profiles
  for select
  to authenticated
  using (id = (select auth.uid()));

create or replace function private.allow_profile_write()
returns void
language sql
volatile
security invoker
set search_path = pg_catalog
as $$
  select pg_catalog.set_config('allure.profile_write', 'authorized', true);
$$;

create or replace function private.protect_customer_profiles()
returns trigger
language plpgsql
security invoker
set search_path = pg_catalog
as $$
declare
  table_owner name;
begin
  select pg_catalog.pg_get_userbyid(relowner) into table_owner
  from pg_catalog.pg_class
  where oid = tg_relid;

  if table_owner is distinct from current_user
    or pg_catalog.current_setting('allure.profile_write', true) is distinct from 'authorized'
  then
    raise exception 'customer profiles cannot be changed directly';
  end if;

  if tg_op = 'UPDATE' and new.id is distinct from old.id then
    raise exception 'a customer profile cannot be reassigned';
  end if;

  if tg_op = 'UPDATE' then
    new.updated_at := pg_catalog.clock_timestamp();
  end if;
  return coalesce(new, old);
end;
$$;

create trigger protect_customer_profiles
  before insert or update or delete on public.customer_profiles
  for each row execute function private.protect_customer_profiles();

create or replace function private.normalize_customer_name(raw text)
returns text
language plpgsql
immutable
set search_path = pg_catalog
as $$
declare
  cleaned text;
begin
  if raw is null then
    return null;
  end if;
  cleaned := regexp_replace(btrim(raw), '[[:space:]]+', ' ', 'g');
  if char_length(cleaned) < 2
    or char_length(cleaned) > 80
    or cleaned ~ '[[:cntrl:]]'
    or cleaned !~ '^[[:alpha:]][[:alpha:] .''-]*$'
    or char_length(regexp_replace(cleaned, '[^[:alpha:]]', '', 'g')) < 2
  then
    return null;
  end if;
  return cleaned;
end;
$$;

create or replace function private.normalize_customer_phone(raw text)
returns text
language plpgsql
immutable
set search_path = pg_catalog
as $$
declare
  compact text;
begin
  if raw is null then
    return null;
  end if;
  compact := regexp_replace(raw, '[[:space:]().-]', '', 'g');
  if compact ~ '^00[1-9][0-9]{7,14}$' then
    compact := '+' || substring(compact from 3);
  elsif compact ~ '^0[0-9]{9}$' then
    compact := '+233' || substring(compact from 2);
  end if;
  if compact ~ '^\+[1-9][0-9]{7,14}$' then
    return compact;
  end if;
  return null;
end;
$$;

comment on function private.normalize_customer_phone(text) is
  'Stores E.164. A 10-digit Ghana number starting with 0 becomes +233. Numbers that already include a country code are kept. A number is not assumed to be Ghanaian.';

create or replace function private.require_customer_profile(actor uuid)
returns void
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $$
begin
  if actor is null or not exists (
    select 1
    from public.customer_profiles profile
    where profile.id = actor
  ) then
    raise exception 'add your name and phone before this visit can be confirmed';
  end if;
end;
$$;

create or replace function public.save_customer_profile(given_name text, given_phone text)
returns void
language plpgsql
volatile
security definer
set search_path = pg_catalog, public, private
as $$
declare
  actor uuid;
  cleaned_name text;
  cleaned_phone text;
begin
  actor := private.require_booking_customer();
  cleaned_name := private.normalize_customer_name(given_name);
  cleaned_phone := private.normalize_customer_phone(given_phone);
  if cleaned_name is null then
    raise exception 'enter your full name';
  end if;
  if cleaned_phone is null then
    raise exception 'enter a phone number';
  end if;

  perform private.allow_profile_write();
  insert into public.customer_profiles as profile (id, full_name, phone)
  values (actor, cleaned_name, cleaned_phone)
  on conflict (id) do update
  set full_name = excluded.full_name,
      phone = excluded.phone,
      updated_at = pg_catalog.clock_timestamp();
end;
$$;

comment on function public.save_customer_profile(text, text) is
  'Creates or updates the signed-in customer profile. The id is auth.uid(). Repeating the call updates the same row. No staff role is granted.';

create or replace function public.read_my_customer_profile()
returns table (
  full_name text,
  phone text
)
language plpgsql
stable
security definer
set search_path = pg_catalog, public, private
as $$
declare
  actor uuid;
begin
  actor := private.require_booking_customer();
  return query
  select profile.full_name, profile.phone
  from public.customer_profiles profile
  where profile.id = actor;
end;
$$;

comment on function public.read_my_customer_profile() is
  'Returns the signed-in customer name and phone. It does not accept a customer id and does not list other customers.';

create or replace function public.confirm_walk_in_booking(
  target_branch text,
  target_service text,
  requested_professional uuid,
  starts_at timestamptz,
  idempotency_key text
)
returns uuid
language plpgsql
volatile
security definer
set search_path = pg_catalog, public, private
as $$
declare
  actor uuid;
  submission_key text;
  existing public.booking_submission_keys%rowtype;
  created uuid;
  current_row public.appointments%rowtype;
  previous_state jsonb;
begin
  actor := private.require_booking_customer();
  submission_key := lower(btrim(coalesce(idempotency_key, '')));
  if submission_key !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    raise exception 'that booking submission is not valid';
  end if;
  if target_branch not in ('accra', 'kumasi') or starts_at is null then
    raise exception 'choose a studio before a treatment';
  end if;

  -- Same first locks as reservation, transfer activation, and scheduling.
  perform private.lock_professional_writes();

  select submission.* into existing
  from public.booking_submission_keys submission
  where submission.customer_id = actor
    and submission.idempotency_key = submission_key
  for update;

  if existing.appointment_id is not null then
    if existing.branch_id is distinct from target_branch
      or existing.service_id is distinct from target_service
      or existing.requested_professional is distinct from requested_professional
      or existing.starts_at is distinct from starts_at
    then
      raise exception 'that submission does not match the original request';
    end if;
    return existing.appointment_id;
  end if;

  -- Refuse before reserve_booking so a missing profile cannot leave a hold.
  perform private.require_customer_profile(actor);

  begin
    created := private.reserve_booking(
      actor, target_branch, target_service, requested_professional, starts_at,
      'walk-in', null, null, null, null
    );

    select appointment.* into current_row
    from public.appointments appointment
    where appointment.id = created
    for update;

    if current_row.customer_id is distinct from actor
      or current_row.visit_type is distinct from 'walk-in'
      or current_row.status is distinct from 'held'
    then
      raise exception 'that appointment cannot move to the requested status';
    end if;

    previous_state := private.booking_state(created);
    perform private.allow_booking_write();
    update public.appointment_occupancy
    set expires_at = null
    where appointment_id = created;
    update public.appointments
    set status = 'confirmed'
    where id = created;
    insert into public.booking_submission_keys (
      customer_id, idempotency_key, branch_id, service_id, requested_professional, starts_at, appointment_id
    ) values (
      actor, submission_key, target_branch, target_service, requested_professional, starts_at, created
    );
    perform private.record_booking_event(
      created, actor, 'walk_in_confirmed', previous_state, private.booking_state(created)
    );
    return created;
  exception
    when unique_violation then
      null;
  end;

  select submission.* into existing
  from public.booking_submission_keys submission
  where submission.customer_id = actor
    and submission.idempotency_key = submission_key;

  if existing.appointment_id is null
    or existing.branch_id is distinct from target_branch
    or existing.service_id is distinct from target_service
    or existing.requested_professional is distinct from requested_professional
    or existing.starts_at is distinct from starts_at
  then
    raise exception 'that booking submission is not valid';
  end if;
  return existing.appointment_id;
end;
$$;

comment on function public.confirm_walk_in_booking(text, text, uuid, timestamptz, text) is
  'Reserves a walk-in and confirms it before the transaction commits. The customer is the authenticated session and must already have a valid profile. A repeated key returns the same appointment. No payment gateway is called.';

drop function public.list_studio_appointments(text);

create function public.list_studio_appointments(target_branch text)
returns table (
  id uuid,
  customer_id uuid,
  visit_type text,
  professional_id uuid,
  status text,
  starts_at timestamptz,
  ends_at timestamptz,
  service_name text,
  customer_name text,
  customer_phone text
)
language plpgsql
stable
security definer
set search_path = pg_catalog, public, private
as $$
begin
  perform private.require_studio_staff(target_branch);
  return query
  select
    appointment.id,
    appointment.customer_id,
    appointment.visit_type,
    appointment.professional_id,
    appointment.status,
    appointment.starts_at,
    appointment.ends_at,
    snapshot.service_name,
    profile.full_name,
    profile.phone
  from public.appointments appointment
  left join public.appointment_services snapshot on snapshot.appointment_id = appointment.id
  left join public.customer_profiles profile on profile.id = appointment.customer_id
  where appointment.branch_id = target_branch
  order by appointment.starts_at;
end;
$$;

comment on function public.list_studio_appointments(text) is
  'Appointments for one studio the caller may manage. Customer name and phone come from that studio''s rows only. Customer email is not returned. Public catalogue and slot functions are unchanged.';

comment on function public.create_walk_in_hold(text, text, uuid, timestamptz) is
  'Older two-step hold. The booking page uses confirm_walk_in_booking. This function stays granted to authenticated because the booking, race, and home regression suites still call it, and confirm_walk_in still confirms the hold. It does not check a customer profile. Do not revoke it until those callers are moved.';

-- A bookable price is a whole number of cedis from 1 to 100000.
-- Null remains allowed on an offering that is not bookable.
alter table public.branch_services drop constraint branch_services_price_nonnegative;
alter table public.branch_services
  add constraint branch_services_price_cedis
  check (price_ghs is null or (price_ghs >= 1 and price_ghs <= 100000));

alter table public.branch_services drop constraint branch_services_bookable_requires_configuration;
alter table public.branch_services
  add constraint branch_services_bookable_requires_configuration
  check (
    not is_bookable
    or (
      is_active
      and price_ghs between 1 and 100000
      and duration_minutes is not null
    )
  );

alter table public.appointment_services drop constraint appointment_services_price_ghs_check;
alter table public.appointment_services
  add constraint appointment_services_price_cedis
  check (price_ghs between 1 and 100000);

create or replace function private.reject_snapshot_price()
returns trigger
language plpgsql
security invoker
set search_path = pg_catalog
as $$
begin
  if new.price_ghs < 1 or new.price_ghs > 100000 then
    raise exception 'that treatment is not bookable at this studio';
  end if;
  return new;
end;
$$;

create trigger appointment_services_price_range
  before insert on public.appointment_services
  for each row execute function private.reject_snapshot_price();

comment on column public.branch_services.price_ghs is
  'Whole cedis from 1 to 100000 when set. The same bounds apply to a bookable offering and to the appointment snapshot.';

revoke all on function
  private.allow_profile_write(),
  private.protect_customer_profiles(),
  private.normalize_customer_name(text),
  private.normalize_customer_phone(text),
  private.require_customer_profile(uuid),
  private.reject_snapshot_price()
from public, anon, authenticated, service_role;

revoke all on function
  public.save_customer_profile(text, text),
  public.read_my_customer_profile(),
  public.list_studio_appointments(text)
from public, anon, authenticated, service_role;

grant execute on function public.save_customer_profile(text, text) to authenticated;
grant execute on function public.read_my_customer_profile() to authenticated;
grant execute on function public.list_studio_appointments(text) to authenticated;
