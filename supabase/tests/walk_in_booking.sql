-- Local walk-in confirmation assertions.
-- Run on a fresh disposable database after the 18-file migration sequence.
-- Do not apply 20261106110000_booking_foundation.sql.
-- The pending home row below is inserted by the database owner.
-- The customer API call is preserved in
-- supabase/tests/deferred/home/pending_home_from_customer_api.sql.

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

select public._call(
  '55555555-5555-4555-8555-555555555555',
  $$select public.save_customer_profile('Ama Mensah', '024 123 4567')$$
);
select public._call(
  '66666666-6666-4666-8666-666666666666',
  $$select public.save_customer_profile('Kojo Boateng', '+44 20 7946 0958')$$
);

update public.services
set verification_status = 'studio_confirmed', is_listed = true
where id = 'svc_mink_lash_extensions';

select public._call(
  '11111111-1111-4111-8111-111111111111',
  $$select public.admin_save_offering('svc_mink_lash_extensions', 'accra', 200, 60, 15, true, true)$$
);

create table walk_ids (
  label text primary key,
  person_id uuid,
  appointment_id uuid,
  starts_at timestamptz
);

insert into walk_ids (label, starts_at)
select
  'day-' || row_number() over (order by day, hour_offset)::text,
  ((day::date + time '10:00') + make_interval(hours => hour_offset)) at time zone 'Africa/Accra'
from generate_series(private.ghana_today() + 2, private.ghana_today() + 14, interval '1 day') day
cross join generate_series(0, 4, 2) hour_offset
where pg_catalog.date_part('isodow', day::date) <> 7
order by day, hour_offset
limit 7;

insert into walk_ids (label, person_id)
values
  ('ama', public._as('11111111-1111-4111-8111-111111111111', $$select public.admin_create_professional('Ama Mensah', 'Ama', null, null, 'accra', true, true)::text$$)::uuid),
  ('kojo', public._as('11111111-1111-4111-8111-111111111111', $$select public.admin_create_professional('Kojo Mensah', 'Kojo', null, null, 'accra', true, true)::text$$)::uuid),
  ('esi', public._as('11111111-1111-4111-8111-111111111111', $$select public.admin_create_professional('Esi Mensah', 'Esi', null, null, 'accra', true, true)::text$$)::uuid),
  ('yaw', public._as('11111111-1111-4111-8111-111111111111', $$select public.admin_create_professional('Yaw Mensah', 'Yaw', null, null, 'accra', true, false)::text$$)::uuid);

select public._as('11111111-1111-4111-8111-111111111111', format(
  'select public.admin_add_professional_qualification(%L, %L)::text',
  person_id, 'svc_mink_lash_extensions'))
from walk_ids where label in ('ama', 'kojo', 'esi');

select public._as('11111111-1111-4111-8111-111111111111', format(
  'select public.admin_save_weekly_schedule(%L, 7, %L, %L::jsonb, 0)::text',
  person_id, 'complete', public._hours(7)::text))
from walk_ids where label in ('ama', 'kojo', 'esi', 'yaw');

do $$
declare
  moment timestamptz;
  got text := 'no error';
begin
  select starts_at into moment from walk_ids where label = 'day-1';
  perform set_config('request.jwt.claims', '{}', true);
  perform set_config('request.jwt.claim.sub', '', true);
  begin
    set local role anon;
    begin
      perform public.confirm_walk_in_booking(
        'accra', 'svc_mink_lash_extensions', null,
        moment,
        '11111111-1111-4111-8111-111111111199'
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

select public._call(
  '11111111-1111-4111-8111-111111111111',
  $$select public.admin_save_offering('svc_mink_lash_extensions', 'accra', 200, 60, 15, true, false)$$
);
select public._expect_error(
  '55555555-5555-4555-8555-555555555555',
  format(
    'select public.confirm_walk_in_booking(%L, %L, null, %L, %L)',
    'accra', 'svc_mink_lash_extensions',
    (select starts_at from walk_ids where label = 'day-1'),
    '11111111-1111-4111-8111-111111111101'
  ),
  'that treatment is not bookable at this studio'
);
select public._call(
  '11111111-1111-4111-8111-111111111111',
  $$select public.admin_save_offering('svc_mink_lash_extensions', 'accra', 200, 60, 15, true, true)$$
);

select public._expect_error(
  '88888888-8888-4888-8888-888888888888',
  format(
    'select public.confirm_walk_in_booking(%L, %L, null, %L, %L)',
    'accra', 'svc_mink_lash_extensions',
    (select starts_at from walk_ids where label = 'day-1'),
    '11111111-1111-4111-8111-111111111181'
  ),
  'add your name and phone before this visit can be confirmed'
);

select public._expect(
  not exists (
    select 1 from public.appointments
    where customer_id = '88888888-8888-4888-8888-888888888888'
  )
  and not exists (
    select 1 from public.booking_submission_keys
    where idempotency_key = '11111111-1111-4111-8111-111111111181'
  )
  and not exists (
    select 1 from public.appointment_occupancy occupancy
    join public.appointments appointment on appointment.id = occupancy.appointment_id
    where appointment.customer_id = '88888888-8888-4888-8888-888888888888'
  ),
  'a missing profile does not leave a hold'
);

select public._expect_error(
  '55555555-5555-4555-8555-555555555555',
  format(
    'select public.confirm_walk_in_booking(%L, %L, null, %L, %L)',
    'accra', 'svc_mink_lash_extensions',
    pg_catalog.clock_timestamp() + interval '2 hours',
    '11111111-1111-4111-8111-111111111102'
  ),
  'choose a time at least 24 hours ahead'
);

select public._expect_error(
  '55555555-5555-4555-8555-555555555555',
  format(
    'select public.confirm_walk_in_booking(%L, %L, %L, %L, %L)',
    'accra', 'svc_mink_lash_extensions',
    (select person_id from walk_ids where label = 'yaw'),
    (select starts_at from walk_ids where label = 'day-1'),
    '11111111-1111-4111-8111-111111111103'
  ),
  'that professional cannot take this appointment'
);

select public._as(
  '11111111-1111-4111-8111-111111111111',
  format(
    'select public.admin_set_professional_active(%L, false)::text',
    (select person_id from walk_ids where label = 'esi')
  )
);
select public._expect_error(
  '55555555-5555-4555-8555-555555555555',
  format(
    'select public.confirm_walk_in_booking(%L, %L, %L, %L, %L)',
    'accra', 'svc_mink_lash_extensions',
    (select person_id from walk_ids where label = 'esi'),
    (select starts_at from walk_ids where label = 'day-1'),
    '11111111-1111-4111-8111-111111111104'
  ),
  'that professional cannot take this appointment'
);

update walk_ids
set appointment_id = public._as(
  '55555555-5555-4555-8555-555555555555',
  format(
    'select public.confirm_walk_in_booking(%L, %L, %L, %L, %L)::text',
    'accra', 'svc_mink_lash_extensions',
    (select person_id from walk_ids where label = 'ama'),
    (select starts_at from walk_ids where label = 'day-1'),
    '11111111-1111-4111-8111-111111111105'
  )
)::uuid
where label = 'day-1';

select public._expect(
  (
    select appointment.customer_id = '55555555-5555-4555-8555-555555555555'
      and appointment.status = 'confirmed'
      and appointment.professional_id = (select person_id from walk_ids where label = 'ama')
      and appointment.visit_type = 'walk-in'
      and occupancy.expires_at is null
      and payment.state = 'not_required'
    from public.appointments appointment
    join public.appointment_occupancy occupancy on occupancy.appointment_id = appointment.id
    join public.appointment_payments payment on payment.appointment_id = appointment.id
    where appointment.id = (select appointment_id from walk_ids where label = 'day-1')
  ),
  'a walk-in is confirmed with occupancy and studio payment'
);

select public._expect(
  public._as(
    '55555555-5555-4555-8555-555555555555',
    format(
      'select public.confirm_walk_in_booking(%L, %L, %L, %L, %L)::text',
      'accra', 'svc_mink_lash_extensions',
      (select person_id from walk_ids where label = 'ama'),
      (select starts_at from walk_ids where label = 'day-1'),
      '11111111-1111-4111-8111-111111111105'
    )
  )::uuid = (select appointment_id from walk_ids where label = 'day-1')
  and (select count(*) = 1 from public.appointments where starts_at = (select starts_at from walk_ids where label = 'day-1')),
  'a repeated submission returns the same appointment'
);

select public._expect_error(
  '55555555-5555-4555-8555-555555555555',
  format(
    'select public.confirm_walk_in_booking(%L, %L, %L, %L, %L)',
    'accra', 'svc_mink_lash_extensions',
    (select person_id from walk_ids where label = 'ama'),
    (select starts_at from walk_ids where label = 'day-2'),
    '11111111-1111-4111-8111-111111111105'
  ),
  'that submission does not match the original request'
);

update walk_ids
set appointment_id = public._as(
  '55555555-5555-4555-8555-555555555555',
  format(
    'select public.confirm_walk_in_booking(%L, %L, null, %L, %L)::text',
    'accra', 'svc_mink_lash_extensions',
    (select starts_at from walk_ids where label = 'day-2'),
    '11111111-1111-4111-8111-111111111106'
  )
)::uuid
where label = 'day-2';

select public._expect(
  (
    select appointment.professional_id = (
      select eligible.professional_id
      from private.booking_candidates('accra', 'svc_mink_lash_extensions', null) eligible
      where private.booking_time_fits(
        eligible.professional_id,
        (select starts_at from walk_ids where label = 'day-2'),
        (select starts_at from walk_ids where label = 'day-2') + interval '75 minutes'
      )
      and not exists (
        select 1 from public.appointment_occupancy occupancy
        where occupancy.professional_id = eligible.professional_id
          and occupancy.occupied && tstzrange(
            (select starts_at from walk_ids where label = 'day-2'),
            (select starts_at from walk_ids where label = 'day-2') + interval '75 minutes',
            '[)'
          )
          and occupancy.appointment_id is distinct from appointment.id
      )
      order by eligible.effective_on, eligible.professional_id
      limit 1
    )
    from public.appointments appointment
    where appointment.id = (select appointment_id from walk_ids where label = 'day-2')
  ),
  'anyone available uses the established allocation rule'
);

select public._expect_error(
  '66666666-6666-4666-8666-666666666666',
  format(
    'select public.confirm_walk_in_booking(%L, %L, %L, %L, %L)',
    'accra', 'svc_mink_lash_extensions',
    (select person_id from walk_ids where label = 'ama'),
    (select starts_at from walk_ids where label = 'day-1'),
    '11111111-1111-4111-8111-111111111107'
  ),
  'that time is no longer available'
);

select public._expect(
  public._as(
    '55555555-5555-4555-8555-555555555555',
    format(
      'select (professional_name = %L and price_ghs = 200 and duration_minutes = 60 and currency = %L and status = %L and branch_name = (select name from public.branches where id = %L))::text from public.read_customer_appointment(%L)',
      'Ama', 'GHS', 'confirmed', 'accra',
      (select appointment_id from walk_ids where label = 'day-1')
    )
  ) = 'true',
  'confirmation values come from the saved appointment'
);

select public._expect(
  public._as(
    '66666666-6666-4666-8666-666666666666',
    format(
      'select count(*)::text from public.read_customer_appointment(%L)',
      (select appointment_id from walk_ids where label = 'day-1')
    )
  ) = '0',
  'another customer cannot read the appointment'
);

select public._expect_error(
  '33333333-3333-4333-8333-333333333333',
  'select public.list_studio_appointments(''accra'')',
  'not authorized'
);

select public._expect(
  public._as(
    '22222222-2222-4222-8222-222222222222',
    format(
      'select count(*)::text from public.list_studio_appointments(%L) where id = %L',
      'accra',
      (select appointment_id from walk_ids where label = 'day-1')
    )
  ) = '1'
  and public._as(
    '11111111-1111-4111-8111-111111111111',
    format(
      'select count(*)::text from public.list_studio_appointments(%L) where id = %L',
      'accra',
      (select appointment_id from walk_ids where label = 'day-1')
    )
  ) = '1',
  'the assigned manager and the owner can read the studio appointment'
);

select public._expect(
  public._as(
    '22222222-2222-4222-8222-222222222222',
    format(
      'select (customer_name = %L and customer_phone = %L)::text from public.list_studio_appointments(%L) where id = %L',
      'Ama Mensah',
      '+233241234567',
      'accra',
      (select appointment_id from walk_ids where label = 'day-1')
    )
  ) = 'true',
  'the assigned manager sees the customer name and phone'
);

do $$
declare
  created uuid := pg_catalog.gen_random_uuid();
  moment timestamptz := (select starts_at from walk_ids where label = 'day-3');
  person uuid := (select person_id from walk_ids where label = 'kojo');
begin
  perform private.allow_booking_write();
  insert into public.appointments (
    id, customer_id, visit_type, branch_id, professional_id, allocation, starts_at, ends_at, status
  ) values (
    created, '66666666-6666-4666-8666-666666666666', 'home', 'accra', person, 'selected',
    moment, moment + interval '75 minutes', 'pending_approval'
  );
  insert into public.appointment_services (
    appointment_id, service_id, service_name, price_ghs, currency, duration_minutes, buffer_minutes
  ) values (
    created, 'svc_mink_lash_extensions', 'Mink lash extensions', 200, 'GHS', 60, 15
  );
  insert into public.appointment_payments (appointment_id, state)
  values (created, 'not_required');
  insert into public.appointment_home_visits (appointment_id, address, landmark)
  values (created, '12 Test Street', 'Near the market');
  update walk_ids set appointment_id = created where label = 'day-3';
end $$;

select public._expect(
  (
    select appointment.status = 'pending_approval'
      and not exists (
        select 1 from public.appointment_occupancy occupancy
        where occupancy.appointment_id = appointment.id
      )
    from public.appointments appointment
    where appointment.id = (select appointment_id from walk_ids where label = 'day-3')
  ),
  'a pending home request still does not reserve time'
);

insert into walk_ids (label, appointment_id)
values (
  'walk-over-pending',
  public._as(
    '55555555-5555-4555-8555-555555555555',
    format(
      'select public.confirm_walk_in_booking(%L, %L, %L, %L, %L)::text',
      'accra', 'svc_mink_lash_extensions',
      (select person_id from walk_ids where label = 'kojo'),
      (select starts_at from walk_ids where label = 'day-3'),
      '11111111-1111-4111-8111-111111111108'
    )
  )::uuid
);

select public._expect(
  (select status = 'confirmed' from public.appointments where id = (select appointment_id from walk_ids where label = 'walk-over-pending')),
  'a pending home request does not block the same walk-in time'
);

select public._expect_error(
  '55555555-5555-4555-8555-555555555555',
  format(
    'select public.create_walk_in_hold(%L, %L, %L, %L)',
    'accra', 'svc_mink_lash_extensions',
    (select person_id from walk_ids where label = 'kojo'),
    (select starts_at from walk_ids where label = 'day-4')
  ),
  'permission denied for function create_walk_in_hold'
);

select public._expect_error(
  '88888888-8888-4888-8888-888888888888',
  'select public.confirm_walk_in(''11111111-1111-4111-8111-111111111111'')',
  'permission denied for function confirm_walk_in'
);

create or replace function public._confirmation_probe()
returns trigger language plpgsql as $$
begin
  if new.action = 'walk_in_confirmed' then
    raise exception 'confirmation rollback probe';
  end if;
  return new;
end $$;

create trigger confirmation_rollback_probe
  before insert on public.appointment_events
  for each row execute function public._confirmation_probe();

select public._expect_error(
  '55555555-5555-4555-8555-555555555555',
  format(
    'select public.confirm_walk_in_booking(%L, %L, %L, %L, %L)',
    'accra', 'svc_mink_lash_extensions',
    (select person_id from walk_ids where label = 'kojo'),
    (select starts_at from walk_ids where label = 'day-5'),
    '11111111-1111-4111-8111-111111111109'
  ),
  'confirmation rollback probe'
);

drop trigger confirmation_rollback_probe on public.appointment_events;
drop function public._confirmation_probe();

select public._expect(
  not exists (
    select 1 from public.appointments
    where starts_at = (select starts_at from walk_ids where label = 'day-5')
  )
  and not exists (
    select 1 from public.booking_submission_keys
    where idempotency_key = '11111111-1111-4111-8111-111111111109'
  )
  and not exists (
    select 1 from public.appointment_occupancy occupancy
    join public.appointments appointment on appointment.id = occupancy.appointment_id
    where appointment.starts_at = (select starts_at from walk_ids where label = 'day-5')
  ),
  'a failed confirmation does not leave a hold'
);

update walk_ids
set appointment_id = public._as(
  '66666666-6666-4666-8666-666666666666',
  format(
    'select public.confirm_walk_in_booking(%L, %L, %L, %L, %L)::text',
    'accra', 'svc_mink_lash_extensions',
    (select person_id from walk_ids where label = 'ama'),
    (select starts_at from walk_ids where label = 'day-4'),
    '11111111-1111-4111-8111-111111111105'
  )
)::uuid
where label = 'day-4';

select public._expect(
  (select appointment_id from walk_ids where label = 'day-4')
    is distinct from (select appointment_id from walk_ids where label = 'day-1')
  and (select customer_id = '66666666-6666-4666-8666-666666666666'
       from public.appointments where id = (select appointment_id from walk_ids where label = 'day-4'))
  and (select customer_id = '55555555-5555-4555-8555-555555555555'
       from public.appointments where id = (select appointment_id from walk_ids where label = 'day-1')),
  'an idempotency key belongs to one customer'
);

do $$
begin
  update public.branch_services
  set price_ghs = 0
  where branch_id = 'accra' and service_id = 'svc_mink_lash_extensions';
  raise exception 'a zero price was stored';
exception
  when check_violation then
    null;
end $$;

create table if not exists public.race_gate (
  step text primary key
);

create table public.walk_in_race (
  label text primary key,
  appointment_id uuid,
  person_id uuid,
  starts_at timestamptz,
  idempotency_key text
);

grant select on public.walk_in_race, public.race_gate to authenticated;

insert into public.walk_in_race (label, person_id, starts_at, idempotency_key)
values
  (
    'slot-a',
    (select person_id from walk_ids where label = 'ama'),
    (select starts_at from walk_ids where label = 'day-6'),
    '11111111-1111-4111-8111-11111111110a'
  ),
  (
    'slot-b',
    (select person_id from walk_ids where label = 'ama'),
    (select starts_at from walk_ids where label = 'day-6'),
    '11111111-1111-4111-8111-11111111110b'
  ),
  (
    'dup-a',
    (select person_id from walk_ids where label = 'kojo'),
    (select starts_at from walk_ids where label = 'day-7'),
    '11111111-1111-4111-8111-11111111110c'
  );

select 'walk-in booking sql tests passed';
