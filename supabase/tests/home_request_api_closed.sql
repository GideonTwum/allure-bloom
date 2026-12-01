-- Effective privileges for create_home_request after the walk-in launch migrations.
-- Run on a fresh disposable database after the 18-file migration sequence.
-- Do not apply 20261106110000_booking_foundation.sql.
-- This reads the function ACL and attempts execution. It does not read migration text.

create or replace function public._expect(ok boolean, label text)
returns void language plpgsql as $$
begin
  if ok is not true then
    raise exception 'failed: %', label;
  end if;
end;
$$;

do $$
declare
  signature regprocedure := 'public.create_home_request(text,text,uuid,timestamptz,text,text,text,text)'::regprocedure;
  acl aclitem[];
  public_grantee oid := 0;
  anon_role oid := (select oid from pg_catalog.pg_roles where rolname = 'anon');
  authenticated_role oid := (select oid from pg_catalog.pg_roles where rolname = 'authenticated');
  service_role oid := (select oid from pg_catalog.pg_roles where rolname = 'service_role');
begin
  if signature is null then
    raise exception 'create_home_request is missing';
  end if;
  select procedure.proacl into acl
  from pg_catalog.pg_proc procedure
  where procedure.oid = signature;
  if acl is null then
    raise exception 'create_home_request still has the default PUBLIC execute grant';
  end if;
  if pg_catalog.has_function_privilege('anon', signature, 'EXECUTE')
    or pg_catalog.has_function_privilege('authenticated', signature, 'EXECUTE')
    or pg_catalog.has_function_privilege('service_role', signature, 'EXECUTE')
  then
    raise exception 'an API role can execute create_home_request';
  end if;
  if exists (
    select 1
    from pg_catalog.aclexplode(acl) entry
    where entry.privilege_type = 'EXECUTE'
      and entry.grantee in (public_grantee, anon_role, authenticated_role, service_role)
  ) then
    raise exception 'create_home_request still has an API execute grant';
  end if;
end
$$;

select public._expect(
  pg_catalog.has_function_privilege(
    'anon',
    'public.create_home_request(text,text,uuid,timestamptz,text,text,text,text)',
    'EXECUTE'
  ) is false
  and pg_catalog.has_function_privilege(
    'authenticated',
    'public.create_home_request(text,text,uuid,timestamptz,text,text,text,text)',
    'EXECUTE'
  ) is false,
  'anon and authenticated cannot execute create_home_request, including a grant inherited from PUBLIC'
);

do $$
declare
  got text := 'no error';
begin
  begin
    set local role anon;
    begin
      perform public.create_home_request(
        'accra', 'svc_mink_lash_extensions', null, pg_catalog.clock_timestamp(),
        '12 Test Street', 'Near the market', null, null
      );
    exception
      when insufficient_privilege then
        got := sqlerrm;
    end;
    reset role;
  exception
    when others then
      reset role;
      raise;
  end;
  if got is distinct from 'permission denied for function create_home_request' then
    raise exception 'anon execution got %', got;
  end if;
end
$$;

do $$
declare
  got text := 'no error';
begin
  perform set_config('request.jwt.claim.sub', '55555555-5555-4555-8555-555555555555', true);
  perform set_config(
    'request.jwt.claims',
    '{"role":"authenticated","sub":"55555555-5555-4555-8555-555555555555"}',
    true
  );
  begin
    set local role authenticated;
    begin
      perform public.create_home_request(
        'accra', 'svc_mink_lash_extensions', null, pg_catalog.clock_timestamp(),
        '12 Test Street', 'Near the market', null, null
      );
    exception
      when insufficient_privilege then
        got := sqlerrm;
    end;
    reset role;
  exception
    when others then
      reset role;
      raise;
  end;
  if got is distinct from 'permission denied for function create_home_request' then
    raise exception 'authenticated execution got %', got;
  end if;
end
$$;

select 'home request API is closed';
