do $$
declare
  target uuid;
begin
  select race.appointment_id into target
  from public.reschedule_race race
  where race.label = 'cancel-vs-reschedule';
  perform set_config('request.jwt.claim.sub', '55555555-5555-4555-8555-555555555555', true);
  perform set_config(
    'request.jwt.claims',
    json_build_object('role', 'authenticated', 'sub', '55555555-5555-4555-8555-555555555555')::text,
    true
  );
  set local role authenticated;
  perform public.cancel_my_appointment(target);
end $$;
