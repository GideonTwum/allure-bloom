do $$
declare
  person uuid;
  moment timestamptz;
  submission_key text;
begin
  select race.person_id, race.starts_at, race.idempotency_key
  into person, moment, submission_key
  from public.walk_in_race race
  where race.label = 'slot-a';
  perform set_config('request.jwt.claim.sub', '55555555-5555-4555-8555-555555555555', true);
  perform set_config(
    'request.jwt.claims',
    json_build_object('role', 'authenticated', 'sub', '55555555-5555-4555-8555-555555555555')::text,
    true
  );
  set local role authenticated;
  perform public.confirm_walk_in_booking(
    'accra', 'svc_mink_lash_extensions', person, moment, submission_key
  );
end $$;
