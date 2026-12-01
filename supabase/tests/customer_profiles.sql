-- Local customer profile assertions.
-- Run on a fresh disposable database after the 18-file migration sequence.
-- Do not apply 20261106110000_booking_foundation.sql.

insert into auth.users (id, email)
values
  ('11111111-1111-4111-8111-111111111111', 'owner@allure.test'),
  ('22222222-2222-4222-8222-222222222222', 'accra.manager@allure.test'),
  ('55555555-5555-4555-8555-555555555555', 'ama.customer@allure.test'),
  ('66666666-6666-4666-8666-666666666666', 'kojo.customer@allure.test');

select private.provision_owner('11111111-1111-4111-8111-111111111111');

create or replace function public._expect(ok boolean, label text)
returns void language plpgsql as $$
begin
  if ok is not true then
    raise exception 'failed: %', label;
  end if;
end;
$$;

create or replace function public._as(actor uuid, statement text)
returns text language plpgsql as $$
declare
  result text;
begin
  perform set_config('request.jwt.claim.sub', actor::text, true);
  perform set_config('request.jwt.claims', json_build_object('role', 'authenticated', 'sub', actor)::text, true);
  begin
    set local role authenticated;
    execute statement into result;
    reset role;
  exception
    when others then
      reset role;
      raise;
  end;
  return result;
end;
$$;

create or replace function public._call(actor uuid, statement text)
returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', actor::text, true);
  perform set_config('request.jwt.claims', json_build_object('role', 'authenticated', 'sub', actor)::text, true);
  begin
    set local role authenticated;
    execute statement;
    reset role;
  exception
    when others then
      reset role;
      raise;
  end;
end;
$$;

create or replace function public._expect_error(actor uuid, statement text, expected text)
returns void language plpgsql as $$
declare
  got text := 'no error';
begin
  perform set_config('request.jwt.claim.sub', actor::text, true);
  perform set_config('request.jwt.claims', json_build_object('role', 'authenticated', 'sub', actor)::text, true);
  begin
    set local role authenticated;
    begin
      execute statement;
    exception
      when others then
        got := sqlerrm;
    end;
    reset role;
  exception
    when others then
      reset role;
      raise;
  end;
  if got is distinct from expected then
    raise exception 'expected "%" but got "%" for %', expected, got, statement;
  end if;
end;
$$;

select public._as(
  '11111111-1111-4111-8111-111111111111',
  $$select public.grant_manager('22222222-2222-4222-8222-222222222222')::text$$
);
select public._as(
  '11111111-1111-4111-8111-111111111111',
  $$select public.assign_manager_branch('22222222-2222-4222-8222-222222222222', 'accra')::text$$
);

select public._expect(
  not exists (
    select 1 from public.customer_profiles
    where id in (
      '11111111-1111-4111-8111-111111111111',
      '22222222-2222-4222-8222-222222222222'
    )
  )
  and public._as(
    '11111111-1111-4111-8111-111111111111',
    $$select count(*)::text from public.list_studio_appointments('accra')$$
  ) = '0',
  'staff can use the desk without a customer profile'
);

select public._expect_error(
  '55555555-5555-4555-8555-555555555555',
  $$select public.save_customer_profile('A', '024 123 4567')$$,
  'enter your full name'
);

select public._expect_error(
  '55555555-5555-4555-8555-555555555555',
  $$select public.save_customer_profile('Ama Mensah', '12345')$$,
  'enter a phone number'
);

select public._call(
  '55555555-5555-4555-8555-555555555555',
  $$select public.save_customer_profile('Ama Mensah', '024 123 4567')$$
);

select public._expect(
  (
    select full_name = 'Ama Mensah' and phone = '+233241234567'
    from public.customer_profiles
    where id = '55555555-5555-4555-8555-555555555555'
  ),
  'a Ghana number is stored in international form'
);

select public._call(
  '55555555-5555-4555-8555-555555555555',
  $$select public.save_customer_profile('Ama Serwaa Mensah', '+233241234567')$$
);

select public._expect(
  (select count(*) = 1 from public.customer_profiles where id = '55555555-5555-4555-8555-555555555555')
  and (select full_name = 'Ama Serwaa Mensah' from public.customer_profiles where id = '55555555-5555-4555-8555-555555555555'),
  'saving again updates the same profile'
);

select public._expect_error(
  '66666666-6666-4666-8666-666666666666',
  $$update public.customer_profiles set full_name = 'Nope Person' where id = '55555555-5555-4555-8555-555555555555'$$,
  'permission denied for table customer_profiles'
);

select public._expect(
  not exists (
    select 1 from public.admin_assignments
    where user_id = '55555555-5555-4555-8555-555555555555'
  ),
  'a customer profile does not grant studio access'
);

do $$
declare
  got text := 'no error';
begin
  perform set_config('request.jwt.claims', '{}', true);
  perform set_config('request.jwt.claim.sub', '', true);
  begin
    set local role anon;
    begin
      perform public.save_customer_profile('Ama Mensah', '0241234567');
    exception
      when others then
        got := sqlerrm;
    end;
    reset role;
  exception
    when others then
      reset role;
      raise;
  end;
  if got is distinct from 'permission denied for function save_customer_profile' then
    raise exception 'anonymous profile save got %', got;
  end if;
end $$;

select public._expect_error(
  '66666666-6666-4666-8666-666666666666',
  format(
    'select public.confirm_walk_in_booking(%L, %L, null, %L, %L)',
    'accra',
    'svc_mink_lash_extensions',
    pg_catalog.clock_timestamp() + interval '3 days',
    '11111111-1111-4111-8111-111111111181'
  ),
  'add your name and phone before this visit can be confirmed'
);

select public._call(
  '66666666-6666-4666-8666-666666666666',
  $$select public.save_customer_profile('Kojo Boateng', '00 44 20 7946 0958')$$
);

select public._expect(
  (select phone = '+442079460958' from public.customer_profiles where id = '66666666-6666-4666-8666-666666666666'),
  'an international 00 prefix becomes +'
);

select public._expect(
  public._as(
    '55555555-5555-4555-8555-555555555555',
    $$select full_name from public.read_my_customer_profile()$$
  ) = 'Ama Serwaa Mensah'
  and public._as(
    '66666666-6666-4666-8666-666666666666',
    $$select full_name from public.read_my_customer_profile()$$
  ) = 'Kojo Boateng',
  'each customer reads only their own profile'
);

select public._expect(
  public._as(
    '66666666-6666-4666-8666-666666666666',
    $$select count(*)::text from public.customer_profiles$$
  ) = '1',
  'a customer cannot read another profile from the table'
);

select public._expect_error(
  '66666666-6666-4666-8666-666666666666',
  format(
    'select public.confirm_walk_in_booking(%L, %L, null, %L, %L)',
    'accra',
    'svc_mink_lash_extensions',
    pg_catalog.clock_timestamp() + interval '3 days',
    '11111111-1111-4111-8111-111111111182'
  ),
  'that treatment is not bookable at this studio'
);

select public._expect(
  not exists (select 1 from public.appointments)
  and not exists (select 1 from public.appointment_occupancy)
  and not exists (select 1 from public.booking_submission_keys),
  'a refused confirmation leaves no hold'
);

select public._expect(
  pg_catalog.pg_get_function_result(
    'public.list_public_booking_slots(text,text,uuid,date)'::regprocedure
  ) !~* 'phone'
  and pg_catalog.pg_get_function_result(
    'public.list_public_professionals(text,text)'::regprocedure
  ) !~* 'phone',
  'public catalogue functions do not return a phone'
);

do $$
begin
  insert into public.branch_services (branch_id, service_id, price_ghs, is_active, is_bookable)
  values ('accra', 'svc_mink_lash_extensions', 0, false, false);
  raise exception 'a zero price was stored';
exception
  when check_violation then
    null;
end $$;

do $$
begin
  insert into public.branch_services (branch_id, service_id, price_ghs, is_active, is_bookable)
  values ('accra', 'svc_mink_lash_extensions', 100001, false, false);
  raise exception 'a price above 100000 was stored';
exception
  when check_violation then
    null;
end $$;

insert into public.branch_services (branch_id, service_id, price_ghs, duration_minutes, is_active, is_bookable)
values ('accra', 'svc_mink_lash_extensions', 200, 60, false, false);

select public._expect(
  (
    select price_ghs = 200
    from public.branch_services
    where branch_id = 'accra' and service_id = 'svc_mink_lash_extensions'
  ),
  'a price from 1 to 100000 can be stored'
);

delete from public.branch_services
where branch_id = 'accra' and service_id = 'svc_mink_lash_extensions';

select 'customer profile sql tests passed';
