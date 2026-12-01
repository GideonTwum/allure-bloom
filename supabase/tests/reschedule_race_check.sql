-- Post-race assertions for the disposable reschedule family.
select public._expect(
  (
    select count(*) = 1
    from public.appointments appointment
    where appointment.id = (select appointment_id from public.reschedule_race where label = 'move-target')
  ),
  'move-target appointment identity remains one row'
);

select public._expect(
  (
    select count(*) <= 1
    from public.appointment_occupancy occupancy
    where occupancy.professional_id = (select person_id from public.reschedule_race where label = 'contested-slot')
      and lower(occupancy.occupied) = (select starts_at from public.reschedule_race where label = 'contested-slot')
  ),
  'contested replacement slot has at most one occupancy winner'
);

select public._expect(
  not exists (
    select 1
    from public.appointment_occupancy left_occ
    join public.appointment_occupancy right_occ
      on left_occ.professional_id = right_occ.professional_id
     and left_occ.appointment_id < right_occ.appointment_id
     and left_occ.occupied && right_occ.occupied
  ),
  'no overlapping occupancy remains after reschedule races'
);
