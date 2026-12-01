-- Close the customer-profile bypass.
-- confirm_walk_in_booking is the only customer confirmation API.
-- The older hold and confirm helpers remain for the database owner and
-- are not executable by anonymous, authenticated, or service-role callers.
-- Do not apply 20261106110000_booking_foundation.sql.

create or replace function public.create_walk_in_hold(
  target_branch text,
  target_service text,
  requested_professional uuid,
  starts_at timestamptz
)
returns uuid
language plpgsql
volatile
security definer
set search_path = pg_catalog, public, private
as $$
declare
  actor uuid;
begin
  actor := private.require_booking_customer();
  perform private.require_customer_profile(actor);
  return private.reserve_booking(
    actor, target_branch, target_service, requested_professional, starts_at,
    'walk-in', null, null, null, null
  );
end;
$$;

create or replace function public.confirm_walk_in(target_appointment uuid)
returns uuid
language plpgsql
volatile
security definer
set search_path = pg_catalog, public, private
as $$
declare
  actor uuid;
  current_row public.appointments%rowtype;
  previous_state jsonb;
begin
  actor := private.require_booking_customer();
  perform private.require_customer_profile(actor);
  perform private.lock_professional_writes();
  perform private.release_expired_booking_holds();
  select appointment.* into current_row
  from public.appointments appointment
  where appointment.id = target_appointment
  for update;
  if current_row.id is null or current_row.customer_id is distinct from actor then
    raise exception 'not authorized';
  end if;
  if current_row.visit_type is distinct from 'walk-in' or current_row.status is distinct from 'held' then
    raise exception 'that appointment cannot move to the requested status';
  end if;
  previous_state := private.booking_state(target_appointment);
  perform private.allow_booking_write();
  update public.appointment_occupancy
  set expires_at = null
  where appointment_id = target_appointment;
  update public.appointments
  set status = 'confirmed'
  where id = target_appointment;
  perform private.record_booking_event(
    target_appointment, actor, 'walk_in_confirmed', previous_state, private.booking_state(target_appointment)
  );
  return target_appointment;
end;
$$;

revoke all on function public.create_walk_in_hold(text, text, uuid, timestamptz)
  from public, anon, authenticated, service_role;
revoke all on function public.confirm_walk_in(uuid)
  from public, anon, authenticated, service_role;

comment on function public.create_walk_in_hold(text, text, uuid, timestamptz) is
  'Internal walk-in hold helper. Customers confirm through confirm_walk_in_booking.';
comment on function public.confirm_walk_in(uuid) is
  'Internal confirmation of an existing walk-in hold. Customers confirm through confirm_walk_in_booking.';
