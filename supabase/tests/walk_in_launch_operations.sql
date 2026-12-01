-- Walk-in launch operations.
-- Run on a fresh disposable database after the 18-file migration sequence.
-- Do not apply 20261106110000_booking_foundation.sql.
-- Covers profile, eligibility, a single-session overlap, idempotent confirmation,
-- the customer cancellation cutoff, studio cancellation, completion, no-show,
-- cross-studio denial, customer history, and the studio customer directory.

insert into auth.users (id, email)
values
  ('11111111-1111-4111-8111-111111111111', 'owner@allure.test'),
  ('22222222-2222-4222-8222-222222222222', 'accra.manager@allure.test'),
  ('33333333-3333-4333-8333-333333333333', 'kumasi.manager@allure.test'),
  ('55555555-5555-4555-8555-555555555555', 'ama.customer@allure.test'),
  ('66666666-6666-4666-8666-666666666666', 'kojo.customer@allure.test'),
  ('88888888-8888-4888-8888-888888888888', 'profileless.customer@allure.test');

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

select public._call('55555555-5555-4555-8555-555555555555', $$select public.save_customer_profile('Ama Mensah', '0241234567')$$);
select public._call('66666666-6666-4666-8666-666666666666', $$select public.save_customer_profile('Kojo Boateng', '0201234567')$$);

update public.services
set verification_status = 'studio_confirmed', is_listed = true
where id = 'svc_mink_lash_extensions';

select public._call(
  '11111111-1111-4111-8111-111111111111',
  $$select public.admin_save_offering('svc_mink_lash_extensions', 'accra', 200, 60, 15, true, true)$$
);

create table launch_ids (
  label text primary key,
  person_id uuid,
  appointment_id uuid,
  starts_at timestamptz
);

insert into launch_ids (label, starts_at)
select label, ((day::date + start_time)) at time zone 'Africa/Accra'
from (
  select 'morning'::text as label, time '10:00' as start_time
  union all select 'afternoon', time '14:00'
) slots
cross join lateral (
  select day
  from generate_series(private.ghana_today() + 2, private.ghana_today() + 14, interval '1 day') day
  where pg_catalog.date_part('isodow', day::date) <> 7
  order by day
  limit 1
) chosen;

insert into launch_ids (label, person_id)
values
  ('ama', public._as('11111111-1111-4111-8111-111111111111', $$select public.admin_create_professional('Ama Lash', 'Ama', null, null, 'accra', true, true)::text$$)::uuid),
  ('unqualified', public._as('11111111-1111-4111-8111-111111111111', $$select public.admin_create_professional('Yaw Lash', 'Yaw', null, null, 'accra', true, true)::text$$)::uuid);

select public._as('11111111-1111-4111-8111-111111111111', format(
  'select public.admin_add_professional_qualification(%L, %L)::text',
  person_id, 'svc_mink_lash_extensions'))
from launch_ids where label = 'ama';

select public._as('11111111-1111-4111-8111-111111111111', format(
  'select public.admin_save_weekly_schedule(%L, 7, %L, %L::jsonb, 0)::text',
  person_id, 'complete', public._hours(7)::text))
from launch_ids where label in ('ama', 'unqualified');

do $$
declare
  moment timestamptz;
  got text := 'no error';
begin
  select starts_at into moment from launch_ids where label = 'morning';
  perform set_config('request.jwt.claims', '{}', true);
  perform set_config('request.jwt.claim.sub', '', true);
  begin
    set local role anon;
    begin
      perform public.confirm_walk_in_booking(
        'accra', 'svc_mink_lash_extensions', null,
        moment,
        '11111111-1111-4111-8111-111111111191'
      );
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
  if got is distinct from 'permission denied for function confirm_walk_in_booking' then
    raise exception 'anonymous confirmation got %', got;
  end if;
end $$;

select public._expect_error(
  '88888888-8888-4888-8888-888888888888',
  format(
    'select public.confirm_walk_in_booking(%L, %L, %L, %L, %L)',
    'accra', 'svc_mink_lash_extensions',
    (select person_id from launch_ids where label = 'ama'),
    (select starts_at from launch_ids where label = 'morning'),
    '11111111-1111-4111-8111-111111111192'
  ),
  'add your name and phone before this visit can be confirmed'
);

select public._call(
  '11111111-1111-4111-8111-111111111111',
  $$select public.admin_save_offering('svc_mink_lash_extensions', 'accra', 200, 60, 15, true, false)$$
);
select public._expect_error(
  '55555555-5555-4555-8555-555555555555',
  format(
    'select public.confirm_walk_in_booking(%L, %L, %L, %L, %L)',
    'accra', 'svc_mink_lash_extensions',
    (select person_id from launch_ids where label = 'ama'),
    (select starts_at from launch_ids where label = 'morning'),
    '11111111-1111-4111-8111-111111111193'
  ),
  'that treatment is not bookable at this studio'
);
select public._call(
  '11111111-1111-4111-8111-111111111111',
  $$select public.admin_save_offering('svc_mink_lash_extensions', 'accra', 200, 60, 15, true, true)$$
);

select public._expect_error(
  '55555555-5555-4555-8555-555555555555',
  format(
    'select public.confirm_walk_in_booking(%L, %L, %L, %L, %L)',
    'accra', 'svc_mink_lash_extensions',
    (select person_id from launch_ids where label = 'unqualified'),
    (select starts_at from launch_ids where label = 'morning'),
    '11111111-1111-4111-8111-111111111194'
  ),
  'that professional cannot take this appointment'
);

update launch_ids
set appointment_id = public._as(
  '55555555-5555-4555-8555-555555555555',
  format(
    'select public.confirm_walk_in_booking(%L, %L, %L, %L, %L)::text',
    'accra', 'svc_mink_lash_extensions',
    (select person_id from launch_ids where label = 'ama'),
    (select starts_at from launch_ids where label = 'morning'),
    '11111111-1111-4111-8111-111111111195'
  )
)::uuid
where label = 'morning';

select public._expect(
  public._as(
    '55555555-5555-4555-8555-555555555555',
    format(
      'select public.confirm_walk_in_booking(%L, %L, %L, %L, %L)::text',
      'accra', 'svc_mink_lash_extensions',
      (select person_id from launch_ids where label = 'ama'),
      (select starts_at from launch_ids where label = 'morning'),
      '11111111-1111-4111-8111-111111111195'
    )
  )::uuid = (select appointment_id from launch_ids where label = 'morning')
  and (
    select count(*) = 1 from public.appointments
    where starts_at = (select starts_at from launch_ids where label = 'morning')
      and status = 'confirmed'
  ),
  'a repeated confirmation key returns the same appointment'
);

select public._expect_error(
  '66666666-6666-4666-8666-666666666666',
  format(
    'select public.confirm_walk_in_booking(%L, %L, %L, %L, %L)',
    'accra', 'svc_mink_lash_extensions',
    (select person_id from launch_ids where label = 'ama'),
    (select starts_at from launch_ids where label = 'morning'),
    '11111111-1111-4111-8111-111111111196'
  ),
  'that time is no longer available'
);

update launch_ids
set appointment_id = public._as(
  '55555555-5555-4555-8555-555555555555',
  format(
    'select public.confirm_walk_in_booking(%L, %L, %L, %L, %L)::text',
    'accra', 'svc_mink_lash_extensions',
    (select person_id from launch_ids where label = 'ama'),
    (select starts_at from launch_ids where label = 'afternoon'),
    '11111111-1111-4111-8111-111111111197'
  )
)::uuid
where label = 'afternoon';

select public._as(
  '55555555-5555-4555-8555-555555555555',
  format('select public.cancel_my_appointment(%L)::text', (select appointment_id from launch_ids where label = 'morning'))
);

select public._expect(
  (select status = 'cancelled' from public.appointments where id = (select appointment_id from launch_ids where label = 'morning'))
  and not exists (
    select 1 from public.appointment_occupancy
    where appointment_id = (select appointment_id from launch_ids where label = 'morning')
  ),
  'a customer can cancel a confirmed walk-in outside the 12-hour cutoff'
);

do $$
declare
  created uuid := pg_catalog.gen_random_uuid();
  person uuid := (select person_id from launch_ids where label = 'ama');
  moment timestamptz := pg_catalog.clock_timestamp() + interval '6 hours';
begin
  perform private.allow_booking_write();
  insert into public.appointments (
    id, customer_id, visit_type, branch_id, professional_id, allocation, starts_at, ends_at, status
  ) values (
    created, '55555555-5555-4555-8555-555555555555', 'walk-in', 'accra', person, 'selected',
    moment, moment + interval '75 minutes', 'confirmed'
  );
  insert into public.appointment_services (
    appointment_id, service_id, service_name, price_ghs, currency, duration_minutes, buffer_minutes
  ) values (
    created, 'svc_mink_lash_extensions', 'Mink lash extensions', 200, 'GHS', 60, 15
  );
  insert into public.appointment_payments (appointment_id, state) values (created, 'not_required');
  insert into public.appointment_occupancy (appointment_id, professional_id, occupied, expires_at)
  values (created, person, tstzrange(moment, moment + interval '75 minutes', '[)'), null);
  insert into launch_ids (label, appointment_id, starts_at) values ('soon', created, moment);
end $$;

select public._expect_error(
  '55555555-5555-4555-8555-555555555555',
  format('select public.cancel_my_appointment(%L)', (select appointment_id from launch_ids where label = 'soon')),
  'cancellation is no longer available'
);

select public._expect_error(
  '33333333-3333-4333-8333-333333333333',
  format('select public.admin_cancel_walk_in(%L)', (select appointment_id from launch_ids where label = 'soon')),
  'not authorized'
);

select public._expect_error(
  '55555555-5555-4555-8555-555555555555',
  format('select public.admin_cancel_walk_in(%L)', (select appointment_id from launch_ids where label = 'soon')),
  'not authorized'
);

select public._as(
  '22222222-2222-4222-8222-222222222222',
  format('select public.admin_cancel_walk_in(%L)::text', (select appointment_id from launch_ids where label = 'soon'))
);

select public._expect(
  (select status = 'cancelled' from public.appointments where id = (select appointment_id from launch_ids where label = 'soon')),
  'assigned studio staff can cancel inside the customer cutoff'
);

select public._expect_error(
  '22222222-2222-4222-8222-222222222222',
  format('select public.admin_cancel_walk_in(%L)', (select appointment_id from launch_ids where label = 'soon')),
  'that appointment cannot move to the requested status'
);

do $$
declare
  person uuid := (select person_id from launch_ids where label = 'ama');
  completed_id uuid := pg_catalog.gen_random_uuid();
  missed_id uuid := pg_catalog.gen_random_uuid();
  future_id uuid := pg_catalog.gen_random_uuid();
  home_id uuid := pg_catalog.gen_random_uuid();
  completed_start timestamptz := ((private.ghana_today() - 1)::timestamp + time '10:00') at time zone 'Africa/Accra';
  missed_start timestamptz := ((private.ghana_today() - 1)::timestamp + time '12:00') at time zone 'Africa/Accra';
  future_start timestamptz := ((private.ghana_today() + 4)::timestamp + time '15:00') at time zone 'Africa/Accra';
  home_start timestamptz := ((private.ghana_today() - 1)::timestamp + time '14:00') at time zone 'Africa/Accra';
begin
  perform private.allow_booking_write();
  insert into public.appointments (
    id, customer_id, visit_type, branch_id, professional_id, allocation, starts_at, ends_at, status
  ) values
    (completed_id, '55555555-5555-4555-8555-555555555555', 'walk-in', 'accra', person, 'selected', completed_start, completed_start + interval '75 minutes', 'confirmed'),
    (missed_id, '55555555-5555-4555-8555-555555555555', 'walk-in', 'accra', person, 'selected', missed_start, missed_start + interval '75 minutes', 'confirmed'),
    (future_id, '55555555-5555-4555-8555-555555555555', 'walk-in', 'accra', person, 'selected', future_start, future_start + interval '75 minutes', 'confirmed'),
    (home_id, '55555555-5555-4555-8555-555555555555', 'home', 'accra', person, 'selected', home_start, home_start + interval '75 minutes', 'confirmed');
  insert into public.appointment_services (
    appointment_id, service_id, service_name, price_ghs, currency, duration_minutes, buffer_minutes
  ) values
    (completed_id, 'svc_mink_lash_extensions', 'Mink lash extensions', 200, 'GHS', 60, 15),
    (missed_id, 'svc_mink_lash_extensions', 'Mink lash extensions', 200, 'GHS', 60, 15),
    (future_id, 'svc_mink_lash_extensions', 'Mink lash extensions', 200, 'GHS', 60, 15),
    (home_id, 'svc_mink_lash_extensions', 'Mink lash extensions', 200, 'GHS', 60, 15);
  insert into public.appointment_payments (
    appointment_id, state, approved_at, verified_at, provider, provider_event
  ) values
    (completed_id, 'not_required', null, null, null, null),
    (missed_id, 'not_required', null, null, null, null),
    (future_id, 'not_required', null, null, null, null),
    (home_id, 'verified', home_start, home_start, 'phase-3c-test', 'launch-home-complete');
  insert into public.appointment_home_visits (appointment_id, address, landmark)
  values (home_id, '12 Test Street', 'Near the market');
  insert into public.appointment_occupancy (appointment_id, professional_id, occupied, expires_at) values
    (completed_id, person, tstzrange(completed_start, completed_start + interval '75 minutes', '[)'), null),
    (missed_id, person, tstzrange(missed_start, missed_start + interval '75 minutes', '[)'), null),
    (future_id, person, tstzrange(future_start, future_start + interval '75 minutes', '[)'), null),
    (home_id, person, tstzrange(home_start, home_start + interval '75 minutes', '[)'), null);
  insert into launch_ids (label, appointment_id) values
    ('completed', completed_id),
    ('missed', missed_id),
    ('future', future_id),
    ('home', home_id);
end $$;

select public._expect_error(
  '33333333-3333-4333-8333-333333333333',
  format('select public.complete_appointment(%L)', (select appointment_id from launch_ids where label = 'completed')),
  'not authorized'
);

select public._as(
  '22222222-2222-4222-8222-222222222222',
  format('select public.complete_appointment(%L)::text', (select appointment_id from launch_ids where label = 'completed'))
);

select public._expect_error(
  '22222222-2222-4222-8222-222222222222',
  format('select public.complete_appointment(%L)', (select appointment_id from launch_ids where label = 'completed')),
  'that appointment cannot move to the requested status'
);

select public._expect_error(
  '22222222-2222-4222-8222-222222222222',
  format('select public.complete_appointment(%L)', (select appointment_id from launch_ids where label = 'future')),
  'that appointment cannot move to the requested status'
);

select public._expect_error(
  '22222222-2222-4222-8222-222222222222',
  format('select public.complete_appointment(%L)', (select appointment_id from launch_ids where label = 'home')),
  'that appointment cannot move to the requested status'
);

select public._expect_error(
  '33333333-3333-4333-8333-333333333333',
  format('select public.mark_walk_in_no_show(%L)', (select appointment_id from launch_ids where label = 'missed')),
  'not authorized'
);

select public._as(
  '22222222-2222-4222-8222-222222222222',
  format('select public.mark_walk_in_no_show(%L)::text', (select appointment_id from launch_ids where label = 'missed'))
);

select public._expect_error(
  '22222222-2222-4222-8222-222222222222',
  format('select public.mark_walk_in_no_show(%L)', (select appointment_id from launch_ids where label = 'future')),
  'that appointment cannot move to the requested status'
);

select public._expect_error(
  '22222222-2222-4222-8222-222222222222',
  format('select public.mark_walk_in_no_show(%L)', (select appointment_id from launch_ids where label = 'home')),
  'that appointment cannot move to the requested status'
);

select public._expect(
  (select status = 'completed' and exists (
    select 1 from public.appointment_occupancy occupancy
    where occupancy.appointment_id = appointment.id
  ) from public.appointments appointment where id = (select appointment_id from launch_ids where label = 'completed'))
  and (select status = 'no_show' and not exists (
    select 1 from public.appointment_occupancy occupancy
    where occupancy.appointment_id = appointment.id
  ) from public.appointments appointment where id = (select appointment_id from launch_ids where label = 'missed'))
  and (select status = 'confirmed' from public.appointments where id = (select appointment_id from launch_ids where label = 'home')),
  'completion keeps walk-in time, no-show releases it, and a home visit stays confirmed'
);

select public._expect(
  public._as(
    '55555555-5555-4555-8555-555555555555',
    format('select count(*)::text from public.list_customer_appointments() where id = %L', (select appointment_id from launch_ids where label = 'afternoon'))
  ) = '1'
  and public._as(
    '66666666-6666-4666-8666-666666666666',
    format('select count(*)::text from public.list_customer_appointments() where id = %L', (select appointment_id from launch_ids where label = 'afternoon'))
  ) = '0'
  and public._as(
    '66666666-6666-4666-8666-666666666666',
    format('select count(*)::text from public.read_customer_appointment(%L)', (select appointment_id from launch_ids where label = 'afternoon'))
  ) = '0',
  'customer history returns only that customer'
);

select public._expect_error(
  '33333333-3333-4333-8333-333333333333',
  $$select public.list_studio_customers('accra', '', 20, 0)$$,
  'not authorized'
);

select public._expect_error(
  '55555555-5555-4555-8555-555555555555',
  $$select public.list_studio_customers('accra', '', 20, 0)$$,
  'not authorized'
);

select public._expect(
  public._as(
    '22222222-2222-4222-8222-222222222222',
    $$select full_name from public.list_studio_customers('accra', 'Ama', 20, 0) where customer_id = '55555555-5555-4555-8555-555555555555'$$
  ) = 'Ama Mensah'
  and public._as(
    '11111111-1111-4111-8111-111111111111',
    $$select count(*) filter (where customer_id is not null)::text from public.list_studio_customers('kumasi', '', 20, 0)$$
  ) = '0'
  and public._as(
    '11111111-1111-4111-8111-111111111111',
    $$select count(*)::text from public.read_studio_customer('kumasi', '55555555-5555-4555-8555-555555555555')$$
  ) = '0'
  and public._as(
    '22222222-2222-4222-8222-222222222222',
    $$select full_name from public.read_studio_customer('accra', '55555555-5555-4555-8555-555555555555')$$
  ) = 'Ama Mensah'
  and public._as(
    '22222222-2222-4222-8222-222222222222',
    format(
      'select count(*) filter (where id is not null)::text from public.list_studio_customer_appointments(%L, %L, 20, 0)',
      'accra', '55555555-5555-4555-8555-555555555555'
    )
  )::integer >= 1
  and public._as(
    '11111111-1111-4111-8111-111111111111',
    format(
      'select count(*) filter (where id is not null)::text from public.list_studio_customer_appointments(%L, %L, 20, 0)',
      'kumasi', '55555555-5555-4555-8555-555555555555'
    )
  ) = '0',
  'the customer directory stays inside the authorized studio'
);

select 'walk-in launch operations passed';
