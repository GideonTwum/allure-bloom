do $$
declare
  person uuid;
  moment timestamptz;
begin
  select race.person_id, race.starts_at
  into person, moment
  from public.reschedule_race race
  where race.label = 'contested-slot';
  perform set_config('request.jwt.claim.sub', '66666666-6666-4666-8666-666666666666', true);
  perform set_config(
    'request.jwt.claims',
    json_build_object('role', 'authenticated', 'sub', '66666666-6666-4666-8666-666666666666')::text,
    true
  );
  set local role authenticated;
  perform public.confirm_walk_in_booking(
    'accra',
    'svc_mink_lash_extensions',
    person,
    moment,
    '99999999-bbbb-4bbb-8bbb-bbbbbbbbbb0b'
  );
end $$;
