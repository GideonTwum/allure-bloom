-- DEFERRED HOME-SERVICE SUITE.
-- Preserved from supabase/tests/walk_in_booking.sql.
-- Not part of the walk-in launch run.
-- The launch file inserts the same pending row as the database owner
-- and then confirms a walk-in over that time.
-- This file keeps the original authenticated API call.

update walk_ids
set appointment_id = public._as(
  '66666666-6666-4666-8666-666666666666',
  format(
    'select public.create_home_request(%L, %L, %L, %L, %L, %L, null, null)::text',
    'accra', 'svc_mink_lash_extensions',
    (select person_id from walk_ids where label = 'kojo'),
    (select starts_at from walk_ids where label = 'day-3'),
    '12 Test Street', 'Near the market'
  )
)::uuid
where label = 'day-3';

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
