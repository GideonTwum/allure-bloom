-- SYNTHETIC TEST DATA.
-- This is not a migration and must not be applied to production.
-- It adds one fake treatment, two fake professionals, and complete weekly
-- schedules on the existing Accra and Kumasi studio records.
-- The ten advertised services stay unpriced and unconfirmed.
-- Load it only on a disposable database:
--   select set_config('allure.target_project_ref', '<ref-read-from-the-url>', false);
--   select set_config('allure.allow_synthetic_catalogue', 'yes', false);
-- The project ref must be the reference parsed from that database URL.
-- The production ref flepawrrvhmmeiwmhkui is refused. A TEST flag is not accepted.

do $$
declare
  actor uuid;
  accra_artist uuid;
  kumasi_artist uuid;
  shifts jsonb;
  target_ref text := current_setting('allure.target_project_ref', true);
begin
  if target_ref is null or btrim(target_ref) = '' or target_ref = 'flepawrrvhmmeiwmhkui' then
    raise exception 'synthetic fixtures refuse the production project';
  end if;
  if current_setting('allure.allow_synthetic_catalogue', true) is distinct from 'yes' then
    raise exception 'synthetic catalogue fixtures are for disposable test databases only';
  end if;

  if exists (select 1 from public.services where id = 'svc_synthetic_studio_visit') then
    raise exception 'synthetic catalogue fixture is already loaded';
  end if;

  select assignment.user_id into actor
  from public.admin_assignments assignment
  where assignment.role = 'owner' and assignment.is_active
  limit 1;

  if actor is null then
    insert into auth.users (id, email)
    values ('99999999-9999-4999-8999-999999999999', 'synthetic.owner@allure.test');
    perform private.provision_owner('99999999-9999-4999-8999-999999999999');
    actor := '99999999-9999-4999-8999-999999999999';
  end if;

  perform set_config('request.jwt.claim.sub', actor::text, true);
  perform set_config(
    'request.jwt.claims',
    json_build_object('role', 'authenticated', 'sub', actor)::text,
    true
  );

  insert into public.services (
    id, slug, name, description, category, service_type,
    is_listed, verification_status
  ) values (
    'svc_synthetic_studio_visit',
    'synthetic-studio-visit',
    'Synthetic studio visit',
    'Synthetic test treatment. Not a real Allure Bloom service and not a published price.',
    'lashes',
    'treatment',
    true,
    'studio_confirmed'
  );

  perform public.admin_save_offering('svc_synthetic_studio_visit', 'accra', 1, 30, 0, true, true);
  perform public.admin_save_offering('svc_synthetic_studio_visit', 'kumasi', 1, 30, 0, true, true);

  accra_artist := public.admin_create_professional(
    'Synthetic Accra Artist', 'Synthetic Accra',
    'Synthetic test professional. Not a member of staff.',
    null, 'accra', true, true
  );
  kumasi_artist := public.admin_create_professional(
    'Synthetic Kumasi Artist', 'Synthetic Kumasi',
    'Synthetic test professional. Not a member of staff.',
    null, 'kumasi', true, true
  );
  perform public.admin_add_professional_qualification(accra_artist, 'svc_synthetic_studio_visit');
  perform public.admin_add_professional_qualification(kumasi_artist, 'svc_synthetic_studio_visit');

  select jsonb_agg(
    jsonb_build_object('weekday', day, 'kind', 'shift', 'starts', '09:00', 'ends', '17:00')
    order by day
  )
  into shifts
  from generate_series(1, 6) day;

  perform public.admin_save_weekly_schedule(accra_artist, 7, 'complete', shifts, 0);
  perform public.admin_save_weekly_schedule(kumasi_artist, 7, 'complete', shifts, 0);

  if (
    select count(*) = 10
    from public.services
    where id <> 'svc_synthetic_studio_visit'
      and verification_status = 'publicly_advertised'
  ) is not true then
    raise exception 'synthetic fixture changed an advertised service';
  end if;

  if exists (
    select 1 from public.branch_services
    where service_id <> 'svc_synthetic_studio_visit'
  ) then
    raise exception 'synthetic fixture created an offering for a real service';
  end if;

  if (
    select count(*) = 2
      and bool_and(price_ghs = 1 and duration_minutes = 30 and buffer_minutes = 0 and is_bookable)
    from public.branch_services
    where service_id = 'svc_synthetic_studio_visit'
  ) is not true then
    raise exception 'synthetic offering was not stored on both studios';
  end if;
end $$;

select 'synthetic catalogue fixture loaded' as result;
