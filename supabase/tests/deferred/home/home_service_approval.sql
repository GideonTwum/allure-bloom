-- DEFERRED HOME-SERVICE SUITE.
-- Not part of the walk-in launch run.
-- These scenarios remain for the later home workflow.
-- The walk-in migration 20261116140000_close_home_request_api.sql revokes API execution of create_home_request.

-- Home-request approval rules.
-- Run on a throwaway database after 20261111144820_home_service_approval_reservation.sql.

insert into auth.users (id, email)
values
  ('11111111-1111-4111-8111-111111111111', 'owner@allure.test'),
  ('22222222-2222-4222-8222-222222222222', 'accra.manager@allure.test'),
  ('33333333-3333-4333-8333-333333333333', 'kumasi.manager@allure.test'),
  ('55555555-5555-4555-8555-555555555555', 'ama.customer@allure.test'),
  ('66666666-6666-4666-8666-666666666666', 'kojo.customer@allure.test'),
  ('77777777-7777-4777-8777-777777777777', 'yaa.customer@allure.test');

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

create table home_ids (
  label text primary key,
  person_id uuid,
  appointment_id uuid,
  transfer_id uuid,
  work_date date,
  starts_at timestamptz
);

insert into home_ids (label, work_date, starts_at)
select 'visit', day::date, (day::date + time '10:00') at time zone 'Africa/Accra'
from generate_series(private.ghana_today() + 2, private.ghana_today() + 14, interval '1 day') day
where pg_catalog.date_part('isodow', day::date) <> 7
order by day
limit 1;

insert into home_ids (label, person_id)
values
  ('ama', public._as('11111111-1111-4111-8111-111111111111', $$select public.admin_create_professional('Ama Mensah', 'Ama', null, null, 'accra', true, true)::text$$)::uuid),
  ('kojo', public._as('11111111-1111-4111-8111-111111111111', $$select public.admin_create_professional('Kojo Mensah', 'Kojo', null, null, 'accra', true, true)::text$$)::uuid),
  ('esi', public._as('11111111-1111-4111-8111-111111111111', $$select public.admin_create_professional('Esi Mensah', 'Esi', null, null, 'accra', true, true)::text$$)::uuid),
  ('adwoa', public._as('11111111-1111-4111-8111-111111111111', $$select public.admin_create_professional('Adwoa Mensah', 'Adwoa', null, null, 'accra', true, true)::text$$)::uuid);

select public._as('11111111-1111-4111-8111-111111111111', format(
  'select public.admin_add_professional_qualification(%L, %L)::text',
  person_id, 'svc_mink_lash_extensions'))
from home_ids where label in ('ama', 'kojo', 'esi', 'adwoa');

select public._as('11111111-1111-4111-8111-111111111111', format(
  'select public.admin_save_weekly_schedule(%L, 7, %L, %L::jsonb, 0)::text',
  person_id, 'complete', public._hours(7)::text))
from home_ids where label in ('ama', 'kojo', 'esi', 'adwoa');

insert into home_ids (label, appointment_id)
values (
  'pending-a',
  public._as('55555555-5555-4555-8555-555555555555', format(
    'select public.create_home_request(%L, %L, %L, %L, %L, %L, null, null)::text',
    'accra', 'svc_mink_lash_extensions',
    (select person_id from home_ids where label = 'ama'),
    (select starts_at from home_ids where label = 'visit'),
    '12 Independence Avenue', 'Near the junction'
  ))::uuid
);

select public._expect(
  (select status = 'pending_approval' and allocation = 'selected'
     and professional_id = (select person_id from home_ids where label = 'ama')
   from public.appointments where id = (select appointment_id from home_ids where label = 'pending-a'))
  and not exists (
    select 1 from public.appointment_occupancy
    where appointment_id = (select appointment_id from home_ids where label = 'pending-a')
  )
  and (select state = 'not_required' and approved_at is null
       from public.appointment_payments
       where appointment_id = (select appointment_id from home_ids where label = 'pending-a'))
  and exists (
    select 1 from public.appointment_events
    where appointment_id = (select appointment_id from home_ids where label = 'pending-a')
      and action = 'home_requested'
  ),
  'a pending request stores the preference and does not occupy time'
);

insert into home_ids (label, appointment_id)
values (
  'pending-b',
  public._as('66666666-6666-4666-8666-666666666666', format(
    'select public.create_home_request(%L, %L, %L, %L, %L, %L, null, null)::text',
    'accra', 'svc_mink_lash_extensions',
    (select person_id from home_ids where label = 'ama'),
    (select starts_at from home_ids where label = 'visit'),
    '8 Oxford Street', 'By the taxi rank'
  ))::uuid
);

select public._expect(
  (select count(*) = 2 from public.appointments
   where professional_id = (select person_id from home_ids where label = 'ama')
     and starts_at = (select starts_at from home_ids where label = 'visit')
     and status = 'pending_approval')
  and not exists (
    select 1 from public.appointment_occupancy
    where professional_id = (select person_id from home_ids where label = 'ama')
      and occupied && tstzrange(
        (select starts_at from home_ids where label = 'visit'),
        (select starts_at from home_ids where label = 'visit') + interval '75 minutes',
        '[)'
      )
  ),
  'two pending requests can ask for the same time'
);

insert into home_ids (label, appointment_id)
values (
  'walk-in',
  private.reserve_booking(
    '77777777-7777-4777-8777-777777777777',
    'accra',
    'svc_mink_lash_extensions',
    (select person_id from home_ids where label = 'ama'),
    (select starts_at from home_ids where label = 'visit'),
    'walk-in', null, null, null, null
  )
);

select public._expect(
  (select status = 'held' from public.appointments where id = (select appointment_id from home_ids where label = 'walk-in'))
  and exists (
    select 1 from public.appointment_occupancy
    where appointment_id = (select appointment_id from home_ids where label = 'walk-in')
  ),
  'a pending home request does not block a walk-in'
);

insert into home_ids (label, appointment_id)
values (
  'approved',
  public._as('55555555-5555-4555-8555-555555555555', format(
    'select public.create_home_request(%L, %L, %L, %L, %L, %L, null, null)::text',
    'accra', 'svc_mink_lash_extensions',
    (select person_id from home_ids where label = 'kojo'),
    (select starts_at from home_ids where label = 'visit') + interval '4 hours',
    '4 Ring Road', 'Opposite the park'
  ))::uuid
);

select public._as('22222222-2222-4222-8222-222222222222', format(
  'select public.approve_home_appointment(%L)::text',
  (select appointment_id from home_ids where label = 'approved')
));

select public._expect(
  (select status = 'awaiting_payment' and professional_id = (select person_id from home_ids where label = 'kojo')
   from public.appointments where id = (select appointment_id from home_ids where label = 'approved'))
  and (select state = 'awaiting'
     and approved_at is not null
     and expires_at = approved_at + interval '30 minutes'
   from public.appointment_payments payment
   join public.appointment_occupancy occupancy on occupancy.appointment_id = payment.appointment_id
   where payment.appointment_id = (select appointment_id from home_ids where label = 'approved'))
  and (select payment_hold_minutes = 30 from public.booking_policies where visit_type = 'home'),
  'approval reserves the professional for 30 minutes and does not confirm'
);

select public._expect_error(
  '11111111-1111-4111-8111-111111111111',
  format('select public.approve_home_appointment(%L)', (select appointment_id from home_ids where label = 'pending-a')),
  'that time is no longer available'
);

select public._expect(
  (select status = 'pending_approval' from public.appointments where id = (select appointment_id from home_ids where label = 'pending-a'))
  and not exists (
    select 1 from public.appointment_occupancy
    where appointment_id = (select appointment_id from home_ids where label = 'pending-a')
  ),
  'a failed approval leaves the request pending'
);

select public._as('11111111-1111-4111-8111-111111111111', format(
  'select public.admin_set_professional_listed(%L, false)::text',
  (select person_id from home_ids where label = 'adwoa')
));
select public._as('11111111-1111-4111-8111-111111111111', format(
  'select public.admin_set_professional_listed(%L, false)::text',
  (select person_id from home_ids where label = 'esi')
));

insert into home_ids (label, appointment_id)
values (
  'anyone',
  public._as('55555555-5555-4555-8555-555555555555', format(
    'select public.create_home_request(%L, %L, null, %L, %L, %L, null, null)::text',
    'accra', 'svc_mink_lash_extensions',
    (select starts_at from home_ids where label = 'visit') + interval '2 hours',
    '1 Castle Road', 'Near the market'
  ))::uuid
);

select public._expect(
  (select professional_id is null and allocation = 'anyone' and status = 'pending_approval'
   from public.appointments where id = (select appointment_id from home_ids where label = 'anyone')),
  'anyone available keeps the preference unset until approval'
);

select public._as('11111111-1111-4111-8111-111111111111', format(
  'select public.approve_home_appointment(%L)::text',
  (select appointment_id from home_ids where label = 'anyone')
));

select public._expect(
  (select professional_id = (
      select eligible.professional_id
      from private.booking_candidates('accra', 'svc_mink_lash_extensions', null) eligible
      where private.booking_time_fits(
        eligible.professional_id,
        (select starts_at from home_ids where label = 'visit') + interval '2 hours',
        (select starts_at from home_ids where label = 'visit') + interval '2 hours' + interval '75 minutes'
      )
      order by eligible.effective_on, eligible.professional_id
      limit 1
    )
    and allocation = 'anyone'
    and status = 'awaiting_payment'
   from public.appointments where id = (select appointment_id from home_ids where label = 'anyone')),
  'approval applies the deterministic anyone-available rule'
);

select public._as('11111111-1111-4111-8111-111111111111', format(
  'select public.admin_set_professional_listed(%L, true)::text',
  (select person_id from home_ids where label = 'adwoa')
));
select public._as('11111111-1111-4111-8111-111111111111', format(
  'select public.admin_set_professional_listed(%L, true)::text',
  (select person_id from home_ids where label = 'esi')
));

select private.release_expired_booking_holds();

select public._expect(
  (select count(*) = 2 from public.appointments
   where id in (
     (select appointment_id from home_ids where label = 'pending-a'),
     (select appointment_id from home_ids where label = 'pending-b')
   )
   and status = 'pending_approval'),
  'pending requests survive the payment-hold sweep'
);

insert into home_ids (label, appointment_id)
values (
  'expiring',
  public._as('66666666-6666-4666-8666-666666666666', format(
    'select public.create_home_request(%L, %L, %L, %L, %L, %L, null, null)::text',
    'accra', 'svc_mink_lash_extensions',
    (select person_id from home_ids where label = 'ama'),
    (select starts_at from home_ids where label = 'visit') + interval '4 hours',
    '9 High Street', 'Beside the bank'
  ))::uuid
);

select public._as('11111111-1111-4111-8111-111111111111', format(
  'select public.approve_home_appointment(%L)::text',
  (select appointment_id from home_ids where label = 'expiring')
));

do $$
begin
  perform private.allow_booking_write();
  update public.appointment_occupancy
  set expires_at = pg_catalog.clock_timestamp() - interval '1 minute'
  where appointment_id = (select appointment_id from home_ids where label = 'expiring');
end
$$;

select private.release_expired_booking_holds();
select private.release_expired_booking_holds();

select public._expect(
  (select status = 'expired' from public.appointments where id = (select appointment_id from home_ids where label = 'expiring'))
  and not exists (
    select 1 from public.appointment_occupancy
    where appointment_id = (select appointment_id from home_ids where label = 'expiring')
  )
  and (select state = 'not_required' and approved_at is null
       from public.appointment_payments
       where appointment_id = (select appointment_id from home_ids where label = 'expiring'))
  and (select count(*) = 1 from public.appointment_events
       where appointment_id = (select appointment_id from home_ids where label = 'expiring')
         and action = 'booking_expired'),
  'an approved unpaid request expires once and releases the professional'
);

do $$
begin
  perform private.confirm_home_payment_from_provider(
    (select appointment_id from home_ids where label = 'expiring'),
    'phase-3c-test',
    'expired-event'
  );
  raise exception 'an expired hold was confirmed';
exception
  when others then
    if sqlerrm is distinct from 'an expired payment hold cannot be confirmed' then
      raise;
    end if;
end
$$;

select public._expect(
  (select status = 'expired' from public.appointments where id = (select appointment_id from home_ids where label = 'expiring')),
  'payment verification cannot revive an expired hold'
);

select private.confirm_home_payment_from_provider(
  (select appointment_id from home_ids where label = 'approved'),
  'phase-3c-test',
  'home-approval-suite'
);

select private.confirm_home_payment_from_provider(
  (select appointment_id from home_ids where label = 'approved'),
  'phase-3c-test',
  'home-approval-suite'
);

select public._expect(
  (select status = 'confirmed' and (
      select count(*) = 1 from public.appointment_events event
      where event.appointment_id = appointment.id and event.action = 'home_payment_recorded'
    )
   from public.appointments appointment
   where appointment.id = (select appointment_id from home_ids where label = 'approved'))
  and exists (
    select 1 from public.appointment_occupancy
    where appointment_id = (select appointment_id from home_ids where label = 'approved')
      and expires_at is null
  ),
  'the same provider event confirms once and keeps the occupancy'
);

select public._as('66666666-6666-4666-8666-666666666666', format(
  'select public.cancel_my_appointment(%L)::text',
  (select appointment_id from home_ids where label = 'pending-b')
));

select public._as('11111111-1111-4111-8111-111111111111', format(
  'select public.reject_home_appointment(%L)::text',
  (select appointment_id from home_ids where label = 'pending-a')
));

select public._expect(
  (select status = 'cancelled' from public.appointments where id = (select appointment_id from home_ids where label = 'pending-b'))
  and (select status = 'rejected' from public.appointments where id = (select appointment_id from home_ids where label = 'pending-a'))
  and not exists (
    select 1 from public.appointment_occupancy
    where appointment_id in (
      (select appointment_id from home_ids where label = 'pending-a'),
      (select appointment_id from home_ids where label = 'pending-b')
    )
  ),
  'cancellation and rejection leave no occupancy'
);

select public._expect_error(
  '33333333-3333-4333-8333-333333333333',
  format('select public.approve_home_appointment(%L)', (select appointment_id from home_ids where label = 'anyone')),
  'not authorized'
);

select public._expect_error(
  '55555555-5555-4555-8555-555555555555',
  format('select public.record_home_payment_verified(%L)', (select appointment_id from home_ids where label = 'approved')),
  'permission denied for function record_home_payment_verified'
);

select public._expect_error(
  '55555555-5555-4555-8555-555555555555',
  format(
    'select private.confirm_home_payment_from_provider(%L, %L, %L)',
    (select appointment_id from home_ids where label = 'approved'),
    'phase-3c-test',
    'customer-event'
  ),
  'permission denied for schema private'
);

select public._expect(
  public._as(
    '66666666-6666-4666-8666-666666666666',
    format('select count(*)::text from public.appointment_home_visits where appointment_id = %L',
      (select appointment_id from home_ids where label = 'approved'))
  ) = '0'
  and public._as(
    '55555555-5555-4555-8555-555555555555',
    format('select count(*)::text from public.list_my_appointments() where id = %L',
      (select appointment_id from home_ids where label = 'approved'))
  ) = '1',
  'a customer cannot read another customer home request'
);

select public._expect_error(
  '77777777-7777-4777-8777-777777777777',
  format(
    'select public.confirm_walk_in(%L)',
    (select appointment_id from home_ids where label = 'walk-in')
  ),
  'permission denied for function confirm_walk_in'
);

do $$
begin
  perform set_config('request.jwt.claim.sub', '77777777-7777-4777-8777-777777777777', true);
  perform set_config(
    'request.jwt.claims',
    json_build_object('role', 'authenticated', 'sub', '77777777-7777-4777-8777-777777777777')::text,
    true
  );
  perform public.save_customer_profile('Yaa Mensah', '0201234567');
  perform public.confirm_walk_in((select appointment_id from home_ids where label = 'walk-in'));
end $$;

select public._expect(
  (select status = 'confirmed' from public.appointments where id = (select appointment_id from home_ids where label = 'walk-in'))
  and (select state = 'not_required' from public.appointment_payments
       where appointment_id = (select appointment_id from home_ids where label = 'walk-in'))
  and (select expires_at is null from public.appointment_occupancy
       where appointment_id = (select appointment_id from home_ids where label = 'walk-in')),
  'walk-in confirmation is unchanged'
);

insert into home_ids (label, appointment_id)
values (
  'esi-request',
  public._as('55555555-5555-4555-8555-555555555555', format(
    'select public.create_home_request(%L, %L, %L, %L, %L, %L, null, null)::text',
    'accra', 'svc_mink_lash_extensions',
    (select person_id from home_ids where label = 'esi'),
    (select starts_at from home_ids where label = 'visit') + interval '1 hour',
    '2 Harbor Road', 'Near the lighthouse'
  ))::uuid
);

update home_ids
set transfer_id = public._as('11111111-1111-4111-8111-111111111111', format(
  'select public.admin_create_professional_transfer(%L, %L, %L)::text',
  (select person_id from home_ids where label = 'esi'),
  'kumasi', private.ghana_today()
))::uuid
where label = 'esi';

select public._as('11111111-1111-4111-8111-111111111111', format(
  'select public.admin_submit_professional_transfer(%L, 1)::text',
  (select transfer_id from home_ids where label = 'esi')));

select public._as('11111111-1111-4111-8111-111111111111', format(
  'select public.admin_save_transfer_schedule(%L, 7, %L, %L::jsonb, 0)::text',
  (select transfer_id from home_ids where label = 'esi'),
  'complete', public._hours(7)::text));

select public._as('11111111-1111-4111-8111-111111111111', format(
  'select public.admin_approve_professional_transfer(%L, %s)::text',
  (select transfer_id from home_ids where label = 'esi'),
  (select revision from public.professional_transfers where id = (select transfer_id from home_ids where label = 'esi'))
));

select public._as('11111111-1111-4111-8111-111111111111', format(
  'select public.admin_activate_professional_transfer(%L, %s)::text',
  (select transfer_id from home_ids where label = 'esi'),
  (select revision from public.professional_transfers where id = (select transfer_id from home_ids where label = 'esi'))
));

select public._expect_error(
  '11111111-1111-4111-8111-111111111111',
  format('select public.approve_home_appointment(%L)', (select appointment_id from home_ids where label = 'esi-request')),
  'that time is no longer available'
);

select public._expect(
  (select status = 'pending_approval' from public.appointments where id = (select appointment_id from home_ids where label = 'esi-request'))
  and not exists (
    select 1 from public.appointment_occupancy
    where appointment_id = (select appointment_id from home_ids where label = 'esi-request')
  )
  and (select branch_id = 'kumasi' and is_active
       from public.professional_branch_assignments
       where professional_id = (select person_id from home_ids where label = 'esi')
         and is_active),
  'a pending request does not block a transfer and cannot be approved afterwards'
);

insert into home_ids (label, appointment_id)
values (
  'adwoa-request',
  public._as('66666666-6666-4666-8666-666666666666', format(
    'select public.create_home_request(%L, %L, %L, %L, %L, %L, null, null)::text',
    'accra', 'svc_mink_lash_extensions',
    (select person_id from home_ids where label = 'adwoa'),
    (select starts_at from home_ids where label = 'visit') + interval '4 hours',
    '6 Chapel Street', 'Near the school'
  ))::uuid
);

select public._as('11111111-1111-4111-8111-111111111111', format(
  'select public.approve_home_appointment(%L)::text',
  (select appointment_id from home_ids where label = 'adwoa-request')
));

do $$
begin
  perform private.allow_booking_write();
  update public.appointment_occupancy
  set expires_at = pg_catalog.clock_timestamp() - interval '1 minute'
  where appointment_id = (select appointment_id from home_ids where label = 'adwoa-request');
end
$$;

select private.release_expired_booking_holds();

update home_ids
set transfer_id = public._as('11111111-1111-4111-8111-111111111111', format(
  'select public.admin_create_professional_transfer(%L, %L, %L)::text',
  (select person_id from home_ids where label = 'adwoa'),
  'kumasi', private.ghana_today()
))::uuid
where label = 'adwoa';

select public._as('11111111-1111-4111-8111-111111111111', format(
  'select public.admin_submit_professional_transfer(%L, 1)::text',
  (select transfer_id from home_ids where label = 'adwoa')));
select public._as('11111111-1111-4111-8111-111111111111', format(
  'select public.admin_save_transfer_schedule(%L, 7, %L, %L::jsonb, 0)::text',
  (select transfer_id from home_ids where label = 'adwoa'),
  'complete', public._hours(7)::text));
select public._as('11111111-1111-4111-8111-111111111111', format(
  'select public.admin_approve_professional_transfer(%L, %s)::text',
  (select transfer_id from home_ids where label = 'adwoa'),
  (select revision from public.professional_transfers where id = (select transfer_id from home_ids where label = 'adwoa'))
));
select public._as('11111111-1111-4111-8111-111111111111', format(
  'select public.admin_activate_professional_transfer(%L, %s)::text',
  (select transfer_id from home_ids where label = 'adwoa'),
  (select revision from public.professional_transfers where id = (select transfer_id from home_ids where label = 'adwoa'))
));

select public._expect(
  (select branch_id = 'kumasi' and is_active
   from public.professional_branch_assignments
   where professional_id = (select person_id from home_ids where label = 'adwoa')
     and is_active),
  'an expired home hold does not block transfer activation'
);

do $$
begin
  perform private.allow_booking_write();
  update public.appointments
  set status = 'confirmed'
  where id = (select appointment_id from home_ids where label = 'esi-request');
  raise exception 'a pending request was confirmed directly';
exception
  when others then
    if sqlerrm is distinct from 'that appointment cannot move to the requested status' then
      raise;
    end if;
end
$$;

insert into home_ids (label, appointment_id)
values (
  'rollback',
  public._as('55555555-5555-4555-8555-555555555555', format(
    'select public.create_home_request(%L, %L, %L, %L, %L, %L, null, null)::text',
    'accra', 'svc_mink_lash_extensions',
    (select person_id from home_ids where label = 'kojo'),
    (select starts_at from home_ids where label = 'visit') + interval '5 hours' + interval '15 minutes',
    '3 Station Road', 'Opposite the post office'
  ))::uuid
);

create or replace function public._boom()
returns trigger language plpgsql as $$
begin
  raise exception 'approval rollback probe';
end;
$$;

create trigger approval_probe before insert on public.appointment_events
for each row execute function public._boom();

select public._expect_error(
  '11111111-1111-4111-8111-111111111111',
  format('select public.approve_home_appointment(%L)', (select appointment_id from home_ids where label = 'rollback')),
  'approval rollback probe'
);

select public._expect(
  (select status = 'pending_approval' from public.appointments where id = (select appointment_id from home_ids where label = 'rollback'))
  and (select state = 'not_required' and approved_at is null
       from public.appointment_payments
       where appointment_id = (select appointment_id from home_ids where label = 'rollback'))
  and not exists (
    select 1 from public.appointment_occupancy
    where appointment_id = (select appointment_id from home_ids where label = 'rollback')
  ),
  'a failed approval rolls back the payment and occupancy changes'
);

drop trigger approval_probe on public.appointment_events;

create table home_race (
  label text primary key,
  person_id uuid,
  appointment_id uuid,
  transfer_id uuid,
  starts_at timestamptz
);

create table home_race_gate (
  step text primary key
);

insert into home_ids (label, person_id)
values
  ('nia', public._as('11111111-1111-4111-8111-111111111111', $$select public.admin_create_professional('Nia Boateng', 'Nia', null, null, 'accra', true, true)::text$$)::uuid),
  ('kofi', public._as('11111111-1111-4111-8111-111111111111', $$select public.admin_create_professional('Kofi Boateng', 'Kofi', null, null, 'accra', true, true)::text$$)::uuid),
  ('yaa', public._as('11111111-1111-4111-8111-111111111111', $$select public.admin_create_professional('Yaa Boateng', 'Yaa', null, null, 'accra', true, true)::text$$)::uuid),
  ('kwame', public._as('11111111-1111-4111-8111-111111111111', $$select public.admin_create_professional('Kwame Boateng', 'Kwame', null, null, 'accra', true, true)::text$$)::uuid);

select public._as('11111111-1111-4111-8111-111111111111', format(
  'select public.admin_add_professional_qualification(%L, %L)::text',
  person_id, 'svc_mink_lash_extensions'))
from home_ids where label in ('nia', 'kofi', 'yaa', 'kwame');

select public._as('11111111-1111-4111-8111-111111111111', format(
  'select public.admin_save_weekly_schedule(%L, 7, %L, %L::jsonb, 0)::text',
  person_id, 'complete', public._hours(7)::text))
from home_ids where label in ('nia', 'kofi', 'yaa', 'kwame');

insert into home_race (label, person_id, starts_at)
select 'slot', person_id, (day::date + time '10:00') at time zone 'Africa/Accra'
from home_ids
join generate_series(private.ghana_today() + 3, private.ghana_today() + 16, interval '1 day') day on true
where label = 'nia'
  and pg_catalog.date_part('isodow', day::date) <> 7
  and day::date <> (select work_date from home_ids where label = 'visit')
order by day
limit 1;

insert into home_race (label, person_id, appointment_id, starts_at)
values
  (
    'approve-a',
    (select person_id from home_race where label = 'slot'),
    public._as('55555555-5555-4555-8555-555555555555', format(
      'select public.create_home_request(%L, %L, %L, %L, %L, %L, null, null)::text',
      'accra', 'svc_mink_lash_extensions',
      (select person_id from home_ids where label = 'nia'),
      (select starts_at from home_race where label = 'slot'),
      '10 Race Street', 'Near the gate'
    ))::uuid,
    (select starts_at from home_race where label = 'slot')
  ),
  (
    'approve-b',
    (select person_id from home_race where label = 'slot'),
    public._as('66666666-6666-4666-8666-666666666666', format(
      'select public.create_home_request(%L, %L, %L, %L, %L, %L, null, null)::text',
      'accra', 'svc_mink_lash_extensions',
      (select person_id from home_ids where label = 'nia'),
      (select starts_at from home_race where label = 'slot'),
      '11 Race Street', 'Near the gate'
    ))::uuid,
    (select starts_at from home_race where label = 'slot')
  );

insert into home_race (label, person_id, starts_at, appointment_id)
select
  'transfer-block',
  person_id,
  (select starts_at from home_race where label = 'slot') + interval '2 hours',
  public._as('55555555-5555-4555-8555-555555555555', format(
    'select public.create_home_request(%L, %L, %L, %L, %L, %L, null, null)::text',
    'accra', 'svc_mink_lash_extensions', person_id,
    (select starts_at from home_race where label = 'slot') + interval '2 hours',
    '12 Race Street', 'Near the gate'
  ))::uuid
from home_ids where label = 'kofi';

update home_race
set transfer_id = public._as('11111111-1111-4111-8111-111111111111', format(
  'select public.admin_create_professional_transfer(%L, %L, %L)::text',
  (select person_id from home_ids where label = 'kofi'),
  'kumasi', private.ghana_today()
))::uuid
where label = 'transfer-block';

select public._as('11111111-1111-4111-8111-111111111111', format(
  'select public.admin_submit_professional_transfer(%L, 1)::text',
  (select transfer_id from home_race where label = 'transfer-block')));
select public._as('11111111-1111-4111-8111-111111111111', format(
  'select public.admin_save_transfer_schedule(%L, 7, %L, %L::jsonb, 0)::text',
  (select transfer_id from home_race where label = 'transfer-block'),
  'complete', public._hours(7)::text));
select public._as('11111111-1111-4111-8111-111111111111', format(
  'select public.admin_approve_professional_transfer(%L, %s)::text',
  (select transfer_id from home_race where label = 'transfer-block'),
  (select revision from public.professional_transfers where id = (select transfer_id from home_race where label = 'transfer-block'))
));

insert into home_race (label, person_id, starts_at, appointment_id)
select
  'transfer-first',
  person_id,
  (select starts_at from home_race where label = 'slot') + interval '2 hours',
  public._as('66666666-6666-4666-8666-666666666666', format(
    'select public.create_home_request(%L, %L, %L, %L, %L, %L, null, null)::text',
    'accra', 'svc_mink_lash_extensions', person_id,
    (select starts_at from home_race where label = 'slot') + interval '2 hours',
    '13 Race Street', 'Near the gate'
  ))::uuid
from home_ids where label = 'yaa';

update home_race
set transfer_id = public._as('11111111-1111-4111-8111-111111111111', format(
  'select public.admin_create_professional_transfer(%L, %L, %L)::text',
  (select person_id from home_ids where label = 'yaa'),
  'kumasi', private.ghana_today()
))::uuid
where label = 'transfer-first';

select public._as('11111111-1111-4111-8111-111111111111', format(
  'select public.admin_submit_professional_transfer(%L, 1)::text',
  (select transfer_id from home_race where label = 'transfer-first')));
select public._as('11111111-1111-4111-8111-111111111111', format(
  'select public.admin_save_transfer_schedule(%L, 7, %L, %L::jsonb, 0)::text',
  (select transfer_id from home_race where label = 'transfer-first'),
  'complete', public._hours(7)::text));
select public._as('11111111-1111-4111-8111-111111111111', format(
  'select public.admin_approve_professional_transfer(%L, %s)::text',
  (select transfer_id from home_race where label = 'transfer-first'),
  (select revision from public.professional_transfers where id = (select transfer_id from home_race where label = 'transfer-first'))
));

insert into home_race (label, person_id, starts_at, appointment_id)
select
  'payment',
  person_id,
  (select starts_at from home_race where label = 'slot') + interval '4 hours',
  public._as('77777777-7777-4777-8777-777777777777', format(
    'select public.create_home_request(%L, %L, %L, %L, %L, %L, null, null)::text',
    'accra', 'svc_mink_lash_extensions', person_id,
    (select starts_at from home_race where label = 'slot') + interval '4 hours',
    '14 Race Street', 'Near the gate'
  ))::uuid
from home_ids where label = 'kwame';

select public._as('11111111-1111-4111-8111-111111111111', format(
  'select public.approve_home_appointment(%L)::text',
  (select appointment_id from home_race where label = 'payment')
));

select 'home service approval sql tests passed';
