do $$
begin
  for attempt in 1..80 loop
    exit when exists (select 1 from public.race_gate where step = 'exclude-open');
    perform pg_catalog.pg_sleep(0.1);
  end loop;
  if not exists (select 1 from public.race_gate where step = 'exclude-open') then
    raise exception 'the exclusion holder did not open its transaction';
  end if;
end
$$;

begin;
select private.allow_booking_write();

insert into public.appointments (
  id, customer_id, visit_type, branch_id, professional_id, allocation, starts_at, ends_at, status
)
select
  gen_random_uuid(),
  '55555555-5555-4555-8555-555555555555',
  'walk-in',
  'accra',
  book.person_id,
  'selected',
  slot.starts_at,
  slot.starts_at + interval '75 minutes',
  'held'
from public.race_ids book
join public.race_ids slot on slot.label = 'exclude'
where book.label = 'book';

insert into public.appointment_services (
  appointment_id, service_id, service_name, price_ghs, currency, duration_minutes, buffer_minutes
)
select id, 'svc_mink_lash_extensions', 'Mink lash extensions', 200, 'GHS', 60, 15
from public.appointments
where customer_id = '55555555-5555-4555-8555-555555555555'
  and professional_id = (select person_id from public.race_ids where label = 'book')
  and starts_at = (select starts_at from public.race_ids where label = 'exclude');

insert into public.appointment_payments (appointment_id, state)
select id, 'not_required'
from public.appointments
where customer_id = '55555555-5555-4555-8555-555555555555'
  and professional_id = (select person_id from public.race_ids where label = 'book')
  and starts_at = (select starts_at from public.race_ids where label = 'exclude');

insert into public.appointment_occupancy (appointment_id, professional_id, occupied, expires_at)
select
  id,
  professional_id,
  tstzrange(starts_at, ends_at, '[)'),
  pg_catalog.clock_timestamp() + interval '30 minutes'
from public.appointments
where customer_id = '55555555-5555-4555-8555-555555555555'
  and professional_id = (select person_id from public.race_ids where label = 'book')
  and starts_at = (select starts_at from public.race_ids where label = 'exclude');
commit;
