do $$
declare
  target uuid;
  person uuid;
  moment timestamptz;
  submission_key text;
begin
  select race.appointment_id, race.person_id, race.starts_at, race.idempotency_key
  into target, person, moment, submission_key
  from public.reschedule_race race
  where race.label = 'cancel-vs-reschedule';
  perform set_config('request.jwt.claim.sub', '55555555-5555-4555-8555-555555555555', true);
  perform set_config(
    'request.jwt.claims',
    json_build_object('role', 'authenticated', 'sub', '55555555-5555-4555-8555-555555555555')::text,
    true
  );
  set local role authenticated;
  perform public.reschedule_my_walk_in_appointment(target, person, moment, submission_key);
end $$;
