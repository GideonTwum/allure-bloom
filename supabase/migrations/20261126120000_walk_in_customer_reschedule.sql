-- Atomic customer walk-in reschedule.
-- Preserves appointment identity. Schedule fields may move only while a
-- transaction-local appointment-bound authorization is set by the RPC.
-- Custom GUC values alone are not authorization: protect still requires the
-- table owner (security definer path) plus the matching appointment id.

create table public.walk_in_reschedule_keys (
  customer_id uuid not null,
  idempotency_key text not null,
  appointment_id uuid not null references public.appointments (id),
  requested_professional uuid not null,
  starts_at timestamptz not null,
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  primary key (customer_id, idempotency_key)
);

comment on table public.walk_in_reschedule_keys is
  'One customer reschedule submission key. A matching retry returns the same appointment without applying a second move. Keys are scoped to the authenticated customer.';

alter table public.walk_in_reschedule_keys enable row level security;

revoke all on table public.walk_in_reschedule_keys
from public, anon, authenticated, service_role;

create trigger protect_walk_in_reschedule_keys
  before insert or update or delete on public.walk_in_reschedule_keys
  for each row execute function private.protect_booking_tables();

create or replace function private.allow_schedule_move(target_appointment uuid)
returns void
language plpgsql
volatile
security invoker
set search_path = pg_catalog
as $$
begin
  if target_appointment is null then
    raise exception 'appointment records cannot be changed directly';
  end if;
  perform pg_catalog.set_config('allure.booking_write', 'authorized', true);
  perform pg_catalog.set_config(
    'allure.schedule_move_appointment',
    target_appointment::text,
    true
  );
end;
$$;

comment on function private.allow_schedule_move(uuid) is
  'Transaction-local booking write plus an appointment-bound schedule-move token. Only meaningful inside table-owner security definer code; untrusted sessions cannot update appointments even if they set GUCs.';

revoke all on function private.allow_schedule_move(uuid)
from public, anon, authenticated, service_role;

create or replace function private.protect_booking_tables()
returns trigger
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
declare
  table_owner name;
  schedule_target text;
  schedule_move boolean := false;
begin
  if tg_table_name = 'appointment_events' and tg_op <> 'INSERT' then
    raise exception 'audit events are append-only';
  end if;
  if tg_table_name = 'appointments' and tg_op = 'DELETE' then
    raise exception 'an appointment cannot be deleted';
  end if;
  if tg_table_name in ('appointment_services', 'appointment_home_visits') and tg_op <> 'INSERT' then
    raise exception 'a booking snapshot cannot be changed';
  end if;
  if tg_table_name = 'appointment_payments' and tg_op = 'DELETE' then
    raise exception 'a payment record cannot be deleted';
  end if;

  select pg_catalog.pg_get_userbyid(relowner) into table_owner
  from pg_catalog.pg_class
  where oid = tg_relid;

  if table_owner is distinct from current_user
    or pg_catalog.current_setting('allure.booking_write', true) is distinct from 'authorized'
  then
    raise exception 'appointment records cannot be changed directly';
  end if;

  if tg_table_name = 'appointments' and tg_op = 'UPDATE' then
    schedule_target := pg_catalog.current_setting('allure.schedule_move_appointment', true);
    schedule_move :=
      schedule_target is not null
      and schedule_target = old.id::text
      and old.visit_type = 'walk-in'
      and old.status = 'confirmed'
      and new.status = 'confirmed'
      and new.id is not distinct from old.id
      and new.customer_id is not distinct from old.customer_id
      and new.visit_type is not distinct from old.visit_type
      and new.branch_id is not distinct from old.branch_id
      and new.allocation is not distinct from old.allocation
      and new.created_at is not distinct from old.created_at
      and new.professional_id is not null;

    if new.id is distinct from old.id
      or new.customer_id is distinct from old.customer_id
      or new.visit_type is distinct from old.visit_type
      or new.branch_id is distinct from old.branch_id
      or new.allocation is distinct from old.allocation
      or new.created_at is distinct from old.created_at
    then
      raise exception 'a booked appointment identity cannot be changed';
    end if;

    if (
      new.starts_at is distinct from old.starts_at
      or new.ends_at is distinct from old.ends_at
      or new.professional_id is distinct from old.professional_id
    ) and not schedule_move
      and not (
        new.professional_id is distinct from old.professional_id
        and old.visit_type = 'home'
        and old.status = 'pending_approval'
        and new.status = 'awaiting_payment'
        and old.allocation = 'anyone'
        and old.professional_id is null
        and new.professional_id is not null
        and new.starts_at is not distinct from old.starts_at
        and new.ends_at is not distinct from old.ends_at
      )
    then
      raise exception 'a booked appointment identity cannot be changed';
    end if;

    if new.status is distinct from old.status and not (
      (old.visit_type = 'walk-in' and (
        (old.status = 'draft' and new.status in ('held', 'cancelled'))
        or (old.status = 'held' and new.status in ('confirmed', 'expired', 'cancelled'))
        or (old.status = 'confirmed' and new.status in ('completed', 'cancelled', 'no_show'))
      ))
      or (old.visit_type = 'home' and (
        (old.status = 'draft' and new.status in ('pending_approval', 'cancelled'))
        or (old.status = 'pending_approval' and new.status in ('awaiting_payment', 'rejected', 'expired', 'cancelled'))
        or (old.status = 'awaiting_payment' and new.status in ('confirmed', 'expired', 'cancelled'))
        or (old.status = 'confirmed' and new.status in ('completed', 'cancelled'))
      ))
    ) then
      raise exception 'that appointment cannot move to the requested status';
    end if;
    new.updated_at := pg_catalog.clock_timestamp();
  end if;

  if tg_table_name = 'appointment_occupancy' and tg_op = 'UPDATE' then
    if new.appointment_id is distinct from old.appointment_id
      or new.professional_id is distinct from old.professional_id
      or new.occupied is distinct from old.occupied
    then
      raise exception 'booked time cannot be moved';
    end if;
  end if;

  return coalesce(new, old);
end;
$$;

create or replace function public.reschedule_my_walk_in_appointment(
  target_appointment uuid,
  requested_professional uuid,
  new_starts_at timestamptz,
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
  existing public.walk_in_reschedule_keys%rowtype;
  current_row public.appointments%rowtype;
  snapshot public.appointment_services%rowtype;
  policy public.booking_policies%rowtype;
  cutoff integer;
  new_ends_at timestamptz;
  chosen uuid;
  candidate record;
  previous_state jsonb;
begin
  actor := private.require_booking_customer();
  submission_key := lower(btrim(coalesce(idempotency_key, '')));
  if submission_key !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    raise exception 'that booking submission is not valid';
  end if;
  if target_appointment is null or requested_professional is null or new_starts_at is null then
    raise exception 'that booking submission is not valid';
  end if;

  -- Same advisory order as confirm_walk_in_booking and cancel_my_appointment.
  perform private.lock_professional_writes();

  select submission.* into existing
  from public.walk_in_reschedule_keys submission
  where submission.customer_id = actor
    and submission.idempotency_key = submission_key
  for update;

  if existing.appointment_id is not null then
    if existing.appointment_id is distinct from target_appointment
      or existing.requested_professional is distinct from requested_professional
      or existing.starts_at is distinct from new_starts_at
    then
      raise exception 'that submission does not match the original request';
    end if;
    return existing.appointment_id;
  end if;

  perform private.require_customer_profile(actor);

  select appointment.* into current_row
  from public.appointments appointment
  where appointment.id = target_appointment
  for update;

  if current_row.id is null or current_row.customer_id is distinct from actor then
    raise exception 'not authorized';
  end if;
  if current_row.visit_type is distinct from 'walk-in' then
    raise exception 'only a confirmed walk-in can be rescheduled';
  end if;
  if current_row.status is distinct from 'confirmed' then
    raise exception 'that appointment cannot move to the requested status';
  end if;

  select policy_row.* into policy
  from public.booking_policies policy_row
  where policy_row.visit_type = 'walk-in';
  cutoff := policy.cancellation_cutoff_hours;
  if pg_catalog.clock_timestamp() > current_row.starts_at - make_interval(hours => cutoff) then
    raise exception 'rescheduling is no longer available';
  end if;
  if new_starts_at < pg_catalog.clock_timestamp() + make_interval(hours => policy.lead_time_hours) then
    raise exception 'choose a time at least % hours ahead', policy.lead_time_hours;
  end if;

  select service_row.* into snapshot
  from public.appointment_services service_row
  where service_row.appointment_id = target_appointment;
  if snapshot.appointment_id is null then
    raise exception 'a booking needs a service snapshot';
  end if;

  new_ends_at := new_starts_at
    + make_interval(mins => snapshot.duration_minutes + snapshot.buffer_minutes);
  if private.accra_wall(new_starts_at)::date is distinct from private.accra_wall(new_ends_at)::date then
    raise exception 'choose a time that finishes on the same Accra day';
  end if;

  for candidate in
    select person.id
    from public.professionals person
    where person.id in (
      select eligible.professional_id
      from private.booking_candidates(
        current_row.branch_id, snapshot.service_id, requested_professional
      ) eligible
    )
    order by person.id
    for update
  loop
    null;
  end loop;

  select eligible.professional_id into chosen
  from private.booking_candidates(
    current_row.branch_id, snapshot.service_id, requested_professional
  ) eligible
  where eligible.professional_id = requested_professional
    and private.booking_time_fits(eligible.professional_id, new_starts_at, new_ends_at)
  limit 1;

  if chosen is null then
    raise exception 'that professional cannot take this appointment';
  end if;

  previous_state := private.booking_state(target_appointment);

  begin
    perform private.allow_schedule_move(target_appointment);

    delete from public.appointment_occupancy
    where appointment_id = target_appointment;

    if exists (
      select 1
      from public.appointment_occupancy occupancy
      where occupancy.professional_id = chosen
        and occupancy.occupied && tstzrange(new_starts_at, new_ends_at, '[)')
    ) then
      raise exception 'that time is no longer available';
    end if;

    update public.appointments
    set
      professional_id = chosen,
      starts_at = new_starts_at,
      ends_at = new_ends_at
    where id = target_appointment;

    insert into public.appointment_occupancy (
      appointment_id, professional_id, occupied, expires_at
    ) values (
      target_appointment, chosen, tstzrange(new_starts_at, new_ends_at, '[)'), null
    );

    insert into public.walk_in_reschedule_keys (
      customer_id, idempotency_key, appointment_id, requested_professional, starts_at
    ) values (
      actor, submission_key, target_appointment, requested_professional, new_starts_at
    );

    perform private.record_booking_event(
      target_appointment,
      actor,
      'walk_in_rescheduled',
      previous_state,
      private.booking_state(target_appointment)
    );

    return target_appointment;
  exception
    when unique_violation then
      null;
    when exclusion_violation then
      raise exception 'that time is no longer available';
  end;

  select submission.* into existing
  from public.walk_in_reschedule_keys submission
  where submission.customer_id = actor
    and submission.idempotency_key = submission_key;

  if existing.appointment_id is null
    or existing.appointment_id is distinct from target_appointment
    or existing.requested_professional is distinct from requested_professional
    or existing.starts_at is distinct from new_starts_at
  then
    raise exception 'that booking submission is not valid';
  end if;
  return existing.appointment_id;
end;
$$;

comment on function public.reschedule_my_walk_in_appointment(uuid, uuid, timestamptz, text) is
  'Moves a confirmed walk-in owned by the caller to a new same-studio slot. Preserves appointment id, service snapshot, and payment row. Enforces the 12-hour original cutoff and 24-hour replacement lead time. A repeated key returns the same appointment. No payment gateway is called.';

revoke all on function public.reschedule_my_walk_in_appointment(uuid, uuid, timestamptz, text)
from public, anon, authenticated, service_role;

grant execute on function public.reschedule_my_walk_in_appointment(uuid, uuid, timestamptz, text)
to authenticated;
