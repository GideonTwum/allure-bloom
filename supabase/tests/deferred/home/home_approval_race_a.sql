-- DEFERRED HOME-SERVICE SUITE.
-- Not part of the walk-in launch run.
-- These scenarios remain for the later home workflow.
-- The walk-in migration 20261116140000_close_home_request_api.sql revokes API execution of create_home_request.

do $$
declare
  target uuid;
begin
  select appointment_id into target from public.home_race where label = 'approve-a';
  perform set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', true);
  perform set_config(
    'request.jwt.claims',
    '{"role":"authenticated","sub":"11111111-1111-4111-8111-111111111111"}',
    true
  );
  set local role authenticated;
  perform public.approve_home_appointment(target);
  reset role;
end
$$;
