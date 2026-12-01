begin;
select pg_catalog.pg_advisory_xact_lock(4811206103000);
select pg_catalog.pg_advisory_xact_lock(4811206104000);
insert into public.race_gate (step) values ('locked');
select pg_catalog.pg_sleep(8);
select private.reserve_booking(
  '66666666-6666-4666-8666-666666666666',
  'accra',
  'svc_mink_lash_extensions',
  (select person_id from public.race_ids where label = 'lock'),
  (select starts_at from public.race_ids where label = 'lock'),
  'walk-in', null, null, null, null
);
commit;
