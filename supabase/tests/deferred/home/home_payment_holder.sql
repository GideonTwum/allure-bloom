-- DEFERRED HOME-SERVICE SUITE.
-- Not part of the walk-in launch run.
-- These scenarios remain for the later home workflow.
-- The walk-in migration 20261116140000_close_home_request_api.sql revokes API execution of create_home_request.

begin;
select pg_catalog.pg_advisory_xact_lock(4811206103000);
select pg_catalog.pg_advisory_xact_lock(4811206104000);
insert into public.home_race_gate (step) values ('payment');
select pg_catalog.pg_sleep(8);
select private.allow_booking_write();
update public.appointment_occupancy
set expires_at = pg_catalog.clock_timestamp() - interval '1 minute'
where appointment_id = (select appointment_id from public.home_race where label = 'payment');
select private.release_expired_booking_holds();
commit;
