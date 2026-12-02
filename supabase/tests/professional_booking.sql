-- Local shared-booking assertions for the walk-in launch.
-- Run on a fresh disposable database after the 18-file migration sequence.
-- Do not apply 20261106110000_booking_foundation.sql.
-- Home-request scenarios from this file are preserved in
-- supabase/tests/deferred/home/shared_booking_home_requests.sql.

insert into auth.users (id, email)
values
  ('11111111-1111-4111-8111-111111111111', 'owner@allure.test'),
  ('22222222-2222-4222-8222-222222222222', 'accra.manager@allure.test'),
  ('33333333-3333-4333-8333-333333333333', 'kumasi.manager@allure.test'),
  ('55555555-5555-4555-8555-555555555555', 'ama.customer@allure.test'),
  ('66666666-6666-4666-8666-666666666666', 'kojo.customer@allure.test');

select private.provision_owner('11111111-1111-4111-8111-111111111111');

create or replace function public._expect(ok boolean, label text)
returns void language plpgsql as $$
begin
  if ok is not true then
    raise exception 'failed: %', label;
  end if;
end;
$$;

create or replace function public._as(actor uuid, statement text)
returns text language plpgsql as $$
declare
  result text;
begin
  perform set_config('request.jwt.claim.sub', actor::text, true);
  perform set_config('request.jwt.claims', json_build_object('role', 'authenticated', 'sub', actor)::text, true);
  begin
    set local role authenticated;
    execute statement into result;
    reset role;
  exception
    when others then
      reset role;
      raise;
  end;
  return result;
end;
$$;

create or replace function public._call(actor uuid, statement text)
returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', actor::text, true);
  perform set_config('request.jwt.claims', json_build_object('role', 'authenticated', 'sub', actor)::text, true);
  begin
    set local role authenticated;
    execute statement;
    reset role;
  exception
    when others then
      reset role;
      raise;
  end;
end;
$$;

create or replace function public._expect_error(actor uuid, statement text, expected text)
returns void language plpgsql as $$
declare
  got text := 'no error';
begin
  perform set_config('request.jwt.claim.sub', actor::text, true);
  perform set_config('request.jwt.claims', json_build_object('role', 'authenticated', 'sub', actor)::text, true);
  begin
    set local role authenticated;
    begin
      execute statement;
    exception
      when others then
        got := sqlerrm;
    end;
    reset role;
  exception
    when others then
      reset role;
      raise;
  end;
  if got is distinct from expected then
    raise exception 'expected "%" but got "%" for %', expected, got, statement;
  end if;
end;
$$;

create or replace function public._hours(off_day integer)
returns jsonb language sql as $$
  select jsonb_agg(jsonb_build_object('weekday', day, 'kind', 'shift', 'starts', '09:00', 'ends', '17:00') order by day)
  from generate_series(1, 7) day
  where day <> off_day;
$$;

select public._as('11111111-1111-4111-8111-111111111111', $$select public.grant_manager('22222222-2222-4222-8222-222222222222')::text$$);
select public._as('11111111-1111-4111-8111-111111111111', $$select public.assign_manager_branch('22222222-2222-4222-8222-222222222222', 'accra')::text$$);
select public._as('11111111-1111-4111-8111-111111111111', $$select public.grant_manager('33333333-3333-4333-8333-333333333333')::text$$);
select public._as('11111111-1111-4111-8111-111111111111', $$select public.assign_manager_branch('33333333-3333-4333-8333-333333333333', 'kumasi')::text$$);

update public.services
set verification_status = 'studio_confirmed', is_listed = true
where id = 'svc_mink_lash_extensions';

select public._call(
  '11111111-1111-4111-8111-111111111111',
  $$select public.admin_save_offering('svc_mink_lash_extensions', 'accra', 200, 60, 15, true, true)$$
);

create table booking_ids (
  label text primary key,
  person_id uuid,
  appointment_id uuid,
  work_date date,
  starts_at timestamptz
);

insert into booking_ids (label, work_date, starts_at)
select
  'visit',
  day::date,
  (day::date + time '10:00') at time zone 'Africa/Accra'
from generate_series(private.ghana_today() + 2, private.ghana_today() + 12, interval '1 day') day
where pg_catalog.date_part('isodow', day::date) <> 7
order by day
limit 1;

insert into booking_ids (label, person_id)
values
  ('ama', public._as('11111111-1111-4111-8111-111111111111', $$select public.admin_create_professional('Ama Mensah', 'Ama', null, null, 'accra', true, true)::text$$)::uuid),
  ('kojo', public._as('11111111-1111-4111-8111-111111111111', $$select public.admin_create_professional('Kojo Mensah', 'Kojo', null, null, 'accra', true, true)::text$$)::uuid),
  ('yaw', public._as('11111111-1111-4111-8111-111111111111', $$select public.admin_create_professional('Yaw Mensah', 'Yaw', null, null, 'accra', true, true)::text$$)::uuid);

select public._as('11111111-1111-4111-8111-111111111111', format(
  'select public.admin_add_professional_qualification(%L, %L)::text',
  person_id, 'svc_mink_lash_extensions'))
from booking_ids where label in ('ama', 'kojo', 'yaw');

select public._as('11111111-1111-4111-8111-111111111111', format(
  'select public.admin_save_weekly_schedule(%L, 7, %L, %L::jsonb, 0)::text',
  person_id, 'complete', public._hours(7)::text))
from booking_ids where label in ('ama', 'kojo', 'yaw');

select public._expect(
  (select mode = 'enforced' and integration_id = 'allure_booking_conflict_v1'
     and approved_definition = pg_get_functiondef('private.transfer_booking_conflicts(uuid,text,text,date)'::regprocedure)
     and approved_definition like '%appointment_occupancy%'
     and approved_definition like '%Africa/Accra%'
     and approved_definition like '%allure_booking_ledger_query%'
   from private.transfer_booking_readiness),
  'readiness is installed from the validated ledger query'
);

select public._expect(
  (select count(*) = 0 from private.transfer_booking_conflicts(
    '00000000-0000-4000-8000-000000000000', 'accra', 'kumasi', private.ghana_today())),
  'an empty ledger reports no transfer conflict'
);

select public._expect(
  private.accra_wall(timestamptz '2026-12-31 23:30:00+00')::date = date '2026-12-31'
  and private.accra_wall(timestamptz '2027-01-01 00:30:00+00')::date = date '2027-01-01',
  'Accra wall time crosses the year at midnight'
);

select public._expect(
  exists (
    select 1 from public.list_public_booking_slots(
      'accra', 'svc_mink_lash_extensions', null, (select work_date from booking_ids where label = 'visit')
    ) slots
    where slots.starts_at = (select starts_at from booking_ids where label = 'visit')
  ),
  'a working Accra slot is offered before any transfer'
);

select public._expect(
  not exists (
    select 1 from public.list_public_booking_slots(
      'accra', 'svc_mink_lash_extensions', null,
      (select min(day::date) from generate_series(private.ghana_today() + 2, private.ghana_today() + 14, interval '1 day') day
       where pg_catalog.date_part('isodow', day::date) = 7)
    )
  ),
  'the regular off-day has no public slots'
);

insert into booking_ids (label, work_date, starts_at)
select 'leave-day', day::date, (day::date + time '10:00') at time zone 'Africa/Accra'
from generate_series(private.ghana_today() + 2, private.ghana_today() + 21, interval '1 day') day
where pg_catalog.date_part('isodow', day::date) between 1 and 6
  and day::date <> (select work_date from booking_ids where label = 'visit')
order by day
limit 1;

insert into booking_ids (label, work_date, starts_at)
select 'special-day', day::date, (day::date + time '12:00') at time zone 'Africa/Accra'
from generate_series(private.ghana_today() + 2, private.ghana_today() + 21, interval '1 day') day
where pg_catalog.date_part('isodow', day::date) between 1 and 6
  and day::date not in (select work_date from booking_ids where work_date is not null)
order by day
limit 1;

insert into booking_ids (label, work_date, starts_at)
select 'partial-day', day::date, (day::date + time '11:00') at time zone 'Africa/Accra'
from generate_series(private.ghana_today() + 2, private.ghana_today() + 21, interval '1 day') day
where pg_catalog.date_part('isodow', day::date) between 1 and 6
  and day::date not in (select work_date from booking_ids where work_date is not null)
order by day
limit 1;

insert into booking_ids (label, work_date, starts_at)
select
  'sunday',
  day::date,
  (day::date + time '10:00') at time zone 'Africa/Accra'
from generate_series(private.ghana_today() + 1, private.ghana_today() + 14, interval '1 day') day
where pg_catalog.date_part('isodow', day::date) = 7
order by day
limit 1;

insert into booking_ids (label, work_date, starts_at)
select 'swap-off', day::date, (day::date + time '10:00') at time zone 'Africa/Accra'
from generate_series(
  (select work_date - 6 from booking_ids where label = 'sunday'),
  (select work_date - 1 from booking_ids where label = 'sunday'),
  interval '1 day'
) day
where pg_catalog.date_part('isodow', day::date) between 1 and 6
  and day::date not in (select work_date from booking_ids where work_date is not null)
order by day desc
limit 1;

select public._as('11111111-1111-4111-8111-111111111111', format(
  'select public.admin_add_schedule_exception(%L, %L, %L, null, null, null, null)::text',
  (select person_id from booking_ids where label = 'ama'),
  'additional_leave',
  (select work_date from booking_ids where label = 'leave-day')
));

select public._as('11111111-1111-4111-8111-111111111111', format(
  'select public.admin_add_schedule_exception(%L, %L, %L, null, null, time %L, time %L)::text',
  (select person_id from booking_ids where label = 'kojo'),
  'special_hours',
  (select work_date from booking_ids where label = 'special-day'),
  '12:00', '16:00'
));

select public._as('11111111-1111-4111-8111-111111111111', format(
  'select public.admin_add_schedule_exception(%L, %L, %L, null, null, time %L, time %L)::text',
  (select person_id from booking_ids where label = 'ama'),
  'partial_absence',
  (select work_date from booking_ids where label = 'partial-day'),
  '09:00', '11:00'
));

select public._as('11111111-1111-4111-8111-111111111111', format(
  'select public.admin_add_schedule_exception(%L, %L, null, %L, %L, null, null)::text',
  (select person_id from booking_ids where label = 'ama'),
  'off_day_swap',
  (select work_date from booking_ids where label = 'sunday'),
  (select work_date from booking_ids where label = 'swap-off')
));

select public._as('11111111-1111-4111-8111-111111111111', format(
  'select public.admin_add_schedule_exception(%L, %L, %L, null, null, time %L, time %L)::text',
  (select person_id from booking_ids where label = 'yaw'),
  'off_day_work',
  (select work_date from booking_ids where label = 'sunday'),
  '10:00', '16:00'
));

select public._expect(
  not exists (
    select 1 from public.list_public_booking_slots(
      'accra', 'svc_mink_lash_extensions',
      (select person_id from booking_ids where label = 'ama'),
      (select work_date from booking_ids where label = 'leave-day')
    )
  )
  and not exists (
    select 1 from public.list_public_booking_slots(
      'accra', 'svc_mink_lash_extensions',
      (select person_id from booking_ids where label = 'kojo'),
      (select work_date from booking_ids where label = 'special-day')
    ) slots
    where slots.starts_at = (select work_date + time '09:00' from booking_ids where label = 'special-day') at time zone 'Africa/Accra'
  )
  and exists (
    select 1 from public.list_public_booking_slots(
      'accra', 'svc_mink_lash_extensions',
      (select person_id from booking_ids where label = 'kojo'),
      (select work_date from booking_ids where label = 'special-day')
    ) slots
    where slots.starts_at = (select starts_at from booking_ids where label = 'special-day')
  )
  and not exists (
    select 1 from public.list_public_booking_slots(
      'accra', 'svc_mink_lash_extensions',
      (select person_id from booking_ids where label = 'ama'),
      (select work_date from booking_ids where label = 'partial-day')
    ) slots
    where slots.starts_at = (select work_date + time '09:00' from booking_ids where label = 'partial-day') at time zone 'Africa/Accra'
  )
  and exists (
    select 1 from public.list_public_booking_slots(
      'accra', 'svc_mink_lash_extensions',
      (select person_id from booking_ids where label = 'ama'),
      (select work_date from booking_ids where label = 'partial-day')
    ) slots
    where slots.starts_at = (select starts_at from booking_ids where label = 'partial-day')
  )
  and not exists (
    select 1 from public.list_public_booking_slots(
      'accra', 'svc_mink_lash_extensions',
      (select person_id from booking_ids where label = 'ama'),
      (select work_date from booking_ids where label = 'swap-off')
    )
  )
  and exists (
    select 1 from public.list_public_booking_slots(
      'accra', 'svc_mink_lash_extensions',
      (select person_id from booking_ids where label = 'ama'),
      (select work_date from booking_ids where label = 'sunday')
    ) slots
    where slots.starts_at = (select starts_at from booking_ids where label = 'sunday')
  )
  and exists (
    select 1 from public.list_public_booking_slots(
      'accra', 'svc_mink_lash_extensions',
      (select person_id from booking_ids where label = 'yaw'),
      (select work_date from booking_ids where label = 'sunday')
    ) slots
    where slots.starts_at = (select starts_at from booking_ids where label = 'sunday')
  )
  and (select off_weekday = 7 from public.professional_weekly_schedules
       where professional_id = (select person_id from booking_ids where label = 'ama')),
  'leave, special hours, partial absence, swaps, and approved off-day work change only that date'
);

insert into booking_ids (label, person_id)
values (
  'efi',
  public._as('11111111-1111-4111-8111-111111111111', $$select public.admin_create_professional('Efi Owusu', 'Efi', null, null, 'accra', true, true)::text$$)::uuid
);

select public._as('11111111-1111-4111-8111-111111111111', format(
  'select public.admin_save_weekly_schedule(%L, 7, %L, %L::jsonb, 0)::text',
  (select person_id from booking_ids where label = 'efi'), 'complete', public._hours(7)::text
));

select public._expect(
  not exists (
    select 1 from public.list_public_booking_slots(
      'accra', 'svc_mink_lash_extensions',
      (select person_id from booking_ids where label = 'efi'),
      (select work_date from booking_ids where label = 'visit')
    )
  ),
  'an unqualified professional is not offered'
);

select public._call('11111111-1111-4111-8111-111111111111', format(
  'select public.admin_set_professional_listed(%L, false)',
  (select person_id from booking_ids where label = 'yaw')
));

select public._expect(
  not exists (
    select 1 from public.list_public_booking_slots(
      'accra', 'svc_mink_lash_extensions',
      (select person_id from booking_ids where label = 'yaw'),
      (select work_date from booking_ids where label = 'visit')
    )
  ),
  'an unlisted professional is not offered'
);

select public._call('11111111-1111-4111-8111-111111111111', format(
  'select public.admin_set_professional_listed(%L, true)',
  (select person_id from booking_ids where label = 'yaw')
));

select public._call('11111111-1111-4111-8111-111111111111', format(
  'select public.admin_set_professional_active(%L, false)',
  (select person_id from booking_ids where label = 'yaw')
));

select public._expect(
  not exists (
    select 1 from public.list_public_booking_slots(
      'accra', 'svc_mink_lash_extensions',
      (select person_id from booking_ids where label = 'yaw'),
      (select work_date from booking_ids where label = 'visit')
    )
  ),
  'an inactive professional is not offered'
);

select public._call('11111111-1111-4111-8111-111111111111', format(
  'select public.admin_set_professional_active(%L, true)',
  (select person_id from booking_ids where label = 'yaw')
));

select public._call('11111111-1111-4111-8111-111111111111', format(
  'select public.admin_set_professional_listed(%L, true)',
  (select person_id from booking_ids where label = 'yaw')
));

do $$
declare
  offered integer;
  visit_day date := (select work_date from booking_ids where label = 'visit');
begin
  set local role anon;
  select count(*) into offered
  from public.list_public_booking_slots(
    'accra', 'svc_mink_lash_extensions', null, visit_day
  );
  reset role;
  if offered < 1 then
    raise exception 'anonymous availability returned no slots';
  end if;
end
$$;

do $$
begin
  set local role service_role;
  insert into public.appointments (
    customer_id, visit_type, branch_id, allocation, starts_at, ends_at, status
  ) values (
    '55555555-5555-4555-8555-555555555555', 'walk-in', 'accra', 'selected',
    now() + interval '4 days', now() + interval '4 days 1 hour', 'held'
  );
  reset role;
  raise exception 'service role insert was allowed';
exception
  when insufficient_privilege then
    reset role;
end
$$;

do $$
declare
  got text := 'no error';
begin
  begin
    perform private.reserve_booking(
      '55555555-5555-4555-8555-555555555555', 'accra', 'svc_mink_lash_extensions', null,
      pg_catalog.clock_timestamp() + interval '2 hours', 'walk-in', null, null, null, null
    );
  exception when others then
    got := sqlerrm;
  end;
  if got is distinct from 'choose a time at least 24 hours ahead' then
    raise exception 'expected lead time, got %', got;
  end if;
end $$;

update booking_ids
set appointment_id = private.reserve_booking(
  '55555555-5555-4555-8555-555555555555',
  'accra',
  'svc_mink_lash_extensions',
  null,
  (select starts_at from booking_ids where label = 'visit'),
  'walk-in', null, null, null, null
)
where label = 'visit';

select public._expect(
  (
    select appointment.professional_id = (
      select eligible.professional_id
      from private.booking_candidates('accra', 'svc_mink_lash_extensions', null) eligible
      order by eligible.effective_on, eligible.professional_id
      limit 1
    )
    and appointment.allocation = 'anyone'
    and appointment.status = 'held'
    and snapshot.service_name = 'Mink lash extensions'
    and snapshot.price_ghs = 200
    and snapshot.currency = 'GHS'
    and snapshot.duration_minutes = 60
    and snapshot.buffer_minutes = 15
    and appointment.ends_at = appointment.starts_at + interval '75 minutes'
    from public.appointments appointment
    join public.appointment_services snapshot on snapshot.appointment_id = appointment.id
    where appointment.id = (select appointment_id from booking_ids where label = 'visit')
  ),
  'anyone available keeps the earliest assignment and snapshots the service'
);

update public.services set name = 'Renamed lashes' where id = 'svc_mink_lash_extensions';

select public._expect(
  (select service_name = 'Mink lash extensions' from public.appointment_services
   where appointment_id = (select appointment_id from booking_ids where label = 'visit')),
  'a later catalogue rename does not change the snapshot'
);

update public.services set name = 'Mink lash extensions' where id = 'svc_mink_lash_extensions';

do $$
declare
  got text := 'no error';
  chosen uuid := (
    select professional_id from public.appointments
    where id = (select appointment_id from booking_ids where label = 'visit')
  );
  moment timestamptz := (select starts_at from booking_ids where label = 'visit');
begin
  begin
    perform private.reserve_booking(
      '66666666-6666-4666-8666-666666666666', 'accra', 'svc_mink_lash_extensions',
      chosen, moment, 'walk-in', null, null, null, null
    );
  exception when others then
    got := sqlerrm;
  end;
  if got is distinct from 'that time is no longer available' then
    raise exception 'expected overlap, got %', got;
  end if;
  got := 'no error';
  begin
    perform private.reserve_booking(
      '66666666-6666-4666-8666-666666666666', 'accra', 'svc_mink_lash_extensions',
      chosen, moment + interval '60 minutes', 'walk-in', null, null, null, null
    );
  exception when others then
    got := sqlerrm;
  end;
  if got is distinct from 'that time is no longer available' then
    raise exception 'expected second overlap, got %', got;
  end if;
  -- Outside working hours with no occupancy (16:30-17:45 against a 17:00 shift end):
  -- the schedule does not fit, so the professional cannot take it.
  got := 'no error';
  begin
    perform private.reserve_booking(
      '66666666-6666-4666-8666-666666666666', 'accra', 'svc_mink_lash_extensions',
      chosen, moment + interval '390 minutes', 'walk-in', null, null, null, null
    );
  exception when others then
    got := sqlerrm;
  end;
  if got is distinct from 'that professional cannot take this appointment' then
    raise exception 'expected outside working hours, got %', got;
  end if;
end $$;

insert into booking_ids (label, person_id, appointment_id)
select
  'other',
  other_person.person_id,
  private.reserve_booking(
    '66666666-6666-4666-8666-666666666666',
    'accra',
    'svc_mink_lash_extensions',
    other_person.person_id,
    (select starts_at from booking_ids where label = 'visit'),
    'walk-in', null, null, null, null
  )
from booking_ids other_person
where other_person.label in ('ama', 'kojo')
  and other_person.person_id is distinct from (
    select professional_id from public.appointments
    where id = (select appointment_id from booking_ids where label = 'visit')
  )
limit 1;

select public._expect(
  (select allocation = 'selected'
     and professional_id = (select person_id from booking_ids where label = 'other')
   from public.appointments
   where id = (select appointment_id from booking_ids where label = 'other')),
  'a named professional is reserved directly'
);

do $$
begin
  perform set_config('request.jwt.claim.sub', '55555555-5555-4555-8555-555555555555', true);
  perform set_config(
    'request.jwt.claims',
    json_build_object('role', 'authenticated', 'sub', '55555555-5555-4555-8555-555555555555')::text,
    true
  );
  perform public.save_customer_profile('Ama Test', '0241234567');
  perform public.confirm_walk_in((select appointment_id from booking_ids where label = 'visit'));
end $$;

select public._expect(
  (select status = 'confirmed' from public.appointments where id = (select appointment_id from booking_ids where label = 'visit'))
  and (select state = 'not_required' from public.appointment_payments where appointment_id = (select appointment_id from booking_ids where label = 'visit'))
  and (select expires_at is null from public.appointment_occupancy where appointment_id = (select appointment_id from booking_ids where label = 'visit')),
  'walk-in confirmation keeps the time and does not require online payment'
);

select public._expect_error(
  '33333333-3333-4333-8333-333333333333',
  format('select id from public.list_studio_appointments(%L)', 'accra'),
  'not authorized'
);

select public._expect(
  public._as(
    '22222222-2222-4222-8222-222222222222',
    format('select count(*)::text from public.list_studio_appointments(%L)', 'accra')
  )::integer >= 1
  and public._as(
    '66666666-6666-4666-8666-666666666666',
    format('select count(*)::text from public.appointments where id = %L', (select appointment_id from booking_ids where label = 'visit'))
  ) = '0'
  and public._as(
    '55555555-5555-4555-8555-555555555555',
    format('select count(*)::text from public.list_my_appointments() where id = %L', (select appointment_id from booking_ids where label = 'visit'))
  ) = '1',
  'customers see only their rows and managers stay inside their studio'
);

do $$
begin
  perform set_config('request.jwt.claim.sub', '55555555-5555-4555-8555-555555555555', true);
  perform set_config('request.jwt.claims', '{"role":"authenticated","sub":"55555555-5555-4555-8555-555555555555"}', true);
  set local role authenticated;
  insert into public.appointments (
    customer_id, visit_type, branch_id, allocation, starts_at, ends_at, status
  ) values (
    '55555555-5555-4555-8555-555555555555', 'walk-in', 'accra', 'selected',
    now() + interval '3 days', now() + interval '3 days 1 hour', 'held'
  );
  reset role;
  raise exception 'direct appointment insert was allowed';
exception
  when insufficient_privilege then
    reset role;
end
$$;

create or replace function public._boom()
returns trigger language plpgsql as $$
begin
  raise exception 'audit rollback probe';
end;
$$;

create trigger audit_probe_booking before insert on public.appointment_events
for each row execute function public._boom();

do $$
declare
  got text := 'no error';
begin
  begin
    perform private.reserve_booking(
      '66666666-6666-4666-8666-666666666666', 'accra', 'svc_mink_lash_extensions',
      (select person_id from booking_ids where label = 'yaw'),
      (select starts_at from booking_ids where label = 'visit') + interval '5 hours',
      'walk-in', null, null, null, null
    );
  exception when others then
    got := sqlerrm;
  end;
  if got is distinct from 'audit rollback probe' then
    raise exception 'expected audit rollback, got %', got;
  end if;
end $$;

drop trigger audit_probe_booking on public.appointment_events;

select public._expect(
  not exists (
    select 1 from public.appointments
    where customer_id = '66666666-6666-4666-8666-666666666666'
      and starts_at = (select starts_at from booking_ids where label = 'visit') + interval '5 hours'
  ),
  'a failed reservation leaves no appointment'
);

select private.reserve_booking(
  '66666666-6666-4666-8666-666666666666',
  'accra',
  'svc_mink_lash_extensions',
  (select person_id from booking_ids where label = 'yaw'),
  (select starts_at from booking_ids where label = 'visit') + interval '5 hours',
  'walk-in', null, null, null, null
);

do $$
begin
  perform private.allow_booking_write();
  update public.appointment_occupancy
  set expires_at = pg_catalog.clock_timestamp() - interval '1 minute'
  where appointment_id in (
    select id from public.appointments
    where professional_id = (select person_id from booking_ids where label = 'yaw')
      and status = 'held'
  );
end
$$;

select private.release_expired_booking_holds();

select public._expect(
  (select status = 'expired' and not exists (
    select 1 from public.appointment_occupancy occupancy
    where occupancy.appointment_id = appointment.id
  )
  from public.appointments appointment
  where professional_id = (select person_id from booking_ids where label = 'yaw')
    and starts_at = (select starts_at from booking_ids where label = 'visit') + interval '5 hours'),
  'an expired hold stops occupying time'
);

select public._expect(
  exists (
    select 1 from public.list_public_booking_slots(
      'accra', 'svc_mink_lash_extensions',
      (select person_id from booking_ids where label = 'yaw'),
      (select work_date from booking_ids where label = 'visit')
    ) slots
    where slots.starts_at = (select starts_at from booking_ids where label = 'visit') + interval '5 hours'
  ),
  'the released time is offered again'
);

do $$
begin
  perform private.allow_booking_write();
  update public.appointments
  set status = 'completed'
  where id = (select appointment_id from booking_ids where label = 'other');
  raise exception 'skipping confirmation was allowed';
exception
  when others then
    if sqlerrm is distinct from 'that appointment cannot move to the requested status' then
      raise;
    end if;
end
$$;

insert into booking_ids (label, appointment_id)
values (
  'transfer',
  public._as(
    '11111111-1111-4111-8111-111111111111',
    format(
      'select public.admin_create_professional_transfer(%L, %L, %L)::text',
      (select professional_id from public.appointments where id = (select appointment_id from booking_ids where label = 'visit')),
      'kumasi', private.ghana_today()
    )
  )::uuid
);

select public._as('11111111-1111-4111-8111-111111111111', format(
  'select public.admin_submit_professional_transfer(%L, 1)::text',
  (select appointment_id from booking_ids where label = 'transfer')));

select public._as('11111111-1111-4111-8111-111111111111', format(
  'select public.admin_save_transfer_schedule(%L, %s, %L, %L::jsonb, 0)::text',
  (select appointment_id from booking_ids where label = 'transfer'),
  pg_catalog.date_part('isodow', (select work_date from booking_ids where label = 'visit'))::integer,
  'complete', public._hours(pg_catalog.date_part('isodow', (select work_date from booking_ids where label = 'visit'))::integer)::text
));

select public._expect(
  exists (
    select 1 from public.list_public_booking_slots(
      'accra',
      'svc_mink_lash_extensions',
      (select professional_id from public.appointments where id = (select appointment_id from booking_ids where label = 'visit')),
      (select work_date from booking_ids where label = 'visit')
    ) slots
    where slots.starts_at = (select starts_at from booking_ids where label = 'visit') + interval '2 hours'
  ),
  'a pending destination draft does not change current availability'
);

select public._as('11111111-1111-4111-8111-111111111111', format(
  'select public.admin_approve_professional_transfer(%L, %s)::text',
  (select appointment_id from booking_ids where label = 'transfer'),
  (select revision from public.professional_transfers where id = (select appointment_id from booking_ids where label = 'transfer'))
));

select public._expect_error(
  '11111111-1111-4111-8111-111111111111',
  format(
    'select public.admin_activate_professional_transfer(%L, %s)',
    (select appointment_id from booking_ids where label = 'transfer'),
    (select revision from public.professional_transfers where id = (select appointment_id from booking_ids where label = 'transfer'))
  ),
  'the transfer conflicts with an existing appointment'
);

select public._expect(
  (select branch_id = 'accra' and is_active
   from public.professional_branch_assignments
   where professional_id = (select professional_id from public.appointments where id = (select appointment_id from booking_ids where label = 'visit'))
     and is_active)
  and (select status = 'ready' from public.professional_transfers where id = (select appointment_id from booking_ids where label = 'transfer')),
  'a conflicting appointment blocks activation'
);

select public._as(
  '55555555-5555-4555-8555-555555555555',
  format('select public.cancel_my_appointment(%L)::text', (select appointment_id from booking_ids where label = 'visit'))
);

select public._as('11111111-1111-4111-8111-111111111111', format(
  'select public.admin_activate_professional_transfer(%L, %s)::text',
  (select appointment_id from booking_ids where label = 'transfer'),
  (select revision from public.professional_transfers where id = (select appointment_id from booking_ids where label = 'transfer'))
));

select public._expect(
  (select branch_id = 'kumasi' and is_active
   from public.professional_branch_assignments
   where professional_id = (select professional_id from public.appointments where id = (select appointment_id from booking_ids where label = 'visit'))
     and is_active),
  'activation proceeds when the source visit no longer reserves time'
);

do $$
declare
  span_id uuid := gen_random_uuid();
  person uuid := (select person_id from booking_ids where label = 'other');
  span_start timestamptz := ((private.ghana_today() + 1)::timestamp + time '23:30') at time zone 'Africa/Accra';
  span_end timestamptz := ((private.ghana_today() + 2)::timestamp + time '00:30') at time zone 'Africa/Accra';
begin
  insert into booking_ids (label, person_id, appointment_id, starts_at)
  values ('span', person, span_id, span_start);
  perform private.allow_booking_write();
  insert into public.appointments (
    id, customer_id, visit_type, branch_id, professional_id, allocation, starts_at, ends_at, status
  ) values (
    span_id, '55555555-5555-4555-8555-555555555555', 'walk-in', 'accra', person, 'selected',
    span_start, span_end, 'held'
  );
  insert into public.appointment_services (
    appointment_id, service_id, service_name, price_ghs, currency, duration_minutes, buffer_minutes
  ) values (
    span_id, 'svc_mink_lash_extensions', 'Mink lash extensions', 200, 'GHS', 60, 0
  );
  insert into public.appointment_payments (appointment_id, state) values (span_id, 'not_required');
  insert into public.appointment_occupancy (appointment_id, professional_id, occupied, expires_at)
  values (
    span_id, person, tstzrange(span_start, span_end, '[)'),
    pg_catalog.clock_timestamp() + interval '30 minutes'
  );
end
$$;

select public._expect(
  exists (
    select 1 from private.transfer_booking_conflicts(
      (select person_id from booking_ids where label = 'span'), 'accra', 'kumasi', private.ghana_today() + 2
    ) conflict
    where conflict.appointment_id = (select appointment_id from booking_ids where label = 'span')
  )
  and not exists (
    select 1 from private.transfer_booking_conflicts(
      (select person_id from booking_ids where label = 'span'), 'accra', 'kumasi', private.ghana_today() + 3
    ) conflict
    where conflict.appointment_id = (select appointment_id from booking_ids where label = 'span')
  ),
  'a visit that starts before the effective date and ends after it blocks only that date'
);

do $$
begin
  perform private.allow_booking_write();
  delete from public.appointment_occupancy
  where appointment_id = (select appointment_id from booking_ids where label = 'span');
  update public.appointments
  set status = 'cancelled'
  where id = (select appointment_id from booking_ids where label = 'span');
end
$$;

do $$
declare
  got text := 'no error';
begin
  begin
    perform private.reserve_booking(
      '55555555-5555-4555-8555-555555555555', 'accra', 'svc_mink_lash_extensions', null,
      ((private.ghana_today() + 4)::timestamp + time '23:30') at time zone 'Africa/Accra',
      'walk-in', null, null, null, null
    );
  exception when others then
    got := sqlerrm;
  end;
  if got is distinct from 'choose a time that finishes on the same Accra day' then
    raise exception 'expected same-day finish, got %', got;
  end if;
end $$;

select public._expect_error(
  '55555555-5555-4555-8555-555555555555',
  format(
    'select public.create_walk_in_hold(%L, %L, null, %L)',
    'accra', 'svc_mink_lash_extensions', (select starts_at from booking_ids where label = 'visit')
  ),
  'permission denied for function create_walk_in_hold'
);
select public._expect_error(
  '55555555-5555-4555-8555-555555555555',
  format(
    'select public.confirm_walk_in(%L)',
    (select appointment_id from booking_ids where label = 'visit')
  ),
  'permission denied for function confirm_walk_in'
);

create or replace function private.transfer_booking_conflicts(
  person uuid,
  source_branch text,
  destination_branch text,
  effective_on date
)
returns table (appointment_id uuid)
language sql
security definer
set search_path = pg_catalog
as $$
  select null::uuid where false;
$$;

do $$
begin
  perform private.transfer_booking_guard(
    '00000000-0000-4000-8000-000000000000', 'accra', 'kumasi', private.ghana_today()
  );
  raise exception 'a hollow conflict function was accepted';
exception
  when others then
    if sqlerrm is distinct from 'transfer activation is blocked until booking conflicts can be checked' then
      raise;
    end if;
end
$$;

do $$
begin
  update private.transfer_booking_readiness
  set approved_definition = pg_get_functiondef('private.transfer_booking_conflicts(uuid,text,text,date)'::regprocedure);
  raise exception 'a hollow definition was stored';
exception
  when check_violation then
    null;
end
$$;

create or replace function private.transfer_booking_conflicts(
  person uuid,
  source_branch text,
  destination_branch text,
  effective_on date
)
returns table (appointment_id uuid)
language sql
security definer
set search_path = pg_catalog
as $$
  select null::uuid
  where false
    and 'allure_booking_ledger_query' = 'allure_booking_ledger_query';
$$;

do $$
begin
  perform private.transfer_booking_guard(
    '00000000-0000-4000-8000-000000000000', 'accra', 'kumasi', private.ghana_today()
  );
  raise exception 'a marker without the approved query was accepted';
exception
  when others then
    if sqlerrm is distinct from 'transfer activation is blocked until booking conflicts can be checked' then
      raise;
    end if;
end
$$;

do $$
begin
  execute (
    select approved_definition from private.transfer_booking_readiness
  );
end
$$;

select public._expect(
  private.transfer_booking_guard(
    '00000000-0000-4000-8000-000000000000', 'accra', 'kumasi', private.ghana_today()
  ) = 'booking_conflicts_checked'
  and pg_get_functiondef('private.transfer_booking_conflicts(uuid,text,text,date)'::regprocedure)
      = (select approved_definition from private.transfer_booking_readiness),
  'the approved ledger query is restored and a hollow replacement stays closed'
);

do $$
declare
  completed_id uuid := gen_random_uuid();
  missed_id uuid := gen_random_uuid();
  person uuid := (select person_id from booking_ids where label = 'efi');
  completed_start timestamptz := ((private.ghana_today() - 1)::timestamp + time '10:00') at time zone 'Africa/Accra';
  missed_start timestamptz := ((private.ghana_today() - 1)::timestamp + time '12:00') at time zone 'Africa/Accra';
begin
  perform private.allow_booking_write();
  insert into public.appointments (
    id, customer_id, visit_type, branch_id, professional_id, allocation, starts_at, ends_at, status
  ) values
    (completed_id, '55555555-5555-4555-8555-555555555555', 'walk-in', 'accra', person, 'selected', completed_start, completed_start + interval '75 minutes', 'confirmed'),
    (missed_id, '55555555-5555-4555-8555-555555555555', 'walk-in', 'accra', person, 'selected', missed_start, missed_start + interval '75 minutes', 'confirmed');
  insert into public.appointment_services (
    appointment_id, service_id, service_name, price_ghs, currency, duration_minutes, buffer_minutes
  ) values
    (completed_id, 'svc_mink_lash_extensions', 'Mink lash extensions', 200, 'GHS', 60, 15),
    (missed_id, 'svc_mink_lash_extensions', 'Mink lash extensions', 200, 'GHS', 60, 15);
  insert into public.appointment_payments (appointment_id, state) values
    (completed_id, 'not_required'),
    (missed_id, 'not_required');
  insert into public.appointment_occupancy (appointment_id, professional_id, occupied, expires_at) values
    (completed_id, person, tstzrange(completed_start, completed_start + interval '75 minutes', '[)'), null),
    (missed_id, person, tstzrange(missed_start, missed_start + interval '75 minutes', '[)'), null);
  insert into booking_ids (label, appointment_id) values
    ('completed-visit', completed_id),
    ('missed-visit', missed_id);
end
$$;

select public._as(
  '11111111-1111-4111-8111-111111111111',
  format('select public.complete_appointment(%L)::text', (select appointment_id from booking_ids where label = 'completed-visit'))
);

select public._as(
  '11111111-1111-4111-8111-111111111111',
  format('select public.mark_walk_in_no_show(%L)::text', (select appointment_id from booking_ids where label = 'missed-visit'))
);

select public._expect(
  (select status = 'completed' and exists (
    select 1 from public.appointment_occupancy occupancy
    where occupancy.appointment_id = appointment.id
  ) from public.appointments appointment
   where id = (select appointment_id from booking_ids where label = 'completed-visit'))
  and (select status = 'no_show' and not exists (
    select 1 from public.appointment_occupancy occupancy
    where occupancy.appointment_id = appointment.id
  ) from public.appointments appointment
   where id = (select appointment_id from booking_ids where label = 'missed-visit')),
  'completed keeps the time and a no-show releases it'
);

select 'shared booking sql tests passed';
