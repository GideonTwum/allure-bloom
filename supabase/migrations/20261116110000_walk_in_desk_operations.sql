-- Studio cancellation for a confirmed walk-in.
-- Depends on 20261116100000_service_confirmation.sql and the booking ledger.
-- Forward-only. Earlier migrations are unchanged.
-- complete_appointment and mark_walk_in_no_show already cover completion and no-show.
-- booking_policies.cancellation_cutoff_hours is the customer cutoff read by
-- cancel_my_appointment. No staff cutoff is stored, so this function does not
-- apply the 12-hour customer rule and does not add one.
-- The 24-hour booking lead time is not changed.

create or replace function public.admin_cancel_walk_in(target_appointment uuid)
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
  then
    raise exception 'that appointment cannot move to the requested status';
  end if;

  previous_state := private.booking_state(target_appointment);
  perform private.allow_booking_write();
  delete from public.appointment_occupancy where appointment_id = target_appointment;
  update public.appointment_payments
  set state = 'not_required', approved_at = null, verified_at = null
  where appointment_id = target_appointment and state = 'awaiting';
  update public.appointments
  set status = 'cancelled'
  where id = target_appointment;
  perform private.record_booking_event(
    target_appointment,
    actor,
    'walk_in_cancelled_by_studio',
    previous_state,
    private.booking_state(target_appointment)
  );
  return target_appointment;
end;
$$;

revoke all on function public.admin_cancel_walk_in(uuid)
  from public, anon, authenticated, service_role;

grant execute on function public.admin_cancel_walk_in(uuid) to authenticated;

comment on function public.admin_cancel_walk_in(uuid) is
  'Assigned studio staff cancel one confirmed walk-in. The studio is read from the locked row. Customer cancellation cutoff is not applied because no staff cutoff exists. Completion and no-show stay on their existing functions. An appointment event records the change.';
