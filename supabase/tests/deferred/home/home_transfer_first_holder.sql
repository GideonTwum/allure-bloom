-- DEFERRED HOME-SERVICE SUITE.
-- Not part of the walk-in launch run.
-- These scenarios remain for the later home workflow.
-- The walk-in migration 20261116140000_close_home_request_api.sql revokes API execution of create_home_request.

begin;
select pg_catalog.pg_advisory_xact_lock(4811206103000);
select pg_catalog.pg_advisory_xact_lock(4811206104000);
insert into public.home_race_gate (step) values ('transfer-first');
select pg_catalog.pg_sleep(8);
do $$
declare
  target uuid;
  revision bigint;
begin
  select transfer_id into target from public.home_race where label = 'transfer-first';
  select transfer.revision into revision
  from public.professional_transfers transfer
  where transfer.id = target;
  perform set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', true);
  perform set_config(
    'request.jwt.claims',
    '{"role":"authenticated","sub":"11111111-1111-4111-8111-111111111111"}',
    true
  );
  set local role authenticated;
  perform public.admin_activate_professional_transfer(target, revision);
  reset role;
end
$$;
commit;
