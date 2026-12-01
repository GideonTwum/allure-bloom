-- Local concurrency auth stub. Not a migration.
-- Apply only on a disposable cluster. Never apply to staging or production.

create schema if not exists auth;

revoke all on schema auth from public;

create table auth.users (
  id uuid primary key,
  email character varying(255)
);

revoke all on table auth.users from public;

create or replace function auth.uid()
returns uuid
language sql
stable
as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;
$$;

create or replace function auth.jwt()
returns jsonb
language sql
stable
as $$
  select case
    when coalesce(current_setting('request.jwt.claims', true), '') = '' then null
    else current_setting('request.jwt.claims', true)::jsonb
  end;
$$;

revoke all on function auth.uid() from public;
revoke all on function auth.jwt() from public;

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then
    create role anon nologin noinherit;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then
    create role authenticated nologin noinherit;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then
    create role service_role nologin noinherit;
  end if;
end
$$;

grant usage on schema auth to anon, authenticated, service_role;
grant execute on function auth.uid() to anon, authenticated, service_role;
grant execute on function auth.jwt() to anon, authenticated, service_role;
