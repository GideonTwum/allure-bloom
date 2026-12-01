-- DEFERRED HOME-SERVICE SUITE.
-- Not part of the walk-in launch run.
-- These scenarios remain for the later home workflow.
-- The walk-in migration 20261116140000_close_home_request_api.sql revokes API execution of create_home_request.

do $$
declare
  target uuid;
  revision bigint;
begin
  for attempt in 1..80 loop
    exit when exists (select 1 from public.home_race_gate where step = 'transfer-block');
    perform pg_catalog.pg_sleep(0.1);
  end loop;
  if not exists (select 1 from public.home_race_gate where step = 'transfer-block') then
    raise exception 'the approval holder did not take the professional lock';
  end if;
  select transfer_id into target from public.home_race where label = 'transfer-block';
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
  raise exception 'activation bypassed the approval that was inserted while it waited';
exception
  when others then
    reset role;
    if sqlerrm is distinct from 'the transfer conflicts with an existing appointment' then
      raise;
    end if;
end
$$;
