-- DEFERRED HOME-SERVICE SUITE.
-- Not part of the walk-in launch run.
-- These scenarios remain for the later home workflow.
-- The walk-in migration 20261116140000_close_home_request_api.sql revokes API execution of create_home_request.

do $$
declare
  target uuid;
begin
  for attempt in 1..80 loop
    exit when exists (select 1 from public.home_race_gate where step = 'transfer-first');
    perform pg_catalog.pg_sleep(0.1);
  end loop;
  if not exists (select 1 from public.home_race_gate where step = 'transfer-first') then
    raise exception 'the transfer holder did not take the professional lock';
  end if;
  select appointment_id into target from public.home_race where label = 'transfer-first';
  perform set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', true);
  perform set_config(
    'request.jwt.claims',
    '{"role":"authenticated","sub":"11111111-1111-4111-8111-111111111111"}',
    true
  );
  set local role authenticated;
  perform public.approve_home_appointment(target);
  reset role;
  raise exception 'approval reserved a professional who had already transferred';
exception
  when others then
    reset role;
    if sqlerrm is distinct from 'that time is no longer available' then
      raise;
    end if;
end
$$;
