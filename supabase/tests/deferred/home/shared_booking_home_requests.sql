-- DEFERRED HOME-SERVICE SUITE.
-- Preserved from supabase/tests/professional_booking.sql.
-- Not part of the walk-in launch run.
-- These statements call create_home_request as authenticated.
-- That API execute privilege is revoked by 20261116140000_close_home_request_api.sql.
-- Run them only after the home workflow grants that privilege again,
-- on a disposable database that already has the professionals, bookable
-- offering, and visit row this block originally followed.

insert into booking_ids (label, appointment_id)
values (
  'home',
  public._as(
    '55555555-5555-4555-8555-555555555555',
    format(
      'select public.create_home_request(%L, %L, %L, %L, %L, %L, null, null)::text',
      'accra', 'svc_mink_lash_extensions',
      (
        select person_id from booking_ids
        where label in ('ama', 'kojo', 'yaw')
          and person_id is distinct from (
            select professional_id from public.appointments
            where id = (select appointment_id from booking_ids where label = 'visit')
          )
          and person_id is distinct from (
            select person_id from booking_ids where label = 'other'
          )
        limit 1
      ),
      (select starts_at from booking_ids where label = 'visit') + interval '3 hours',
      '12 Independence Avenue', 'Near the junction'
    )
  )::uuid
);

select public._expect(
  (select status = 'pending_approval' and allocation = 'selected'
   from public.appointments where id = (select appointment_id from booking_ids where label = 'home'))
  and not exists (
    select 1 from public.appointment_occupancy
    where appointment_id = (select appointment_id from booking_ids where label = 'home')
  )
  and (select state = 'not_required' and approved_at is null
       from public.appointment_payments
       where appointment_id = (select appointment_id from booking_ids where label = 'home')),
  'a home request waits without reserving a professional'
);

select public._as(
  '11111111-1111-4111-8111-111111111111',
  format('select public.approve_home_appointment(%L)::text', (select appointment_id from booking_ids where label = 'home'))
);

select public._expect(
  (select status = 'awaiting_payment' from public.appointments where id = (select appointment_id from booking_ids where label = 'home'))
  and (select state = 'awaiting' from public.appointment_payments where appointment_id = (select appointment_id from booking_ids where label = 'home')),
  'home approval waits for payment and does not confirm'
);

select public._expect_error(
  '11111111-1111-4111-8111-111111111111',
  format('select public.record_home_payment_verified(%L)', (select appointment_id from booking_ids where label = 'home')),
  'permission denied for function record_home_payment_verified'
);

select private.confirm_home_payment_from_provider(
  (select appointment_id from booking_ids where label = 'home'),
  'phase-3c-test',
  'booking-suite-home-payment'
);

select public._expect(
  (select status = 'confirmed' from public.appointments where id = (select appointment_id from booking_ids where label = 'home'))
  and (select state = 'verified' and provider = 'phase-3c-test'
       from public.appointment_payments where appointment_id = (select appointment_id from booking_ids where label = 'home')),
  'home confirmation follows a trusted provider event'
);

select public._expect(
  public._as(
    '55555555-5555-4555-8555-555555555555',
    format('select count(*)::text from public.list_my_appointments() where id = %L', (select appointment_id from booking_ids where label = 'home'))
  ) = '1'
  and public._as(
    '66666666-6666-4666-8666-666666666666',
    format('select count(*)::text from public.appointment_home_visits where appointment_id = %L', (select appointment_id from booking_ids where label = 'home'))
  ) = '0',
  'the customer can see the home request and another customer cannot read its address'
);

select public._as('11111111-1111-4111-8111-111111111111', format(
  'select public.admin_add_professional_qualification(%L, %L)::text',
  (select person_id from booking_ids where label = 'efi'), 'svc_mink_lash_extensions'
));

insert into booking_ids (label, appointment_id)
values (
  'rejected',
  public._as(
    '55555555-5555-4555-8555-555555555555',
    format(
      'select public.create_home_request(%L, %L, %L, %L, %L, %L, null, null)::text',
      'accra', 'svc_mink_lash_extensions',
      (select person_id from booking_ids where label = 'efi'),
      (select starts_at from booking_ids where label = 'visit') + interval '4 hours',
      '4 Ring Road', 'Opposite the park'
    )
  )::uuid
);

select public._as(
  '11111111-1111-4111-8111-111111111111',
  format('select public.reject_home_appointment(%L)::text', (select appointment_id from booking_ids where label = 'rejected'))
);

select public._expect(
  (select status = 'rejected' and not exists (
    select 1 from public.appointment_occupancy occupancy
    where occupancy.appointment_id = appointment.id
  ) from public.appointments appointment
   where id = (select appointment_id from booking_ids where label = 'rejected')),
  'rejecting a home request releases the professional'
);
