-- Distinguish an occupied booking window from a professional who cannot take it.
-- Depends on 20261123120000_admin_list_managers_email_text.sql.
-- Lock order, eligibility, lead time, buffer, expired holds, and the exclusion
-- constraint stay. Home approval is not replaced.
-- Recommendations read the public calendar and do not insert an appointment.

do $$
begin
  if to_regprocedure('private.reserve_booking(uuid, text, text, uuid, timestamptz, text, text, text, text, text)') is null
    or to_regprocedure('public.list_public_booking_slots(text, text, uuid, date)') is null
    or to_regprocedure('private.booking_candidates(text, text, uuid)') is null
    or to_regprocedure('private.booking_time_fits(uuid, timestamptz, timestamptz)') is null
  then
    raise exception 'booking availability requires the shared booking functions';
  end if;
end $$;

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
  previous_state jsonb;
begin
  if target_customer is null then
    raise exception 'not authorized';
  end if;
  if visit_type not in ('walk-in', 'home') then
    raise exception 'choose a walk-in visit or a home service';
  end if;
  if visit_type = 'home' and (
    home_address is null or char_length(btrim(home_address)) < 3
    or home_landmark is null or char_length(btrim(home_landmark)) < 2
    or home_address ~ '[[:cntrl:]]' or home_landmark ~ '[[:cntrl:]]'
    or coalesce(home_gps, '') ~ '[[:cntrl:]]' or coalesce(home_notes, '') ~ '[[:cntrl:]]'
  ) then
    raise exception 'a home visit needs an address and a landmark';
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
    target_customer, visit_type, target_branch, chosen, chosen_allocation, starts_at, ends_at,
    case when visit_type = 'home' then 'pending_approval' else 'held' end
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

  if visit_type = 'home' then
    insert into public.appointment_home_visits (appointment_id, address, landmark, ghana_post_gps, notes)
    values (created, btrim(home_address), btrim(home_landmark), nullif(btrim(coalesce(home_gps, '')), ''), nullif(btrim(coalesce(home_notes, '')), ''));
  end if;

  insert into public.appointment_occupancy (appointment_id, professional_id, occupied, expires_at)
  values (created, chosen, tstzrange(starts_at, ends_at, '[)'), hold_until);

  perform private.record_booking_event(
    created, target_customer,
    case when visit_type = 'home' then 'home_requested' else 'walk_in_held' end,
    null, private.booking_state(created)
  );
  return created;
exception
  when exclusion_violation then
    raise exception 'that time is no longer available';
end;
$$;

comment on function private.reserve_booking(uuid, text, text, uuid, timestamptz, text, text, text, text, text) is
  'Reserves one eligible professional for the visit duration plus buffer. An occupied window raises that time is no longer available. A professional who is ineligible or outside working hours raises that professional cannot take this appointment. Anyone Available uses the earliest active assignment, then the lowest professional id. The exclusion constraint remains the backstop.';

create or replace function public.explain_booking_availability(
  target_branch text,
  target_service text,
  requested_professional uuid,
  requested_start timestamptz
)
returns table (
  priority integer,
  professional_id uuid,
  display_name text,
  reason text,
  working_days text[],
  hours_label text,
  suggestion_at timestamptz
)
language plpgsql
volatile
security definer
set search_path = pg_catalog, public, private
as $$
#variable_conflict use_column
declare
  duration_minutes integer;
  buffer_minutes integer;
  lead_hours integer;
  ends_at timestamptz;
  work_date date;
  verdict text := 'unavailable';
  person_name text;
  days text[] := '{}'::text[];
  hours text;
  schedule_status text;
  off_day smallint;
  other record;
  nearest timestamptz;
begin
  perform private.release_expired_booking_holds();

  select offering.duration_minutes, offering.buffer_minutes
  into duration_minutes, buffer_minutes
  from public.branch_services offering
  where offering.branch_id = target_branch
    and offering.service_id = target_service
    and offering.is_active
    and offering.is_bookable
    and offering.price_ghs is not null
    and offering.duration_minutes is not null;
  if duration_minutes is null or buffer_minutes is null then
    return query select 0, requested_professional, null::text, 'not_bookable'::text, '{}'::text[], null::text, null::timestamptz;
    return;
  end if;

  select policy.lead_time_hours into lead_hours
  from public.booking_policies policy
  where policy.visit_type = 'walk-in';
  if requested_start is null or lead_hours is null
    or requested_start < pg_catalog.clock_timestamp() + make_interval(hours => lead_hours)
  then
    return query select 0, requested_professional, null::text, 'lead_time'::text, '{}'::text[], null::text, null::timestamptz;
    return;
  end if;

  ends_at := requested_start + make_interval(mins => duration_minutes + buffer_minutes);
  work_date := private.accra_wall(requested_start)::date;
  if work_date is distinct from private.accra_wall(ends_at)::date then
    return query select 0, requested_professional, null::text, 'span'::text, '{}'::text[], null::text, null::timestamptz;
    return;
  end if;

  if requested_professional is not null then
    select coalesce(nullif(btrim(person.display_name), ''), person.full_name)
    into person_name
    from public.professionals person
    where person.id = requested_professional;

    select schedule.status, schedule.off_weekday
    into schedule_status, off_day
    from public.professional_weekly_schedules schedule
    where schedule.professional_id = requested_professional;

    if schedule_status = 'complete' and off_day is not null then
      select coalesce(pg_catalog.array_agg(name.day_name order by name.day_number), '{}'::text[])
      into days
      from (
        select day_number, (array['Monday','Tuesday','Wednesday','Thursday','Friday','Saturday','Sunday'])[day_number] as day_name
        from generate_series(1, 7) day_number
        where day_number <> off_day
      ) name;
    else
      days := '{}'::text[];
    end if;

    select string_agg(
      to_char(day_window.starts_at, 'HH24:MI') || '–' || to_char(day_window.ends_at, 'HH24:MI'),
      ', ' order by day_window.starts_at
    )
    into hours
    from private.professional_day_availability(requested_professional, work_date) day_window
    where day_window.starts_at is not null
      and day_window.ends_at is not null;

    if not exists (
      select 1 from public.professionals person
      where person.id = requested_professional
        and person.is_active
        and person.is_listed
    ) or not exists (
      select 1 from public.professional_branch_assignments assignment
      where assignment.professional_id = requested_professional
        and assignment.branch_id = target_branch
        and assignment.is_active
    ) then
      verdict := 'unavailable';
    elsif not exists (
      select 1 from public.professional_service_qualifications qualification
      where qualification.professional_id = requested_professional
        and qualification.service_id = target_service
        and qualification.is_active
    ) then
      verdict := 'unqualified';
    elsif schedule_status is distinct from 'complete' then
      verdict := 'unavailable';
    elsif hours is null then
      verdict := 'off_day';
    elsif not private.booking_time_fits(requested_professional, requested_start, ends_at) then
      verdict := 'outside_hours';
    elsif exists (
      select 1 from public.appointment_occupancy occupancy
      where occupancy.professional_id = requested_professional
        and occupancy.occupied && tstzrange(requested_start, ends_at, '[)')
        and (occupancy.expires_at is null or occupancy.expires_at > pg_catalog.clock_timestamp())
    ) then
      verdict := 'occupied';
    else
      verdict := 'available';
    end if;
  else
    person_name := null;
    if exists (
      select 1
      from private.booking_candidates(target_branch, target_service, null) eligible
      where private.booking_time_fits(eligible.professional_id, requested_start, ends_at)
        and not exists (
          select 1 from public.appointment_occupancy occupancy
          where occupancy.professional_id = eligible.professional_id
            and occupancy.occupied && tstzrange(requested_start, ends_at, '[)')
            and (occupancy.expires_at is null or occupancy.expires_at > pg_catalog.clock_timestamp())
        )
    ) then
      verdict := 'available';
    elsif exists (
      select 1
      from private.booking_candidates(target_branch, target_service, null) eligible
      where private.booking_time_fits(eligible.professional_id, requested_start, ends_at)
    ) then
      verdict := 'occupied';
    else
      verdict := 'no_one';
    end if;
  end if;

  return query
  select
    0,
    requested_professional,
    person_name,
    verdict,
    case when verdict = 'off_day' then days else '{}'::text[] end,
    case when verdict = 'outside_hours' then hours else null::text end,
    null::timestamptz;

  if verdict in ('available', 'not_bookable', 'lead_time', 'span') then
    return;
  end if;

  for other in
    select
      eligible.professional_id as id,
      coalesce(nullif(btrim(person.display_name), ''), person.full_name) as known_name
    from private.booking_candidates(target_branch, target_service, null) eligible
    join public.professionals person on person.id = eligible.professional_id
    where (requested_professional is null or person.id is distinct from requested_professional)
      and coalesce(nullif(btrim(person.display_name), ''), nullif(btrim(person.full_name), '')) is not null
    order by eligible.effective_on, eligible.professional_id
  loop
    if private.booking_time_fits(other.id, requested_start, ends_at)
      and not exists (
        select 1 from public.appointment_occupancy occupancy
        where occupancy.professional_id = other.id
          and occupancy.occupied && tstzrange(requested_start, ends_at, '[)')
          and (occupancy.expires_at is null or occupancy.expires_at > pg_catalog.clock_timestamp())
      )
    then
      return query
      select 1, other.id, other.known_name, 'available'::text, '{}'::text[], null::text, requested_start;
    end if;
  end loop;

  for other in
    select
      eligible.professional_id as id,
      coalesce(nullif(btrim(person.display_name), ''), person.full_name) as known_name,
      (
        select slot.starts_at
        from generate_series(0, 13) as day_offset(day_offset)
        cross join lateral public.list_public_booking_slots(
          target_branch,
          target_service,
          eligible.professional_id,
          work_date + day_offset.day_offset
        ) slot
        where slot.starts_at is distinct from requested_start
        order by abs(extract(epoch from (slot.starts_at - requested_start))), slot.starts_at
        limit 1
      ) as nearest_at
    from private.booking_candidates(target_branch, target_service, null) eligible
    join public.professionals person on person.id = eligible.professional_id
    where (requested_professional is null or person.id is distinct from requested_professional)
      and coalesce(nullif(btrim(person.display_name), ''), nullif(btrim(person.full_name), '')) is not null
      and not (
        private.booking_time_fits(eligible.professional_id, requested_start, ends_at)
        and not exists (
          select 1 from public.appointment_occupancy occupancy
          where occupancy.professional_id = eligible.professional_id
            and occupancy.occupied && tstzrange(requested_start, ends_at, '[)')
            and (occupancy.expires_at is null or occupancy.expires_at > pg_catalog.clock_timestamp())
        )
      )
    order by 3 nulls last, eligible.effective_on, eligible.professional_id
    limit 6
  loop
    if other.nearest_at is not null then
      return query
      select 2, other.id, other.known_name, 'available'::text, '{}'::text[], null::text, other.nearest_at;
    end if;
  end loop;

  if requested_professional is not null and verdict in ('occupied', 'off_day', 'outside_hours') then
    return query
    select
      3,
      requested_professional,
      person_name,
      'available'::text,
      '{}'::text[],
      null::text,
      slot.starts_at
    from generate_series(0, 13) as day_offset(day_offset)
    cross join lateral public.list_public_booking_slots(
      target_branch,
      target_service,
      requested_professional,
      work_date + day_offset.day_offset
    ) slot
    where slot.starts_at is distinct from requested_start
    order by abs(extract(epoch from (slot.starts_at - requested_start))), slot.starts_at
    limit 4;
  end if;
end;
$$;

comment on function public.explain_booking_availability(text, text, uuid, timestamptz) is
  'Explains whether a walk-in window is free and lists other eligible professionals or times. It does not insert an appointment. Names are public display names. Customer, address, and appointment records are not returned.';

revoke all on function public.explain_booking_availability(text, text, uuid, timestamptz) from public, anon, authenticated, service_role;
grant execute on function public.explain_booking_availability(text, text, uuid, timestamptz) to anon, authenticated;
