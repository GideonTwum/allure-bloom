select public._expect(
  (select count(*) = 1
   from public.appointments
   where professional_id = (select person_id from public.race_ids where label = 'book')
     and starts_at = (select starts_at from public.race_ids where label = 'book')
     and status = 'held'),
  'one of two concurrent holds is kept'
);

select public._expect(
  (select count(*) = 1
   from public.appointment_occupancy
   where professional_id = (select person_id from public.race_ids where label = 'book')
     and occupied && tstzrange(
       (select starts_at from public.race_ids where label = 'exclude'),
       (select starts_at from public.race_ids where label = 'exclude') + interval '75 minutes',
       '[)'
     )),
  'the exclusion constraint keeps one overlapping occupancy'
);

select public._expect(
  (select count(*) = 1
   from public.appointments
   where professional_id = (select person_id from public.race_ids where label = 'lock')
     and starts_at = (select starts_at from public.race_ids where label = 'lock')
     and status = 'held')
  and (select status = 'ready'
       from public.professional_transfers
       where id = (select transfer_id from public.race_ids where label = 'lock'))
  and (select branch_id = 'accra' and is_active
       from public.professional_branch_assignments
       where professional_id = (select person_id from public.race_ids where label = 'lock')
         and is_active),
  'a booking inserted while activation waited still blocks the transfer'
);

select 'booking race checks passed';
