-- DEFERRED HOME-SERVICE SUITE.
-- Not part of the walk-in launch run.
-- These scenarios remain for the later home workflow.
-- The walk-in migration 20261116140000_close_home_request_api.sql revokes API execution of create_home_request.

do $$
declare
  target uuid;
begin
  for attempt in 1..80 loop
    exit when exists (select 1 from public.home_race_gate where step = 'payment');
    perform pg_catalog.pg_sleep(0.1);
  end loop;
  if not exists (select 1 from public.home_race_gate where step = 'payment') then
    raise exception 'the expiration holder did not take the professional lock';
  end if;
  select appointment_id into target from public.home_race where label = 'payment';
  perform private.confirm_home_payment_from_provider(target, 'phase-3c-test', 'race-payment');
  raise exception 'an expired payment hold was confirmed';
exception
  when others then
    if sqlerrm is distinct from 'an expired payment hold cannot be confirmed' then
      raise;
    end if;
end
$$;
