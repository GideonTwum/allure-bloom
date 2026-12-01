-- Harden public availability explanations without changing reservation locks.
-- Depends on 20261123230000_booking_availability_contract.sql.
-- Nonpublic professionals return a generic unavailable row with no name.
-- Cleanup still runs once; recommendation scans use a private slot helper
-- that does not repeat expired-hold release. Day and suggestion counts are bounded.

do $$
begin
  if to_regprocedure('public.explain_booking_availability(text, text, uuid, timestamptz)') is null
    or to_regprocedure('public.list_public_booking_slots(text, text, uuid, date)') is null
    or to_regprocedure('private.booking_candidates(text, text, uuid)') is null
    or to_regprocedure('private.booking_time_fits(uuid, timestamptz, timestamptz)') is null
    or to_regprocedure('private.release_expired_booking_holds()') is null
  then
    raise exception 'explain booking privacy bounds require the availability contract';
  end if;
end $$;

create or replace function private.explain_booking_slots(
  target_branch text,
  target_service text,
  requested_professional uuid,
  work_date date
)
returns table (starts_at timestamptz)
language plpgsql
volatile
security definer
set search_path = pg_catalog, public, private
as $$
declare
  policy_hours integer;
  duration_minutes integer;
  buffer_minutes integer;
begin
  -- Intentionally does not call release_expired_booking_holds. Callers must
  -- release once before scanning so anonymous recommendation work stays bounded.
  select max(policy.lead_time_hours) into policy_hours
  from public.booking_policies policy;
  select offering.duration_minutes, offering.buffer_minutes
  into duration_minutes, buffer_minutes
  from public.branch_services offering
  where offering.branch_id = target_branch
    and offering.service_id = target_service
    and offering.is_active
    and offering.is_bookable;
  if duration_minutes is null or work_date is null then
    return;
  end if;

  return query
  with candidates as (
    select eligible.professional_id
    from private.booking_candidates(target_branch, target_service, requested_professional) eligible
  ),
  windows as (
    select candidate.professional_id, day_window.starts_at as window_start, day_window.ends_at as window_end
    from candidates candidate
    cross join lateral private.professional_day_availability(candidate.professional_id, work_date) day_window
    where day_window.starts_at is not null
      and day_window.ends_at is not null
  ),
  aligned as (
    select
      open_window.professional_id,
      case
        when (work_date + open_window.window_start) = pg_catalog.date_bin(
          interval '15 minutes', work_date + open_window.window_start, timestamp '2000-01-01'
        )
        then work_date + open_window.window_start
        else pg_catalog.date_bin(
          interval '15 minutes', work_date + open_window.window_start, timestamp '2000-01-01'
        ) + interval '15 minutes'
      end as first_local,
      work_date + open_window.window_end as window_end_local
    from windows open_window
  ),
  slots as (
    select
      (generate_series(
        aligned.first_local,
        aligned.window_end_local - make_interval(mins => duration_minutes + buffer_minutes),
        interval '15 minutes'
      ) at time zone 'Africa/Accra') as slot_start,
      aligned.professional_id
    from aligned
    where aligned.first_local <= aligned.window_end_local - make_interval(mins => duration_minutes + buffer_minutes)
  )
  select distinct slot.slot_start
  from slots slot
  where slot.slot_start >= pg_catalog.clock_timestamp() + make_interval(hours => policy_hours)
    and private.booking_time_fits(
      slot.professional_id,
      slot.slot_start,
      slot.slot_start + make_interval(mins => duration_minutes + buffer_minutes)
    )
    and not exists (
      select 1
      from public.appointment_occupancy occupancy
      where occupancy.professional_id = slot.professional_id
        and occupancy.occupied && tstzrange(
          slot.slot_start,
          slot.slot_start + make_interval(mins => duration_minutes + buffer_minutes),
          '[)'
        )
        and (occupancy.expires_at is null or occupancy.expires_at > pg_catalog.clock_timestamp())
    )
  order by slot.slot_start;
end;
$$;

comment on function private.explain_booking_slots(text, text, uuid, date) is
  'Internal Accra slot scan for availability explanations. Does not expire holds and is not granted to API roles.';

revoke all on function private.explain_booking_slots(text, text, uuid, date)
  from public, anon, authenticated, service_role;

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
  public_person boolean := false;
  result_professional uuid;
  days text[] := '{}'::text[];
  hours text;
  schedule_status text;
  off_day smallint;
  other record;
begin
  -- One cleanup pass. Recommendation scans use private.explain_booking_slots
  -- so nested list_public_booking_slots cannot multiply hold expiry work.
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
    return query select 0, null::uuid, null::text, 'not_bookable'::text, '{}'::text[], null::text, null::timestamptz;
    return;
  end if;

  select policy.lead_time_hours into lead_hours
  from public.booking_policies policy
  where policy.visit_type = 'walk-in';
  if requested_start is null or lead_hours is null
    or requested_start < pg_catalog.clock_timestamp() + make_interval(hours => lead_hours)
  then
    return query select 0, null::uuid, null::text, 'lead_time'::text, '{}'::text[], null::text, null::timestamptz;
    return;
  end if;

  ends_at := requested_start + make_interval(mins => duration_minutes + buffer_minutes);
  work_date := private.accra_wall(requested_start)::date;
  if work_date is distinct from private.accra_wall(ends_at)::date then
    return query select 0, null::uuid, null::text, 'span'::text, '{}'::text[], null::text, null::timestamptz;
    return;
  end if;

  if requested_professional is not null then
    select
      exists (
        select 1
        from public.professionals person
        join public.professional_branch_assignments assignment
          on assignment.professional_id = person.id
        where person.id = requested_professional
          and person.is_active
          and person.is_listed
          and assignment.branch_id = target_branch
          and assignment.is_active
      )
    into public_person;

    if not public_person then
      return query select 0, null::uuid, null::text, 'unavailable'::text, '{}'::text[], null::text, null::timestamptz;
      return;
    end if;

    result_professional := requested_professional;
    select coalesce(nullif(btrim(person.display_name), ''), person.full_name)
    into person_name
    from public.professionals person
    where person.id = requested_professional
      and person.is_active
      and person.is_listed;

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
    result_professional := null;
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
    result_professional,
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
      and person.is_active
      and person.is_listed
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
        from generate_series(0, 6) as day_offset(day_offset)
        cross join lateral private.explain_booking_slots(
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
      and person.is_active
      and person.is_listed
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
    limit 3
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
    from generate_series(0, 6) as day_offset(day_offset)
    cross join lateral private.explain_booking_slots(
      target_branch,
      target_service,
      requested_professional,
      work_date + day_offset.day_offset
    ) slot
    where slot.starts_at is distinct from requested_start
    order by abs(extract(epoch from (slot.starts_at - requested_start))), slot.starts_at
    limit 3;
  end if;
end;
$$;

comment on function public.explain_booking_availability(text, text, uuid, timestamptz) is
  'Explains whether a walk-in window is free and lists other eligible listed professionals or times. Nonpublic professionals return a generic unavailable row with no name. Expired holds are released once. Customer, address, and appointment records are not returned.';

revoke all on function public.explain_booking_availability(text, text, uuid, timestamptz) from public, anon, authenticated, service_role;
grant execute on function public.explain_booking_availability(text, text, uuid, timestamptz) to anon, authenticated;
