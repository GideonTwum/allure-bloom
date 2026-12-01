-- Walk-in confirmation reserves and confirms in one transaction.
-- A repeated submission key returns the original appointment.
-- No payment is collected and no message is sent.

create table public.booking_submission_keys (
  customer_id uuid not null,
  idempotency_key text not null,
  branch_id text not null,
  service_id text not null,
  requested_professional uuid,
  starts_at timestamptz not null,
  appointment_id uuid not null references public.appointments (id),
  primary key (customer_id, idempotency_key)
);

comment on table public.booking_submission_keys is
  'One confirmed walk-in per customer submission key. The customer id comes from the session. A retry returns the original appointment instead of reserving a second time.';

alter table public.booking_submission_keys enable row level security;

revoke all on table public.booking_submission_keys
from public, anon, authenticated, service_role;

create trigger protect_booking_submission_keys
  before insert or update or delete on public.booking_submission_keys
  for each row execute function private.protect_booking_tables();

create or replace function private.assert_booking_shape()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  current public.appointments%rowtype;
  expected tstzrange;
  payment_state text;
  payment_approved timestamptz;
  payment_provider text;
begin
  -- Deferred checks run once per statement. A hold that is confirmed in the
  -- same transaction must be judged by the row that will commit.
  select appointment.* into current
  from public.appointments appointment
  where appointment.id = new.id;
  if current.id is null then
    return null;
  end if;

  expected := tstzrange(current.starts_at, current.ends_at, '[)');

  if current.visit_type = 'home' then
    if not exists (
      select 1 from public.appointment_home_visits visit where visit.appointment_id = current.id
    ) then
      raise exception 'a home visit needs an address and a landmark';
    end if;
  elsif exists (
    select 1 from public.appointment_home_visits visit where visit.appointment_id = current.id
  ) then
    raise exception 'a walk-in does not store a home address';
  end if;

  select payment.state, payment.approved_at, payment.provider
  into payment_state, payment_approved, payment_provider
  from public.appointment_payments payment
  where payment.appointment_id = current.id;
  if payment_state is null then
    raise exception 'a booking needs a payment record';
  end if;

  if current.status <> 'draft' and not exists (
    select 1 from public.appointment_services snapshot where snapshot.appointment_id = current.id
  ) then
    raise exception 'a booking needs a service snapshot';
  end if;

  if current.status = 'pending_approval' then
    if current.visit_type is distinct from 'home' then
      raise exception 'only a home request can wait for approval';
    end if;
    if exists (
      select 1 from public.appointment_occupancy occupancy where occupancy.appointment_id = current.id
    ) then
      raise exception 'a pending home request does not reserve professional time';
    end if;
    if payment_state is distinct from 'not_required' or payment_approved is not null then
      raise exception 'a pending home request has no payment deadline';
    end if;
  elsif current.status = 'awaiting_payment' then
    if not exists (
      select 1
      from public.appointment_occupancy occupancy
      where occupancy.appointment_id = current.id
        and occupancy.professional_id = current.professional_id
        and occupancy.occupied = expected
        and occupancy.expires_at is not null
        and occupancy.expires_at > payment_approved
    ) or payment_state is distinct from 'awaiting' then
      raise exception 'an approved home request must reserve time until the payment deadline';
    end if;
  elsif current.status = 'held' then
    if not exists (
      select 1 from public.appointment_occupancy occupancy
      where occupancy.appointment_id = current.id
        and occupancy.professional_id = current.professional_id
        and occupancy.occupied = expected
        and occupancy.expires_at is not null
    ) then
      raise exception 'an open request must reserve professional time';
    end if;
  elsif current.status in ('confirmed', 'completed') then
    if not exists (
      select 1 from public.appointment_occupancy occupancy
      where occupancy.appointment_id = current.id
        and occupancy.professional_id = current.professional_id
        and occupancy.occupied = expected
        and occupancy.expires_at is null
    ) then
      raise exception 'a confirmed appointment must reserve professional time';
    end if;
  elsif exists (
    select 1 from public.appointment_occupancy occupancy where occupancy.appointment_id = current.id
  ) then
    raise exception 'that appointment no longer reserves professional time';
  end if;

  if current.visit_type = 'walk-in' and payment_state is distinct from 'not_required' then
    raise exception 'walk-in payment is taken at the studio';
  end if;

  if current.visit_type = 'home' and current.status = 'confirmed' and (
    payment_state is distinct from 'verified' or payment_provider is null
  ) then
    raise exception 'a home visit is not confirmed until payment is verified';
  end if;

  return null;
end;
$$;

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
  'Reserves a walk-in and confirms it before the transaction commits. The customer is the authenticated session. A repeated key returns the same appointment. No payment gateway is called.';

create or replace function public.read_customer_appointment(target_appointment uuid)
returns table (
  id uuid,
  visit_type text,
  branch_id text,
  branch_name text,
  status text,
  starts_at timestamptz,
  ends_at timestamptz,
  duration_minutes integer,
  service_name text,
  price_ghs integer,
  currency text,
  professional_id uuid,
  professional_name text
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
  select
    appointment.id,
    appointment.visit_type,
    appointment.branch_id,
    studio.name,
    appointment.status,
    appointment.starts_at,
    appointment.ends_at,
    snapshot.duration_minutes,
    snapshot.service_name,
    snapshot.price_ghs,
    snapshot.currency,
    appointment.professional_id,
    coalesce(nullif(btrim(person.display_name), ''), person.full_name)
  from public.appointments appointment
  join public.branches studio on studio.id = appointment.branch_id
  left join public.appointment_services snapshot on snapshot.appointment_id = appointment.id
  left join public.professionals person on person.id = appointment.professional_id
  where appointment.id = target_appointment
    and appointment.customer_id = actor;
end;
$$;

comment on function public.read_customer_appointment(uuid) is
  'One appointment for the signed-in customer. Another customer receives no row.';

create or replace function public.list_customer_appointments()
returns table (
  id uuid,
  visit_type text,
  branch_id text,
  branch_name text,
  status text,
  starts_at timestamptz,
  ends_at timestamptz,
  duration_minutes integer,
  service_name text,
  price_ghs integer,
  currency text,
  professional_id uuid,
  professional_name text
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
  select
    appointment.id,
    appointment.visit_type,
    appointment.branch_id,
    studio.name,
    appointment.status,
    appointment.starts_at,
    appointment.ends_at,
    snapshot.duration_minutes,
    snapshot.service_name,
    snapshot.price_ghs,
    snapshot.currency,
    appointment.professional_id,
    coalesce(nullif(btrim(person.display_name), ''), person.full_name)
  from public.appointments appointment
  join public.branches studio on studio.id = appointment.branch_id
  left join public.appointment_services snapshot on snapshot.appointment_id = appointment.id
  left join public.professionals person on person.id = appointment.professional_id
  where appointment.customer_id = actor
  order by appointment.starts_at, appointment.id;
end;
$$;

comment on function public.list_customer_appointments() is
  'Appointments for the signed-in customer. No other customer is included.';

revoke all on function
  public.confirm_walk_in_booking(text, text, uuid, timestamptz, text),
  public.read_customer_appointment(uuid),
  public.list_customer_appointments()
from public, anon, authenticated, service_role;

grant execute on function public.confirm_walk_in_booking(text, text, uuid, timestamptz, text) to authenticated;
grant execute on function public.read_customer_appointment(uuid) to authenticated;
grant execute on function public.list_customer_appointments() to authenticated;
