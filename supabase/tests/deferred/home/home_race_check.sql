-- DEFERRED HOME-SERVICE SUITE.
-- Not part of the walk-in launch run.
-- These scenarios remain for the later home workflow.
-- The walk-in migration 20261116140000_close_home_request_api.sql revokes API execution of create_home_request.

select public._expect(
  (select count(*) = 1
   from public.appointments appointment
   join public.home_race race on race.appointment_id = appointment.id
   where race.label in ('approve-a', 'approve-b')
     and appointment.status = 'awaiting_payment')
  and (select count(*) = 1
   from public.appointments appointment
   join public.home_race race on race.appointment_id = appointment.id
   where race.label in ('approve-a', 'approve-b')
     and appointment.status = 'pending_approval')
  and (select count(*) = 1
   from public.appointment_occupancy occupancy
   where occupancy.professional_id = (select person_id from public.home_race where label = 'slot')
     and occupancy.occupied && tstzrange(
       (select starts_at from public.home_race where label = 'slot'),
       (select starts_at from public.home_race where label = 'slot') + interval '75 minutes',
       '[)'
     )),
  'one of two concurrent approvals reserves the professional'
);

select public._expect(
  (select status = 'awaiting_payment'
   from public.appointments
   where id = (select appointment_id from public.home_race where label = 'transfer-block'))
  and (select status = 'ready'
       from public.professional_transfers
       where id = (select transfer_id from public.home_race where label = 'transfer-block'))
  and (select branch_id = 'accra' and is_active
       from public.professional_branch_assignments
       where professional_id = (select person_id from public.home_race where label = 'transfer-block')
         and is_active),
  'approval while activation waits keeps a valid accra reservation'
);

select public._expect(
  (select status = 'pending_approval'
   from public.appointments
   where id = (select appointment_id from public.home_race where label = 'transfer-first'))
  and not exists (
    select 1 from public.appointment_occupancy
    where appointment_id = (select appointment_id from public.home_race where label = 'transfer-first')
  )
  and (select status = 'completed'
       from public.professional_transfers
       where id = (select transfer_id from public.home_race where label = 'transfer-first'))
  and (select branch_id = 'kumasi' and is_active
       from public.professional_branch_assignments
       where professional_id = (select person_id from public.home_race where label = 'transfer-first')
         and is_active),
  'a transfer that wins the lock leaves the request pending at the old studio'
);

select public._expect(
  (select status = 'expired'
   from public.appointments
   where id = (select appointment_id from public.home_race where label = 'payment'))
  and (select state is distinct from 'verified'
       from public.appointment_payments
       where appointment_id = (select appointment_id from public.home_race where label = 'payment')),
  'payment confirmation cannot revive a hold expired while it waited'
);

select 'home service race checks passed';
