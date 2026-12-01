-- Prepares two Accra professionals for the concurrent booking scripts.
-- Run after professional_booking.sql on the same throwaway database.

drop table if exists public.race_gate;
drop table if exists public.race_ids;

create table public.race_gate (
  step text primary key
);

create table public.race_ids (
  label text primary key,
  person_id uuid,
  transfer_id uuid,
  starts_at timestamptz
);

insert into public.race_ids (label, starts_at)
select 'book', (day::date + time '15:00') at time zone 'Africa/Accra'
from generate_series(private.ghana_today() + 2, private.ghana_today() + 14, interval '1 day') day
where pg_catalog.date_part('isodow', day::date) <> 7
order by day
limit 1;

insert into public.race_ids (label, starts_at)
select 'lock', (day::date + time '11:00') at time zone 'Africa/Accra'
from generate_series(private.ghana_today() + 2, private.ghana_today() + 14, interval '1 day') day
where pg_catalog.date_part('isodow', day::date) <> 7
order by day
limit 1;

insert into public.race_ids (label, starts_at)
select 'exclude', (day::date + time '12:00') at time zone 'Africa/Accra'
from generate_series(private.ghana_today() + 2, private.ghana_today() + 14, interval '1 day') day
where pg_catalog.date_part('isodow', day::date) <> 7
order by day
limit 1;

update public.race_ids
set person_id = public._as(
  '11111111-1111-4111-8111-111111111111',
  $$select public.admin_create_professional('Nia Boateng', 'Nia', null, null, 'accra', true, true)::text$$
)::uuid
where label = 'book';

update public.race_ids
set person_id = public._as(
  '11111111-1111-4111-8111-111111111111',
  $$select public.admin_create_professional('Kofi Boateng', 'Kofi', null, null, 'accra', true, true)::text$$
)::uuid
where label = 'lock';

select public._as('11111111-1111-4111-8111-111111111111', format(
  'select public.admin_add_professional_qualification(%L, %L)::text',
  person_id, 'svc_mink_lash_extensions'))
from public.race_ids
where label in ('book', 'lock');

select public._as('11111111-1111-4111-8111-111111111111', format(
  'select public.admin_save_weekly_schedule(%L, 7, %L, %L::jsonb, 0)::text',
  person_id, 'complete', public._hours(7)::text))
from public.race_ids
where label in ('book', 'lock');

update public.race_ids
set transfer_id = public._as(
  '11111111-1111-4111-8111-111111111111',
  format(
    'select public.admin_create_professional_transfer(%L, %L, %L)::text',
    (select person_id from public.race_ids where label = 'lock'),
    'kumasi',
    private.ghana_today()
  )
)::uuid
where label = 'lock';

select public._as('11111111-1111-4111-8111-111111111111', format(
  'select public.admin_submit_professional_transfer(%L, 1)::text',
  (select transfer_id from public.race_ids where label = 'lock')
));

select public._as('11111111-1111-4111-8111-111111111111', format(
  'select public.admin_save_transfer_schedule(%L, 7, %L, %L::jsonb, 0)::text',
  (select transfer_id from public.race_ids where label = 'lock'),
  'complete',
  public._hours(7)::text
));

select public._as('11111111-1111-4111-8111-111111111111', format(
  'select public.admin_approve_professional_transfer(%L, %s)::text',
  (select transfer_id from public.race_ids where label = 'lock'),
  (select revision from public.professional_transfers
   where id = (select transfer_id from public.race_ids where label = 'lock'))
));

grant select on public.race_ids, public.race_gate to authenticated;
