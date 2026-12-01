-- Walk-in customer reschedule foundation.
-- Run on a fresh disposable database after the approved migration sequence.
-- Do not apply 20261106110000_booking_foundation.sql.
-- Covers identity preservation, cutoffs, eligibility, idempotency, audit,
-- protect-trigger bypass rejection, and schedule-move authorization bounds.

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
select public._call(
  '11111111-1111-4111-8111-111111111111',
  $$select public.admin_save_offering('svc_mink_lash_extensions', 'kumasi', 210, 60, 15, true, true)$$
);

create table reschedule_ids (
  label text primary key,
  person_id uuid,
  appointment_id uuid,
  starts_at timestamptz
);

insert into reschedule_ids (label, starts_at)
select
  'slot-' || row_number() over (order by day, hour_offset)::text,
  ((day::date + time '10:00') + make_interval(hours => hour_offset)) at time zone 'Africa/Accra'
from generate_series(private.ghana_today() + 3, private.ghana_today() + 16, interval '1 day') day
cross join generate_series(0, 4, 2) hour_offset
where pg_catalog.date_part('isodow', day::date) <> 7
order by day, hour_offset
limit 10;

insert into reschedule_ids (label, person_id)
values
  ('ama', public._as('11111111-1111-4111-8111-111111111111', $$select public.admin_create_professional('Ama Mensah', 'Ama', null, null, 'accra', true, true)::text$$)::uuid),
  ('kojo', public._as('11111111-1111-4111-8111-111111111111', $$select public.admin_create_professional('Kojo Mensah', 'Kojo', null, null, 'accra', true, true)::text$$)::uuid),
  ('esi', public._as('11111111-1111-4111-8111-111111111111', $$select public.admin_create_professional('Esi Mensah', 'Esi', null, null, 'accra', true, true)::text$$)::uuid),
  ('yaw', public._as('11111111-1111-4111-8111-111111111111', $$select public.admin_create_professional('Yaw Mensah', 'Yaw', null, null, 'accra', true, false)::text$$)::uuid),
  ('kofi', public._as('11111111-1111-4111-8111-111111111111', $$select public.admin_create_professional('Kofi Asante', 'Kofi', null, null, 'kumasi', true, true)::text$$)::uuid),
  ('unqualified', public._as('11111111-1111-4111-8111-111111111111', $$select public.admin_create_professional('Unqualified Mensah', 'Una', null, null, 'accra', true, true)::text$$)::uuid);

select public._as('11111111-1111-4111-8111-111111111111', format(
  'select public.admin_add_professional_qualification(%L, %L)::text',
  person_id, 'svc_mink_lash_extensions'))
from reschedule_ids where label in ('ama', 'kojo', 'esi', 'yaw', 'kofi');

select public._as('11111111-1111-4111-8111-111111111111', format(
  'select public.admin_save_weekly_schedule(%L, 7, %L, %L::jsonb, 0)::text',
  person_id, 'complete', public._hours(7)::text))
from reschedule_ids where label in ('ama', 'kojo', 'esi', 'yaw', 'kofi', 'unqualified');

-- Book Ama at slot-1 for customer Ama.
update reschedule_ids
set appointment_id = public._as(
  '55555555-5555-4555-8555-555555555555',
  format(
    'select public.confirm_walk_in_booking(%L, %L, %L, %L, %L)::text',
    'accra', 'svc_mink_lash_extensions',
    (select person_id from reschedule_ids where label = 'ama'),
    (select starts_at from reschedule_ids where label = 'slot-1'),
    'aaaaaaaa-1111-4111-8111-111111111101'
  )
)::uuid
where label = 'slot-1';

-- 1/2/3/4: same-professional reschedule preserves UUID and replaces occupancy.
select public._expect(
  public._as(
    '55555555-5555-4555-8555-555555555555',
    format(
      'select public.reschedule_my_walk_in_appointment(%L, %L, %L, %L)::text',
      (select appointment_id from reschedule_ids where label = 'slot-1'),
      (select person_id from reschedule_ids where label = 'ama'),
      (select starts_at from reschedule_ids where label = 'slot-2'),
      'bbbbbbbb-2222-4222-8222-222222222201'
    )
  )::uuid = (select appointment_id from reschedule_ids where label = 'slot-1'),
  'same-professional reschedule returns the same appointment id'
);

select public._expect(
  (
    select appointment.starts_at = (select starts_at from reschedule_ids where label = 'slot-2')
      and appointment.ends_at = (select starts_at from reschedule_ids where label = 'slot-2') + interval '75 minutes'
      and appointment.professional_id = (select person_id from reschedule_ids where label = 'ama')
      and appointment.status = 'confirmed'
      and occupancy.expires_at is null
      and lower(occupancy.occupied) = appointment.starts_at
      and upper(occupancy.occupied) = appointment.ends_at
      and payment.state = 'not_required'
      and snapshot.price_ghs = 200
      and snapshot.duration_minutes = 60
      and snapshot.buffer_minutes = 15
    from public.appointments appointment
    join public.appointment_occupancy occupancy on occupancy.appointment_id = appointment.id
    join public.appointment_payments payment on payment.appointment_id = appointment.id
    join public.appointment_services snapshot on snapshot.appointment_id = appointment.id
    where appointment.id = (select appointment_id from reschedule_ids where label = 'slot-1')
  )
  and not exists (
    select 1 from public.appointment_occupancy
    where appointment_id = (select appointment_id from reschedule_ids where label = 'slot-1')
      and lower(occupied) = (select starts_at from reschedule_ids where label = 'slot-1')
  ),
  'occupancy and schedule move together; service and payment stay frozen'
);

-- 15: same-key idempotent replay
select public._expect(
  public._as(
    '55555555-5555-4555-8555-555555555555',
    format(
      'select public.reschedule_my_walk_in_appointment(%L, %L, %L, %L)::text',
      (select appointment_id from reschedule_ids where label = 'slot-1'),
      (select person_id from reschedule_ids where label = 'ama'),
      (select starts_at from reschedule_ids where label = 'slot-2'),
      'bbbbbbbb-2222-4222-8222-222222222201'
    )
  )::uuid = (select appointment_id from reschedule_ids where label = 'slot-1')
  and (
    select count(*) = 1 from public.appointment_events
    where appointment_id = (select appointment_id from reschedule_ids where label = 'slot-1')
      and action = 'walk_in_rescheduled'
  ),
  'same-key replay returns the appointment without a second audit event'
);

-- 16: same-key different payload
select public._expect_error(
  '55555555-5555-4555-8555-555555555555',
  format(
    'select public.reschedule_my_walk_in_appointment(%L, %L, %L, %L)',
    (select appointment_id from reschedule_ids where label = 'slot-1'),
    (select person_id from reschedule_ids where label = 'ama'),
    (select starts_at from reschedule_ids where label = 'slot-3'),
    'bbbbbbbb-2222-4222-8222-222222222201'
  ),
  'that submission does not match the original request'
);

-- 2: different-professional reschedule with a new key
select public._expect(
  public._as(
    '55555555-5555-4555-8555-555555555555',
    format(
      'select public.reschedule_my_walk_in_appointment(%L, %L, %L, %L)::text',
      (select appointment_id from reschedule_ids where label = 'slot-1'),
      (select person_id from reschedule_ids where label = 'kojo'),
      (select starts_at from reschedule_ids where label = 'slot-3'),
      'cccccccc-3333-4333-8333-333333333301'
    )
  )::uuid = (select appointment_id from reschedule_ids where label = 'slot-1'),
  'different-professional reschedule returns the same appointment id'
);

select public._expect(
  (
    select appointment.professional_id = (select person_id from reschedule_ids where label = 'kojo')
      and appointment.starts_at = (select starts_at from reschedule_ids where label = 'slot-3')
      and occupancy.professional_id = appointment.professional_id
      and lower(occupancy.occupied) = appointment.starts_at
    from public.appointments appointment
    join public.appointment_occupancy occupancy on occupancy.appointment_id = appointment.id
    where appointment.id = (select appointment_id from reschedule_ids where label = 'slot-1')
  ),
  'different-professional reschedule updates the professional and time'
);

-- 22: audit event correctness
select public._expect(
  (
    select
      event.actor_id = '55555555-5555-4555-8555-555555555555'
      and event.previous_state->>'professional_id' = (select person_id::text from reschedule_ids where label = 'ama')
      and event.new_state->>'professional_id' = (select person_id::text from reschedule_ids where label = 'kojo')
      and event.previous_state->>'starts_at' is not null
      and event.new_state->>'starts_at' is not null
      and event.previous_state->>'ends_at' is not null
      and event.new_state->>'ends_at' is not null
      and event.previous_state->>'branch_id' = 'accra'
      and event.new_state->>'branch_id' = 'accra'
      and event.created_at is not null
    from public.appointment_events event
    where event.appointment_id = (select appointment_id from reschedule_ids where label = 'slot-1')
      and event.action = 'walk_in_rescheduled'
    order by event.created_at desc
    limit 1
  ),
  'walk_in_rescheduled records actor, times, professionals, and studio'
);

-- Old-key replay after a later reschedule must not revert current schedule.
select public._expect(
  public._as(
    '55555555-5555-4555-8555-555555555555',
    format(
      'select public.reschedule_my_walk_in_appointment(%L, %L, %L, %L)::text',
      (select appointment_id from reschedule_ids where label = 'slot-1'),
      (select person_id from reschedule_ids where label = 'ama'),
      (select starts_at from reschedule_ids where label = 'slot-2'),
      'bbbbbbbb-2222-4222-8222-222222222201'
    )
  )::uuid = (select appointment_id from reschedule_ids where label = 'slot-1')
  and (
    select appointment.professional_id = (select person_id from reschedule_ids where label = 'kojo')
      and appointment.starts_at = (select starts_at from reschedule_ids where label = 'slot-3')
    from public.appointments appointment
    where appointment.id = (select appointment_id from reschedule_ids where label = 'slot-1')
  ),
  'replaying an older successful key does not revert a later reschedule'
);

-- Occupy slot-4 with Kojo customer booking so Ama cannot take it.
update reschedule_ids
set appointment_id = public._as(
  '66666666-6666-4666-8666-666666666666',
  format(
    'select public.confirm_walk_in_booking(%L, %L, %L, %L, %L)::text',
    'accra', 'svc_mink_lash_extensions',
    (select person_id from reschedule_ids where label = 'ama'),
    (select starts_at from reschedule_ids where label = 'slot-4'),
    'dddddddd-4444-4444-8444-444444444401'
  )
)::uuid
where label = 'slot-4';

-- 5/6: unavailable slot rejection leaves original intact
do $$
declare
  target uuid := (select appointment_id from reschedule_ids where label = 'slot-1');
  before_starts timestamptz;
  before_pro uuid;
  before_occ int;
begin
  select starts_at, professional_id into before_starts, before_pro
  from public.appointments where id = target;
  select count(*) into before_occ from public.appointment_occupancy where appointment_id = target;
  perform public._expect_error(
    '55555555-5555-4555-8555-555555555555',
    format(
      'select public.reschedule_my_walk_in_appointment(%L, %L, %L, %L)',
      target,
      (select person_id from reschedule_ids where label = 'ama'),
      (select starts_at from reschedule_ids where label = 'slot-4'),
      'eeeeeeee-5555-4555-8555-555555555501'
    ),
    'that time is no longer available'
  );
  perform public._expect(
    (select starts_at = before_starts and professional_id = before_pro from public.appointments where id = target)
    and (select count(*) = before_occ from public.appointment_occupancy where appointment_id = target)
    and (select lower(occupied) = before_starts from public.appointment_occupancy where appointment_id = target),
    'failed replacement leaves the original occupancy intact'
  );
end $$;

-- 7: unlisted professional
select public._expect_error(
  '55555555-5555-4555-8555-555555555555',
  format(
    'select public.reschedule_my_walk_in_appointment(%L, %L, %L, %L)',
    (select appointment_id from reschedule_ids where label = 'slot-1'),
    (select person_id from reschedule_ids where label = 'yaw'),
    (select starts_at from reschedule_ids where label = 'slot-5'),
    'ffffffff-6666-4666-8666-666666666601'
  ),
  'that professional cannot take this appointment'
);

-- 8: unqualified rejection
select public._expect_error(
  '55555555-5555-4555-8555-555555555555',
  format(
    'select public.reschedule_my_walk_in_appointment(%L, %L, %L, %L)',
    (select appointment_id from reschedule_ids where label = 'slot-1'),
    (select person_id from reschedule_ids where label = 'unqualified'),
    (select starts_at from reschedule_ids where label = 'slot-5'),
    'ffffffff-6666-4666-8666-666666666602'
  ),
  'that professional cannot take this appointment'
);

-- 9: leave / schedule rejection — put Esi on leave for slot-5 day
select public._as(
  '11111111-1111-4111-8111-111111111111',
  format(
    'select public.admin_add_schedule_exception(%L, %L, %L, null, null, null, null)::text',
    (select person_id from reschedule_ids where label = 'esi'),
    'additional_leave',
    (select private.accra_wall(starts_at)::date from reschedule_ids where label = 'slot-5')
  )
);

select public._expect_error(
  '55555555-5555-4555-8555-555555555555',
  format(
    'select public.reschedule_my_walk_in_appointment(%L, %L, %L, %L)',
    (select appointment_id from reschedule_ids where label = 'slot-1'),
    (select person_id from reschedule_ids where label = 'esi'),
    (select starts_at from reschedule_ids where label = 'slot-5'),
    'ffffffff-6666-4666-8666-666666666603'
  ),
  'that professional cannot take this appointment'
);

-- 14: cross-studio rejection (Kumasi professional against Accra appointment)
select public._expect_error(
  '55555555-5555-4555-8555-555555555555',
  format(
    'select public.reschedule_my_walk_in_appointment(%L, %L, %L, %L)',
    (select appointment_id from reschedule_ids where label = 'slot-1'),
    (select person_id from reschedule_ids where label = 'kofi'),
    (select starts_at from reschedule_ids where label = 'slot-5'),
    'ffffffff-6666-4666-8666-666666666604'
  ),
  'that professional cannot take this appointment'
);

-- 13: wrong customer
select public._expect_error(
  '66666666-6666-4666-8666-666666666666',
  format(
    'select public.reschedule_my_walk_in_appointment(%L, %L, %L, %L)',
    (select appointment_id from reschedule_ids where label = 'slot-1'),
    (select person_id from reschedule_ids where label = 'kojo'),
    (select starts_at from reschedule_ids where label = 'slot-5'),
    'ffffffff-6666-4666-8666-666666666605'
  ),
  'not authorized'
);

-- 11: replacement 24-hour lead time
select public._expect_error(
  '55555555-5555-4555-8555-555555555555',
  format(
    'select public.reschedule_my_walk_in_appointment(%L, %L, %L, %L)',
    (select appointment_id from reschedule_ids where label = 'slot-1'),
    (select person_id from reschedule_ids where label = 'kojo'),
    pg_catalog.clock_timestamp() + interval '2 hours',
    'ffffffff-6666-4666-8666-666666666606'
  ),
  'choose a time at least 24 hours ahead'
);

-- 10: original 12-hour cutoff — synthesize a soon appointment
do $$
declare
  created uuid := pg_catalog.gen_random_uuid();
  person uuid := (select person_id from reschedule_ids where label = 'kojo');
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
  insert into reschedule_ids (label, appointment_id, starts_at, person_id)
  values ('soon', created, moment, person);
end $$;

select public._expect_error(
  '55555555-5555-4555-8555-555555555555',
  format(
    'select public.reschedule_my_walk_in_appointment(%L, %L, %L, %L)',
    (select appointment_id from reschedule_ids where label = 'soon'),
    (select person_id from reschedule_ids where label = 'ama'),
    (select starts_at from reschedule_ids where label = 'slot-5'),
    'ffffffff-6666-4666-8666-666666666607'
  ),
  'rescheduling is no longer available'
);

-- 12: cancelled appointment rejection
select public._as(
  '66666666-6666-4666-8666-666666666666',
  format('select public.cancel_my_appointment(%L)::text', (select appointment_id from reschedule_ids where label = 'slot-4'))
);

select public._expect_error(
  '66666666-6666-4666-8666-666666666666',
  format(
    'select public.reschedule_my_walk_in_appointment(%L, %L, %L, %L)',
    (select appointment_id from reschedule_ids where label = 'slot-4'),
    (select person_id from reschedule_ids where label = 'ama'),
    (select starts_at from reschedule_ids where label = 'slot-5'),
    'ffffffff-6666-4666-8666-666666666608'
  ),
  'that appointment cannot move to the requested status'
);

-- 23: unauthorized direct schedule update rejection
do $$
declare
  target uuid := (select appointment_id from reschedule_ids where label = 'slot-1');
  got text := 'no error';
begin
  begin
    set local role authenticated;
    begin
      update public.appointments
      set starts_at = starts_at + interval '1 hour'
      where id = target;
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
  if got is distinct from 'appointment records cannot be changed directly'
    and got is distinct from 'permission denied for table appointments'
  then
    raise exception 'direct authenticated schedule update got %', got;
  end if;
end $$;

-- 24: unauthorized GUC bypass rejection (booking_write alone cannot move schedule)
do $$
declare
  target uuid := (select appointment_id from reschedule_ids where label = 'slot-1');
  got text := 'no error';
  before_starts timestamptz;
begin
  select starts_at into before_starts from public.appointments where id = target;
  begin
    perform private.allow_booking_write();
    update public.appointments
    set starts_at = starts_at + interval '1 hour',
        ends_at = ends_at + interval '1 hour'
    where id = target;
  exception
    when others then
      got := sqlerrm;
  end;
  perform public._expect(
    got = 'a booked appointment identity cannot be changed'
    and (select starts_at = before_starts from public.appointments where id = target),
    'booking_write without schedule-move token cannot change starts_at'
  );
end $$;

-- GUC set by session without matching appointment token still blocked
do $$
declare
  target uuid := (select appointment_id from reschedule_ids where label = 'slot-1');
  other uuid := (select appointment_id from reschedule_ids where label = 'soon');
  got text := 'no error';
begin
  begin
    perform private.allow_schedule_move(other);
    update public.appointments
    set starts_at = starts_at + interval '1 hour',
        ends_at = ends_at + interval '1 hour'
    where id = target;
  exception
    when others then
      got := sqlerrm;
  end;
  perform public._expect(
    got = 'a booked appointment identity cannot be changed',
    'schedule-move token for a different appointment cannot authorize this row'
  );
end $$;

-- Opposite-direction professional move (kojo -> ama) with a new key, before race seed.
select public._expect(
  public._as(
    '55555555-5555-4555-8555-555555555555',
    format(
      'select public.reschedule_my_walk_in_appointment(%L, %L, %L, %L)::text',
      (select appointment_id from reschedule_ids where label = 'slot-1'),
      (select person_id from reschedule_ids where label = 'ama'),
      (select starts_at from reschedule_ids where label = 'slot-6'),
      'cccccccc-3333-4333-8333-333333333302'
    )
  )::uuid = (select appointment_id from reschedule_ids where label = 'slot-1'),
  'opposite-direction professional reschedule returns the same appointment id'
);

select public._expect(
  (
    select appointment.professional_id = (select person_id from reschedule_ids where label = 'ama')
      and appointment.starts_at = (select starts_at from reschedule_ids where label = 'slot-6')
      and occupancy.professional_id = appointment.professional_id
      and lower(occupancy.occupied) = appointment.starts_at
    from public.appointments appointment
    join public.appointment_occupancy occupancy on occupancy.appointment_id = appointment.id
    where appointment.id = (select appointment_id from reschedule_ids where label = 'slot-1')
  ),
  'opposite-direction professional reschedule lands on ama at the replacement slot'
);

-- Race subject is already at slot-6 / ama after the opposite-direction move.

create table public.reschedule_race (
  label text primary key,
  appointment_id uuid,
  person_id uuid,
  starts_at timestamptz,
  idempotency_key text
);

insert into public.reschedule_race (label, appointment_id, person_id, starts_at, idempotency_key)
values
  (
    'move-target',
    (select appointment_id from reschedule_ids where label = 'slot-1'),
    (select person_id from reschedule_ids where label = 'ama'),
    (select starts_at from reschedule_ids where label = 'slot-6'),
    '99999999-aaaa-4aaa-8aaa-aaaaaaaaaa01'
  ),
  (
    'contested-slot',
    (select appointment_id from reschedule_ids where label = 'slot-1'),
    (select person_id from reschedule_ids where label = 'ama'),
    (select starts_at from reschedule_ids where label = 'slot-7'),
    '99999999-bbbb-4bbb-8bbb-bbbbbbbbbb01'
  ),
  (
    'cancel-vs-reschedule',
    (select appointment_id from reschedule_ids where label = 'slot-1'),
    (select person_id from reschedule_ids where label = 'ama'),
    (select starts_at from reschedule_ids where label = 'slot-9'),
    '99999999-dddd-4ddd-8ddd-dddddddddd01'
  ),
  (
    'same-key',
    (select appointment_id from reschedule_ids where label = 'slot-1'),
    (select person_id from reschedule_ids where label = 'ama'),
    (select starts_at from reschedule_ids where label = 'slot-10'),
    '99999999-eeee-4eee-8eee-eeeeeeeeee01'
  );

select public._expect(
  to_regprocedure('public.reschedule_my_walk_in_appointment(uuid, uuid, timestamptz, text)') is not null
  and has_function_privilege('authenticated', 'public.reschedule_my_walk_in_appointment(uuid, uuid, timestamptz, text)', 'execute')
  and not has_function_privilege('anon', 'public.reschedule_my_walk_in_appointment(uuid, uuid, timestamptz, text)', 'execute'),
  'reschedule RPC exists and is authenticated-only'
);
