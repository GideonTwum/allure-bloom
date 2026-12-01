-- SYNTHETIC TEST ACCOUNTS.
-- This is not a migration and must not be applied to production.
-- It adds a disposable owner when none exists, one manager for each studio,
-- and two customers with profiles. It does not change services or offerings.
-- Load it only on a disposable database:
--   select set_config('allure.target_project_ref', '<ref-read-from-the-url>', false);
--   select set_config('allure.allow_synthetic_catalogue', 'yes', false);
-- The project ref must be the reference parsed from that database URL.
-- The production ref flepawrrvhmmeiwmhkui is refused. A TEST flag is not accepted.

do $$
declare
  actor uuid;
  services_before integer;
  offerings_before integer;
  accra_manager uuid := '99999999-9999-4999-8999-999999999991';
  kumasi_manager uuid := '99999999-9999-4999-8999-999999999992';
  customer_one uuid := '99999999-9999-4999-8999-999999999993';
  customer_two uuid := '99999999-9999-4999-8999-999999999994';
  accra_studios integer;
  kumasi_studios integer;
  seen_name text;
  target_ref text := current_setting('allure.target_project_ref', true);
begin
  if target_ref is null or btrim(target_ref) = '' or target_ref = 'flepawrrvhmmeiwmhkui' then
    raise exception 'synthetic fixtures refuse the production project';
  end if;
  if current_setting('allure.allow_synthetic_catalogue', true) is distinct from 'yes' then
    raise exception 'synthetic account fixtures are for disposable test databases only';
  end if;
  if exists (select 1 from auth.users where id = customer_one) then
    raise exception 'synthetic account fixture is already loaded';
  end if;

  select count(*) into services_before from public.services;
  select count(*) into offerings_before from public.branch_services;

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

  insert into auth.users (id, email)
  values
    (accra_manager, 'synthetic.accra.manager@allure.test'),
    (kumasi_manager, 'synthetic.kumasi.manager@allure.test'),
    (customer_one, 'synthetic.customer.one@allure.test'),
    (customer_two, 'synthetic.customer.two@allure.test');

  perform set_config('request.jwt.claim.sub', actor::text, true);
  perform set_config(
    'request.jwt.claims',
    json_build_object('role', 'authenticated', 'sub', actor)::text,
    true
  );
  perform public.grant_manager(accra_manager);
  perform public.assign_manager_branch(accra_manager, 'accra');
  perform public.grant_manager(kumasi_manager);
  perform public.assign_manager_branch(kumasi_manager, 'kumasi');

  perform set_config('request.jwt.claim.sub', customer_one::text, true);
  perform set_config(
    'request.jwt.claims',
    json_build_object('role', 'authenticated', 'sub', customer_one)::text,
    true
  );
  perform public.save_customer_profile('Synthetic Customer One', '0200000001');

  perform set_config('request.jwt.claim.sub', customer_two::text, true);
  perform set_config(
    'request.jwt.claims',
    json_build_object('role', 'authenticated', 'sub', customer_two)::text,
    true
  );
  perform public.save_customer_profile('Synthetic Customer Two', '0200000002');

  perform set_config('request.jwt.claim.sub', accra_manager::text, true);
  perform set_config(
    'request.jwt.claims',
    json_build_object('role', 'authenticated', 'sub', accra_manager)::text,
    true
  );
  select count(*) into kumasi_studios from public.admin_context() where branch_id = 'kumasi';
  select count(*) into accra_studios from public.admin_context() where branch_id = 'accra';
  if accra_studios <> 1 or kumasi_studios <> 0 then
    raise exception 'synthetic Accra manager is not limited to Accra';
  end if;

  perform set_config('request.jwt.claim.sub', customer_two::text, true);
  perform set_config(
    'request.jwt.claims',
    json_build_object('role', 'authenticated', 'sub', customer_two)::text,
    true
  );
  select profile.full_name into seen_name from public.read_my_customer_profile() profile;
  if seen_name is distinct from 'Synthetic Customer Two' then
    raise exception 'synthetic customer profile was not saved for that customer';
  end if;

  if (select count(*) from public.services) <> services_before
    or (select count(*) from public.branch_services) <> offerings_before
    or exists (
      select 1 from public.admin_assignments
      where user_id in (customer_one, customer_two)
    ) then
    raise exception 'synthetic accounts changed the catalogue or granted staff access to a customer';
  end if;
end $$;

select 'synthetic account fixture loaded' as result;
