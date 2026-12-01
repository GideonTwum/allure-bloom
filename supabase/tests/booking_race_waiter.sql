do $$
declare
  target uuid;
  revision bigint;
begin
  for attempt in 1..80 loop
    exit when exists (select 1 from public.race_gate where step = 'locked');
    perform pg_catalog.pg_sleep(0.1);
  end loop;
  if not exists (select 1 from public.race_gate where step = 'locked') then
    raise exception 'the booking holder did not take the professional lock';
  end if;

  select transfer_id into target from public.race_ids where label = 'lock';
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
  raise exception 'activation bypassed the booking that was inserted while it waited';
exception
  when others then
    reset role;
    if sqlerrm is distinct from 'the transfer conflicts with an existing appointment' then
      raise;
    end if;
end
$$;
