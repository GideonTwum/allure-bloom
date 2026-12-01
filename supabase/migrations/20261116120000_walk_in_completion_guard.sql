-- Restrict appointment completion to a confirmed walk-in.
-- Depends on 20261116110000_walk_in_desk_operations.sql.
-- Forward-only. The original complete_appointment body is not edited.
-- Home confirmation requires a verified provider payment while the status is
-- confirmed. Completion does not repeat that check, and the home workflow is
-- not finished. A home visit therefore cannot be completed here.
-- Customer cancellation is unchanged.

create or replace function public.complete_appointment(target_appointment uuid)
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
  perform private.lock_professional_writes();
  select appointment.* into current_row
  from public.appointments appointment
  where appointment.id = target_appointment
  for update;
  if current_row.id is null then
    raise exception 'not authorized';
  end if;
  actor := private.require_studio_staff(current_row.branch_id);
  if current_row.visit_type is distinct from 'walk-in'
    or current_row.status is distinct from 'confirmed'
    or current_row.starts_at > pg_catalog.clock_timestamp()
  then
    raise exception 'that appointment cannot move to the requested status';
  end if;
  previous_state := private.booking_state(target_appointment);
  perform private.allow_booking_write();
  update public.appointments set status = 'completed' where id = target_appointment;
  perform private.record_booking_event(
    target_appointment, actor, 'booking_completed', previous_state, private.booking_state(target_appointment)
  );
  return target_appointment;
end;
$$;

revoke all on function public.complete_appointment(uuid)
  from public, anon, authenticated, service_role;

grant execute on function public.complete_appointment(uuid) to authenticated;

comment on function public.complete_appointment(uuid) is
  'Assigned studio staff complete one confirmed walk-in after its scheduled instant. The studio is read from the locked row. A home visit is refused. A second call finds a completed row and does not write another transition. The reserved time stays occupied.';
