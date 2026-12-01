select public._expect(
  (
    select count(*) = 1
      and count(*) filter (where appointment.status = 'confirmed') = 1
    from public.appointments appointment
    where appointment.professional_id = (select person_id from public.walk_in_race where label = 'slot-a')
      and appointment.starts_at = (select starts_at from public.walk_in_race where label = 'slot-a')
  )
  and (
    select count(*) = 1
    from public.appointment_occupancy occupancy
    join public.appointments appointment on appointment.id = occupancy.appointment_id
    where appointment.starts_at = (select starts_at from public.walk_in_race where label = 'slot-a')
  ),
  'one of two customers keeps the shared professional time'
);

select public._expect(
  (
    select count(*) = 1
    from public.appointments appointment
    where appointment.starts_at = (select starts_at from public.walk_in_race where label = 'dup-a')
      and appointment.status = 'confirmed'
  )
  and (
    select count(*) = 1
    from public.booking_submission_keys submission
    where submission.idempotency_key = (select idempotency_key from public.walk_in_race where label = 'dup-a')
  ),
  'a repeated submission key confirms one appointment'
);

select 'walk-in race checks passed';
