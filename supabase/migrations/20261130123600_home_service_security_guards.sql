-- Phase 5H.4a: fail closed for home-service on the generic customer cancel RPC
-- and on private.reserve_booking. Walk-in behavior stays unchanged.
-- Depends on 20261126120000_walk_in_customer_reschedule.sql.
-- Does not reopen the closed home-request RPC. Does not change approval-time occupancy.

do $$
begin
  if to_regprocedure('public.cancel_my_appointment(uuid)') is null
    or to_regprocedure('private.reserve_booking(uuid, text, text, uuid, timestamptz, text, text, text, text, text)') is null
  then
    raise exception 'home-service security guards require the shared booking functions';
  end if;
end $$;

create or replace function public.cancel_my_appointment(target_appointment uuid)
returns uuid
language plpgsql
volatile
security definer
set search_path = pg_catalog, public, private
as $$
declare
  actor uuid;
  current_row public.appointments%rowtype;
  cutoff integer;
  previous_state jsonb;
begin
  actor := private.require_booking_customer();
  perform private.lock_professional_writes();
  select appointment.* into current_row
  from public.appointments appointment
  where appointment.id = target_appointment
  for update;
  if current_row.id is null or current_row.customer_id is distinct from actor then
    raise exception 'not authorized';
  end if;
  -- Interim Phase 5H.4a policy: the walk-in customer cancel RPC rejects home rows
  -- before any occupancy, payment, or status mutation. A dedicated home cancel
  -- contract comes later.
  if current_row.visit_type is distinct from 'walk-in' then
    raise exception 'home service cancellation is not available';
  end if;
  if current_row.status in ('cancelled', 'completed', 'no_show', 'rejected', 'expired') then
    raise exception 'that appointment cannot move to the requested status';
  end if;
  select policy.cancellation_cutoff_hours into cutoff
  from public.booking_policies policy
  where policy.visit_type = current_row.visit_type;
  if current_row.status = 'confirmed'
    and pg_catalog.clock_timestamp() > current_row.starts_at - make_interval(hours => cutoff)
  then
    raise exception 'cancellation is no longer available';
  end if;
  previous_state := private.booking_state(target_appointment);
  perform private.allow_booking_write();
  delete from public.appointment_occupancy where appointment_id = target_appointment;
  update public.appointment_payments
  set state = 'not_required', approved_at = null, verified_at = null
  where appointment_id = target_appointment and state = 'awaiting';
  update public.appointments set status = 'cancelled' where id = target_appointment;
  perform private.record_booking_event(
    target_appointment, actor, 'booking_cancelled', previous_state, private.booking_state(target_appointment)
  );
  return target_appointment;
end;
$$;

comment on function public.cancel_my_appointment(uuid) is
  'Cancels the signed-in customer walk-in appointment when ownership and the walk-in cutoff allow it. Home-service appointments are refused before mutation until a dedicated home cancel contract exists.';

create or replace function private.reserve_booking(
  target_customer uuid,
  target_branch text,
  target_service text,
  requested_professional uuid,
  starts_at timestamptz,
  visit_type text,
  home_address text,
  home_landmark text,
  home_gps text,
  home_notes text
)
returns uuid
language plpgsql
volatile
security definer
set search_path = pg_catalog, public, private
as $$
declare
  policy public.booking_policies%rowtype;
  offering record;
  candidate record;
  chosen uuid;
  schedule_match uuid;
  chosen_allocation text;
  ends_at timestamptz;
  hold_until timestamptz;
  created uuid;
begin
  if target_customer is null then
    raise exception 'not authorized';
  end if;
  if visit_type not in ('walk-in', 'home') then
    raise exception 'choose a walk-in visit or a home service';
  end if;
  -- Interim Phase 5H.4a policy: the generic reservation path is walk-in only.
  -- Pending home requests must not create occupancy here. The dedicated
  -- home-request RPC remains closed to API roles.
  if visit_type is distinct from 'walk-in' then
    raise exception 'home service requests cannot use the generic reservation path';
  end if;

  perform private.lock_professional_writes();
  perform private.release_expired_booking_holds();

  select policy_row.* into policy
  from public.booking_policies policy_row
  where policy_row.visit_type = reserve_booking.visit_type;
  if starts_at is null or starts_at < pg_catalog.clock_timestamp() + make_interval(hours => policy.lead_time_hours) then
    raise exception 'choose a time at least % hours ahead', policy.lead_time_hours;
  end if;

  select
    service.name,
    offering_row.price_ghs,
    offering_row.duration_minutes,
    offering_row.buffer_minutes
  into offering
  from public.branch_services offering_row
  join public.services service on service.id = offering_row.service_id
  where offering_row.branch_id = target_branch
    and offering_row.service_id = target_service
    and offering_row.is_active
    and offering_row.is_bookable
    and offering_row.price_ghs is not null
    and offering_row.duration_minutes is not null
  for update of offering_row;
  if offering.name is null then
    raise exception 'that treatment is not bookable at this studio';
  end if;

  ends_at := starts_at + make_interval(mins => offering.duration_minutes + offering.buffer_minutes);
  if private.accra_wall(starts_at)::date is distinct from private.accra_wall(ends_at)::date then
    raise exception 'choose a time that finishes on the same Accra day';
  end if;

  for candidate in
    select person.id
    from public.professionals person
    where person.id in (
      select eligible.professional_id
      from private.booking_candidates(target_branch, target_service, requested_professional) eligible
    )
    order by person.id
    for update
  loop
    null;
  end loop;

  select eligible.professional_id into schedule_match
  from private.booking_candidates(target_branch, target_service, requested_professional) eligible
  where private.booking_time_fits(eligible.professional_id, starts_at, ends_at)
  order by eligible.effective_on, eligible.professional_id
  limit 1;

  select eligible.professional_id into chosen
  from private.booking_candidates(target_branch, target_service, requested_professional) eligible
  where private.booking_time_fits(eligible.professional_id, starts_at, ends_at)
    and not exists (
      select 1
      from public.appointment_occupancy occupancy
      where occupancy.professional_id = eligible.professional_id
        and occupancy.occupied && tstzrange(starts_at, ends_at, '[)')
    )
  order by eligible.effective_on, eligible.professional_id
  limit 1;

  if chosen is null and schedule_match is not null then
    raise exception 'that time is no longer available';
  end if;
  if chosen is null then
    raise exception 'that professional cannot take this appointment';
  end if;
  chosen_allocation := case when requested_professional is null then 'anyone' else 'selected' end;
  hold_until := pg_catalog.clock_timestamp() + make_interval(mins => policy.request_hold_minutes);

  perform private.allow_booking_write();
  insert into public.appointments (
    customer_id, visit_type, branch_id, professional_id, allocation, starts_at, ends_at, status
  )
  values (
    target_customer, 'walk-in', target_branch, chosen, chosen_allocation, starts_at, ends_at, 'held'
  )
  returning id into created;

  insert into public.appointment_services (
    appointment_id, service_id, service_name, price_ghs, currency, duration_minutes, buffer_minutes
  )
  values (
    created, target_service, offering.name, offering.price_ghs, 'GHS',
    offering.duration_minutes, offering.buffer_minutes
  );

  insert into public.appointment_payments (appointment_id, state)
  values (created, 'not_required');

  insert into public.appointment_occupancy (appointment_id, professional_id, occupied, expires_at)
  values (created, chosen, tstzrange(starts_at, ends_at, '[)'), hold_until);

  perform private.record_booking_event(
    created, target_customer, 'walk_in_held', null, private.booking_state(created)
  );
  return created;
exception
  when exclusion_violation then
    raise exception 'that time is no longer available';
end;
$$;

comment on function private.reserve_booking(uuid, text, text, uuid, timestamptz, text, text, text, text, text) is
  'Reserves one eligible professional for a walk-in hold covering the visit duration plus buffer. Home-service calls are refused before writes so a pending home request cannot be created with occupancy on this path. An occupied window raises that time is no longer available. A professional who is ineligible or outside working hours raises that professional cannot take this appointment. Anyone Available uses the earliest active assignment, then the lowest professional id. The exclusion constraint remains the backstop.';

-- Preserve the existing execute surface. Do not grant the closed home-request RPC.
revoke all on function public.cancel_my_appointment(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.cancel_my_appointment(uuid) to authenticated;

revoke all on function private.reserve_booking(uuid, text, text, uuid, timestamptz, text, text, text, text, text)
  from public, anon, authenticated, service_role;
