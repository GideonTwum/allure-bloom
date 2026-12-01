-- Focused availability and recommendation checks.
-- Run after professional_booking.sql on a disposable database that includes
-- 20261123230000_booking_availability_contract.sql and
-- 20261124001500_explain_booking_privacy_bounds.sql. Do not apply those
-- migrations to staging from this file.

insert into booking_ids (label, person_id, work_date, starts_at)
select
  'availability',
  (select person_id from booking_ids where label = 'ama'),
  private.accra_wall(slot.starts_at)::date,
  slot.starts_at
from generate_series(private.ghana_today() + 3, private.ghana_today() + 21, interval '1 day') day
cross join lateral public.list_public_booking_slots(
  'accra',
  'svc_mink_lash_extensions',
  (select person_id from booking_ids where label = 'ama'),
  day::date
) slot
order by slot.starts_at
limit 1;

select public._expect(
  (select starts_at is not null from booking_ids where label = 'availability'),
  'availability fixture found a published Ama slot'
);

update booking_ids
set appointment_id = private.reserve_booking(
  '66666666-6666-4666-8666-666666666666',
  'accra',
  'svc_mink_lash_extensions',
  (select person_id from booking_ids where label = 'availability'),
  (select starts_at from booking_ids where label = 'availability'),
  'walk-in', null, null, null, null
)
where label = 'availability';

select public._expect(
  (
    select count(*) = 1
    from public.explain_booking_availability(
      'accra',
      'svc_mink_lash_extensions',
      (select person_id from booking_ids where label = 'availability'),
      (select starts_at from booking_ids where label = 'availability')
    ) explanation
    where explanation.priority = 0
      and explanation.reason = 'occupied'
      and explanation.display_name is not null
  ),
  'an occupied professional is reported as occupied'
);

select public._expect(
  exists (
    select 1
    from public.explain_booking_availability(
      'accra',
      'svc_mink_lash_extensions',
      (select person_id from booking_ids where label = 'availability'),
      (select starts_at from booking_ids where label = 'availability')
    ) explanation
    where explanation.priority = 1
      and explanation.reason = 'available'
      and explanation.suggestion_at = (select starts_at from booking_ids where label = 'availability')
      and explanation.display_name is not null
      and explanation.professional_id is distinct from (select person_id from booking_ids where label = 'availability')
  )
  or exists (
    select 1
    from public.explain_booking_availability(
      'accra',
      'svc_mink_lash_extensions',
      (select person_id from booking_ids where label = 'availability'),
      (select starts_at from booking_ids where label = 'availability')
    ) explanation
    where explanation.priority in (2, 3)
      and explanation.reason = 'available'
      and explanation.suggestion_at is not null
      and explanation.display_name is not null
  ),
  'another eligible professional or an alternative time is recommended'
);

select public._expect(
  not exists (
    select 1
    from public.explain_booking_availability(
      'accra',
      'svc_mink_lash_extensions',
      (select person_id from booking_ids where label = 'availability'),
      (select starts_at from booking_ids where label = 'availability')
    ) explanation
    where explanation.priority > 0
      and (
        explanation.display_name is null
        or explanation.display_name = ''
        or explanation.suggestion_at is null
      )
  ),
  'recommendations only return named professionals with real times'
);

do $$
declare
  person uuid := (select person_id from booking_ids where label = 'availability');
  moment timestamptz := (select starts_at from booking_ids where label = 'availability');
  got text := 'no error';
  reason text;
begin
  begin
    perform private.reserve_booking(
      '55555555-5555-4555-8555-555555555555',
      'accra',
      'svc_mink_lash_extensions',
      person,
      moment,
      'walk-in', null, null, null, null
    );
  exception when others then
    got := sqlerrm;
  end;
  if got is distinct from 'that time is no longer available' then
    raise exception 'overlap after explain still uses the occupied contract, got %', got;
  end if;

  select explanation.reason into reason
  from public.explain_booking_availability(
    'accra', 'svc_mink_lash_extensions', person, moment
  ) explanation
  where explanation.priority = 0;
  if reason is distinct from 'occupied' then
    raise exception 'lookup after a conflict still reports occupied, got %', reason;
  end if;
end $$;

do $$
declare
  person uuid := (select person_id from booking_ids where label = 'ama');
  work_date date;
  moment timestamptz;
  reason text;
  days text[];
begin
  select day::date into work_date
  from generate_series(private.ghana_today() + 2, private.ghana_today() + 28, interval '1 day') day
  where not exists (
    select 1
    from private.professional_day_availability(person, day::date) day_window
    where day_window.starts_at is not null
      and day_window.ends_at is not null
  )
  order by day
  limit 1;

  if work_date is null then
    raise exception 'could not find a day without working hours for Ama';
  end if;

  moment := (work_date + time '10:00') at time zone 'Africa/Accra';
  select explanation.reason, explanation.working_days
  into reason, days
  from public.explain_booking_availability(
    'accra', 'svc_mink_lash_extensions', person, moment
  ) explanation
  where explanation.priority = 0;

  if reason is distinct from 'off_day' then
    raise exception 'off-day professional got %', reason;
  end if;
  if coalesce(array_length(days, 1), 0) = 0 then
    raise exception 'off-day explanation omitted working days';
  end if;
end $$;

do $$
declare
  person uuid := (select person_id from booking_ids where label = 'ama');
  work_date date;
  moment timestamptz;
  reason text;
  hours text;
begin
  select day::date into work_date
  from generate_series(private.ghana_today() + 2, private.ghana_today() + 21, interval '1 day') day
  where exists (
    select 1
    from private.professional_day_availability(person, day::date) day_window
    where day_window.starts_at is not null
      and day_window.ends_at is not null
  )
  order by day
  limit 1;

  if work_date is null then
    raise exception 'could not find a working day for Ama';
  end if;

  moment := (work_date + time '06:00') at time zone 'Africa/Accra';

  select explanation.reason, explanation.hours_label
  into reason, hours
  from public.explain_booking_availability(
    'accra', 'svc_mink_lash_extensions', person, moment
  ) explanation
  where explanation.priority = 0;

  if reason is distinct from 'outside_hours' then
    raise exception 'outside-hours professional got %', reason;
  end if;
  if hours is null or hours = '' then
    raise exception 'outside-hours explanation omitted the day hours';
  end if;
end $$;

do $avail_inactive$
declare
  person uuid;
  moment timestamptz := (select starts_at from booking_ids where label = 'availability');
  reason text;
  shown_name text;
  shown_id uuid;
begin
  person := public._as(
    '11111111-1111-4111-8111-111111111111',
    $sql$select public.admin_create_professional('Quiet Lash', 'Quiet', null, null, 'accra', false, false)::text$sql$
  )::uuid;

  select explanation.reason, explanation.display_name, explanation.professional_id
  into reason, shown_name, shown_id
  from public.explain_booking_availability(
    'accra', 'svc_mink_lash_extensions', person, moment
  ) explanation
  where explanation.priority = 0;
  if reason is distinct from 'unavailable' then
    raise exception 'inactive professional got %', reason;
  end if;
  if shown_name is not null or shown_id is not null then
    raise exception 'inactive professional identity leaked';
  end if;
  if exists (
    select 1
    from public.explain_booking_availability(
      'accra', 'svc_mink_lash_extensions', person, moment
    ) explanation
    where explanation.display_name ilike '%Quiet%'
       or explanation.professional_id = person
  ) then
    raise exception 'inactive professional still appears in availability rows';
  end if;
end
$avail_inactive$;

do $avail_unlisted$
declare
  person uuid;
  moment timestamptz := (select starts_at from booking_ids where label = 'availability');
  reason text;
  shown_name text;
  shown_id uuid;
begin
  person := public._as(
    '11111111-1111-4111-8111-111111111111',
    $sql$select public.admin_create_professional('Hidden Lash', 'Hidden', null, null, 'accra', true, false)::text$sql$
  )::uuid;

  select explanation.reason, explanation.display_name, explanation.professional_id
  into reason, shown_name, shown_id
  from public.explain_booking_availability(
    'accra', 'svc_mink_lash_extensions', person, moment
  ) explanation
  where explanation.priority = 0;
  if reason is distinct from 'unavailable' then
    raise exception 'unlisted professional got %', reason;
  end if;
  if shown_name is not null or shown_id is not null then
    raise exception 'unlisted professional identity leaked';
  end if;
  if exists (
    select 1
    from public.explain_booking_availability(
      'accra', 'svc_mink_lash_extensions', person, moment
    ) explanation
    where explanation.display_name ilike '%Hidden%'
       or explanation.professional_id = person
  ) then
    raise exception 'unlisted professional still appears in availability rows';
  end if;
end
$avail_unlisted$;

do $avail_unqualified$
declare
  person uuid;
  moment timestamptz := (select starts_at from booking_ids where label = 'availability');
  reason text;
  shown_name text;
begin
  person := public._as(
    '11111111-1111-4111-8111-111111111111',
    $sql$select public.admin_create_professional('Trainee Lash', 'Trainee', null, null, 'accra', true, true)::text$sql$
  )::uuid;

  select explanation.reason, explanation.display_name into reason, shown_name
  from public.explain_booking_availability(
    'accra', 'svc_mink_lash_extensions', person, moment
  ) explanation
  where explanation.priority = 0;
  if reason is distinct from 'unqualified' then
    raise exception 'unqualified professional got %', reason;
  end if;
  if shown_name is null or shown_name not ilike '%Trainee%' then
    raise exception 'listed unqualified professional lost a personalized name';
  end if;
end
$avail_unqualified$;

select public._expect(
  (
    select explanation.reason in ('occupied', 'available', 'no_one')
    from public.explain_booking_availability(
      'accra',
      'svc_mink_lash_extensions',
      null,
      (select starts_at from booking_ids where label = 'availability')
    ) explanation
    where explanation.priority = 0
  ),
  'anyone available explains the shared studio window'
);

select public._expect(
  (
    select explanation.reason = 'occupied'
    from public.explain_booking_availability(
      'accra',
      'svc_mink_lash_extensions',
      null,
      (select starts_at from booking_ids where label = 'availability')
    ) explanation
    where explanation.priority = 0
  )
  or exists (
    select 1
    from public.explain_booking_availability(
      'accra',
      'svc_mink_lash_extensions',
      null,
      (select starts_at from booking_ids where label = 'availability')
    ) explanation
    where explanation.priority = 1
      and explanation.suggestion_at = (select starts_at from booking_ids where label = 'availability')
  ),
  'anyone available either finds the occupied window or another free professional'
);

select public._expect(
  not exists (
    select 1
    from public.explain_booking_availability(
      'accra',
      'svc_mink_lash_extensions',
      null,
      (select starts_at from booking_ids where label = 'availability')
    ) explanation
    where explanation.priority > 0
      and explanation.professional_id in (
        select person.id
        from public.professionals person
        where not person.is_active
           or not person.is_listed
      )
  ),
  'inactive and unlisted professionals are never recommended'
);

select public._expect(
  has_function_privilege('anon', 'public.explain_booking_availability(text, text, uuid, timestamptz)', 'execute')
  and has_function_privilege('authenticated', 'public.explain_booking_availability(text, text, uuid, timestamptz)', 'execute')
  and not exists (
    select 1
    from pg_proc routine
    cross join lateral aclexplode(coalesce(routine.proacl, acldefault('f', routine.proowner))) privilege
    where routine.oid = 'public.explain_booking_availability(text, text, uuid, timestamptz)'::regprocedure
      and privilege.privilege_type = 'EXECUTE'
      and privilege.grantee = 0
  ),
  'availability lookup is granted only to the public booking roles'
);

select public._expect(
  to_regprocedure('public.explain_booking_availability(text, text, uuid, timestamptz)') is not null
  and to_regprocedure('private.explain_booking_slots(text, text, uuid, date)') is not null
  and not has_function_privilege('anon', 'private.explain_booking_slots(text, text, uuid, date)', 'execute')
  and not has_function_privilege('authenticated', 'private.explain_booking_slots(text, text, uuid, date)', 'execute')
  and position(
    'that time is no longer available'
    in pg_get_functiondef('private.reserve_booking(uuid, text, text, uuid, timestamptz, text, text, text, text, text)'::regprocedure)
  ) > 0
  and position(
    'schedule_match'
    in pg_get_functiondef('private.reserve_booking(uuid, text, text, uuid, timestamptz, text, text, text, text, text)'::regprocedure)
  ) > 0
  and position(
    'private.explain_booking_slots'
    in pg_get_functiondef('public.explain_booking_availability(text, text, uuid, timestamptz)'::regprocedure)
  ) > 0
  and position(
    'generate_series(0, 6)'
    in pg_get_functiondef('public.explain_booking_availability(text, text, uuid, timestamptz)'::regprocedure)
  ) > 0,
  'privacy bounds keep cleanup once and hide the private slot helper'
);

select 'booking availability sql tests passed';
