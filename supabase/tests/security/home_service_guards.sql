-- Phase 5H.4a-R3-B: home-service security guard verification.
-- DISPOSABLE LOCAL CLUSTER ONLY. Never run this file against staging or production.
-- scripts/run-home-guards-suite.ts runs it on a fresh allure_race_home_guards database
-- after supabase/tests/concurrency/auth-stub.sql and the 23 approved migrations.
-- The runner passes -v expected_sysid=... and -v expected_port=...; the guard below
-- refuses any other database before a fixture row is written.
--
-- Fixture rows are written by the disposable database owner (allure_race), the same
-- owner pattern used by walk_in_booking.sql and walk_in_launch_operations.sql.
-- The operation under test in each probe runs as anon, authenticated, or service_role
-- unless its result row records db_role = owner.
--
-- Evidence is recorded separately for every probe in public.r3_results:
--   actual_state / actual_message  the operation was rejected with the exact error
--   booking_write_total / other_write_total  pg_stat_xact_user_tables counters observed
--                                  in the probing transaction (attempted row actions,
--                                  including rolled-back subtransactions; see C0)
--   fingerprint_equal              booking tables unchanged inside the transaction
-- Committed state is checked again from a new session by home_service_guards_check.sql.

\set ON_ERROR_STOP on
set statement_timeout = '20s';
set lock_timeout = '5s';
set idle_in_transaction_session_timeout = '60s';

select pg_catalog.set_config('r3.expected_sysid', :'expected_sysid', false);
select pg_catalog.set_config('r3.expected_port', :'expected_port', false);

do $r3$
begin
  if current_database() <> 'allure_race_home_guards'
    or current_user <> 'allure_race'
    or host(inet_server_addr()) <> '127.0.0.1'
    or inet_server_port() in (5432, 5433)
    or inet_server_port()::text <> current_setting('r3.expected_port')
    or current_setting('listen_addresses') <> '127.0.0.1'
    or current_setting('server_version') <> '17.12'
    or (select system_identifier::text from pg_catalog.pg_control_system()) <> current_setting('r3.expected_sysid')
    or to_regnamespace('supabase_migrations') is not null
    or to_regnamespace('storage') is not null
    or exists (select 1 from auth.users)
    or exists (select 1 from public.appointments)
  then
    raise exception 'r3 suite refuses this database';
  end if;
end
$r3$;

-- ---------------------------------------------------------------------------
-- Harness tables and helpers (disposable database only)
-- ---------------------------------------------------------------------------

create table public.r3_ids (
  label text primary key,
  id uuid,
  person uuid,
  starts_at timestamptz
);

create table public.r3_results (
  test_id text primary key,
  category text not null,
  db_role text,
  jwt_role text,
  expected_state text,
  actual_state text,
  expected_message text,
  actual_message text,
  booking_writes jsonb,
  booking_write_total bigint,
  other_write_total bigint,
  fingerprint_equal boolean,
  ok boolean not null,
  detail text,
  recorded_at timestamptz not null default pg_catalog.clock_timestamp()
);

create table public.r3_snapshots (
  label text primary key,
  fingerprint jsonb not null,
  fixture_rows jsonb
);

create function public._r3_booking_tables()
returns text[] language sql immutable as $$
  select array[
    'appointments', 'appointment_services', 'appointment_home_visits', 'appointment_payments',
    'appointment_occupancy', 'appointment_events', 'booking_submission_keys'
  ]::text[];
$$;

-- Row count and md5 of every row, per booking table. Read as the owner.
create function public._r3_fingerprint()
returns jsonb language plpgsql as $$
declare
  result jsonb := '{}'::jsonb;
  relation text;
  row_count bigint;
  digest text;
begin
  foreach relation in array public._r3_booking_tables() loop
    execute format(
      'select count(*), md5(coalesce(string_agg(t::text, %L order by t::text), %L)) from public.%I t',
      E'\n', '', relation
    ) into row_count, digest;
    result := result || jsonb_build_object(relation, jsonb_build_object('rows', row_count, 'md5', digest));
  end loop;
  return result;
end;
$$;

-- Row actions observed so far in the current transaction.
create function public._r3_writes()
returns jsonb language sql as $$
  select jsonb_build_object(
    'booking', coalesce((
      select jsonb_object_agg(stat.relname, jsonb_build_array(stat.n_tup_ins, stat.n_tup_upd, stat.n_tup_del))
      from pg_catalog.pg_stat_xact_user_tables stat
      where stat.schemaname = 'public' and stat.relname = any(public._r3_booking_tables())
    ), '{}'::jsonb),
    'booking_total', coalesce((
      select sum(stat.n_tup_ins + stat.n_tup_upd + stat.n_tup_del)
      from pg_catalog.pg_stat_xact_user_tables stat
      where stat.schemaname = 'public' and stat.relname = any(public._r3_booking_tables())
    ), 0),
    'other_total', coalesce((
      select sum(stat.n_tup_ins + stat.n_tup_upd + stat.n_tup_del)
      from pg_catalog.pg_stat_xact_user_tables stat
      where not (stat.schemaname = 'public' and stat.relname = any(public._r3_booking_tables()))
        and stat.relname not like 'r3\_%'
    ), 0)
  );
$$;

-- action_index: 0 = inserts, 1 = updates, 2 = deletes
create function public._r3_delta(before_writes jsonb, after_writes jsonb, relation text, action_index integer)
returns bigint language sql immutable as $$
  select coalesce((after_writes -> 'booking' -> relation ->> action_index)::bigint, 0)
    - coalesce((before_writes -> 'booking' -> relation ->> action_index)::bigint, 0);
$$;

-- Full rows of the protected fixtures, keyed by r3_ids label.
create function public._r3_rows(labels text[])
returns jsonb language sql as $$
  select coalesce(jsonb_object_agg(ids.label, jsonb_build_object(
    'appointment', (select a::text from public.appointments a where a.id = ids.id),
    'service', (select s::text from public.appointment_services s where s.appointment_id = ids.id),
    'home', (select h::text from public.appointment_home_visits h where h.appointment_id = ids.id),
    'payment', (select p::text from public.appointment_payments p where p.appointment_id = ids.id),
    'occupancy', (select o::text from public.appointment_occupancy o where o.appointment_id = ids.id),
    'events', (select count(*) from public.appointment_events e where e.appointment_id = ids.id)
  )), '{}'::jsonb)
  from public.r3_ids ids
  where ids.label = any(labels);
$$;

-- Same pattern as public._as in walk_in_booking.sql (fixture setup only).
create function public._r3_as(actor uuid, statement text)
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

-- Same pattern as public._call in walk_in_booking.sql (fixture setup only).
create function public._r3_call(actor uuid, statement text)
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

-- Same pattern as public._hours in walk_in_booking.sql.
create function public._r3_hours(off_day integer)
returns jsonb language sql as $$
  select jsonb_agg(jsonb_build_object('weekday', day, 'kind', 'shift', 'starts', '09:00', 'ends', '17:00') order by day)
  from generate_series(1, 7) day
  where day <> off_day;
$$;

-- Rejection probe. db_role null means the operation runs as the database owner.
-- jwt_role null means no JWT claims are present.
create function public._r3_probe(
  test_id text,
  category text,
  actor uuid,
  db_role text,
  jwt_role text,
  statement text,
  expected_state text,
  expected_message text,
  expect_no_writes boolean default true
)
returns void language plpgsql as $$
declare
  fp_before jsonb;
  fp_after jsonb;
  w_before jsonb;
  w_after jsonb;
  got_state text := 'none';
  got_message text := 'no error';
  booking_delta bigint;
  other_delta bigint;
  passed boolean;
begin
  fp_before := public._r3_fingerprint();
  w_before := public._r3_writes();
  perform set_config('request.jwt.claim.sub', coalesce(actor::text, ''), true);
  perform set_config(
    'request.jwt.claims',
    case when jwt_role is null then '' else json_build_object('role', jwt_role, 'sub', actor)::text end,
    true
  );
  begin
    if db_role is not null then
      execute format('set local role %I', db_role);
    end if;
    begin
      execute statement;
    exception
      when others then
        get stacked diagnostics got_state = returned_sqlstate, got_message = message_text;
    end;
    reset role;
  exception
    when others then
      reset role;
      raise;
  end;
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', '', true);
  w_after := public._r3_writes();
  fp_after := public._r3_fingerprint();
  booking_delta := (w_after ->> 'booking_total')::bigint - (w_before ->> 'booking_total')::bigint;
  other_delta := (w_after ->> 'other_total')::bigint - (w_before ->> 'other_total')::bigint;
  passed := got_state = expected_state
    and got_message = expected_message
    and fp_after = fp_before
    and (not expect_no_writes or (booking_delta = 0 and other_delta = 0));
  insert into public.r3_results (
    test_id, category, db_role, jwt_role, expected_state, actual_state, expected_message, actual_message,
    booking_writes, booking_write_total, other_write_total, fingerprint_equal, ok, detail
  ) values (
    test_id, category, coalesce(db_role, 'owner'), jwt_role, expected_state, got_state, expected_message, got_message,
    jsonb_build_object('before', w_before -> 'booking', 'after', w_after -> 'booking'),
    booking_delta, other_delta, fp_after = fp_before, passed,
    case when expect_no_writes then 'expects zero observed row actions' else 'constraint probe: row actions allowed, must roll back' end
  );
end;
$$;

-- Owner-only fixture helper for F4: stages an overlapping walk-in hold directly.
create function public._r3_overlap_insert(person uuid, slot timestamptz)
returns void language plpgsql as $$
declare
  created uuid := pg_catalog.gen_random_uuid();
begin
  perform private.allow_booking_write();
  insert into public.appointments (
    id, customer_id, visit_type, branch_id, professional_id, allocation, starts_at, ends_at, status
  ) values (
    created, '66666666-6666-4666-8666-666666666666', 'walk-in', 'accra', person, 'selected',
    slot, slot + interval '75 minutes', 'held'
  );
  insert into public.appointment_occupancy (appointment_id, professional_id, occupied, expires_at)
  values (created, person, tstzrange(slot, slot + interval '75 minutes', '[)'), pg_catalog.clock_timestamp() + interval '30 minutes');
end;
$$;

-- ---------------------------------------------------------------------------
-- Synthetic fixtures (owner setup, copied from walk_in_booking.sql)
-- ---------------------------------------------------------------------------

insert into auth.users (id, email)
values
  ('11111111-1111-4111-8111-111111111111', 'owner@allure.test'),
  ('55555555-5555-4555-8555-555555555555', 'ama.customer@allure.test'),
  ('66666666-6666-4666-8666-666666666666', 'kojo.customer@allure.test');

select private.provision_owner('11111111-1111-4111-8111-111111111111');

select public._r3_call(
  '55555555-5555-4555-8555-555555555555',
  $$select public.save_customer_profile('Ama Mensah', '024 123 4567')$$
);
select public._r3_call(
  '66666666-6666-4666-8666-666666666666',
  $$select public.save_customer_profile('Kojo Boateng', '+44 20 7946 0958')$$
);

update public.services
set verification_status = 'studio_confirmed', is_listed = true
where id = 'svc_mink_lash_extensions';

select public._r3_call(
  '11111111-1111-4111-8111-111111111111',
  $$select public.admin_save_offering('svc_mink_lash_extensions', 'accra', 200, 60, 15, true, true)$$
);

insert into public.r3_ids (label, starts_at)
select
  's' || row_number() over (order by day, hour_offset)::text,
  ((day::date + time '10:00') + make_interval(hours => hour_offset)) at time zone 'Africa/Accra'
from generate_series(private.ghana_today() + 2, private.ghana_today() + 14, interval '1 day') day
cross join generate_series(0, 4, 2) hour_offset
where pg_catalog.date_part('isodow', day::date) <> 7
order by day, hour_offset
limit 9;

insert into public.r3_ids (label, person)
values
  ('ama', public._r3_as('11111111-1111-4111-8111-111111111111', $$select public.admin_create_professional('Ama Mensah', 'Ama', null, null, 'accra', true, true)::text$$)::uuid),
  ('kojo', public._r3_as('11111111-1111-4111-8111-111111111111', $$select public.admin_create_professional('Kojo Mensah', 'Kojo', null, null, 'accra', true, true)::text$$)::uuid);

select public._r3_as('11111111-1111-4111-8111-111111111111', format(
  'select public.admin_add_professional_qualification(%L, %L)::text',
  person, 'svc_mink_lash_extensions'))
from public.r3_ids where label in ('ama', 'kojo');

select public._r3_as('11111111-1111-4111-8111-111111111111', format(
  'select public.admin_save_weekly_schedule(%L, 7, %L, %L::jsonb, 0)::text',
  person, 'complete', public._r3_hours(7)::text))
from public.r3_ids where label in ('ama', 'kojo');

-- W1: a real customer walk-in confirmation through the API (C1, slot s1, Ama).
insert into public.r3_ids (label, id, person, starts_at)
select
  'w1',
  public._r3_as('55555555-5555-4555-8555-555555555555', format(
    'select public.confirm_walk_in_booking(%L, %L, %L, %L, %L)::text',
    'accra', 'svc_mink_lash_extensions', ama.person, slot.starts_at, 'aaaaaaaa-0000-4000-8000-000000000001'))::uuid,
  ama.person,
  slot.starts_at
from public.r3_ids ama, public.r3_ids slot
where ama.label = 'ama' and slot.label = 's1';

-- Owner fixtures: four home rows (one per relevant status), one expired walk-in hold,
-- and one confirmed walk-in inside the 12-hour customer cutoff.
do $r3$
declare
  ama uuid := (select person from public.r3_ids where label = 'ama');
  kojo uuid := (select person from public.r3_ids where label = 'kojo');
  c1 uuid := '55555555-5555-4555-8555-555555555555';
  c2 uuid := '66666666-6666-4666-8666-666666666666';
  t2 timestamptz := (select starts_at from public.r3_ids where label = 's2');
  t3 timestamptz := (select starts_at from public.r3_ids where label = 's3');
  t4 timestamptz := (select starts_at from public.r3_ids where label = 's4');
  t5 timestamptz := (select starts_at from public.r3_ids where label = 's5');
  t6 timestamptz := (select starts_at from public.r3_ids where label = 's6');
  moment timestamptz := pg_catalog.clock_timestamp();
  soon timestamptz := pg_catalog.clock_timestamp() + interval '6 hours';
  h1 uuid := pg_catalog.gen_random_uuid();
  h2 uuid := pg_catalog.gen_random_uuid();
  h3 uuid := pg_catalog.gen_random_uuid();
  h4 uuid := pg_catalog.gen_random_uuid();
  x uuid := pg_catalog.gen_random_uuid();
  w_soon uuid := pg_catalog.gen_random_uuid();
begin
  perform private.allow_booking_write();
  insert into public.appointments (
    id, customer_id, visit_type, branch_id, professional_id, allocation, starts_at, ends_at, status
  ) values
    (h1, c1, 'home', 'accra', ama, 'selected', t2, t2 + interval '75 minutes', 'pending_approval'),
    (h2, c1, 'home', 'accra', ama, 'selected', t3, t3 + interval '75 minutes', 'awaiting_payment'),
    (h3, c1, 'home', 'accra', ama, 'selected', t4, t4 + interval '75 minutes', 'confirmed'),
    (h4, c1, 'home', 'accra', ama, 'selected', t5, t5 + interval '75 minutes', 'cancelled'),
    (x, c2, 'walk-in', 'accra', ama, 'selected', t6, t6 + interval '75 minutes', 'held'),
    (w_soon, c1, 'walk-in', 'accra', kojo, 'selected', soon, soon + interval '75 minutes', 'confirmed');
  insert into public.appointment_services (
    appointment_id, service_id, service_name, price_ghs, currency, duration_minutes, buffer_minutes
  )
  select id, 'svc_mink_lash_extensions', 'Mink lash extensions', 200, 'GHS', 60, 15
  from unnest(array[h1, h2, h3, h4, x, w_soon]) id;
  insert into public.appointment_payments (
    appointment_id, state, approved_at, verified_at, provider, provider_event
  ) values
    (h1, 'not_required', null, null, null, null),
    (h2, 'awaiting', moment - interval '5 minutes', null, null, null),
    (h3, 'verified', moment - interval '1 hour', moment - interval '30 minutes', 'r3-synthetic', 'r3-h3-verified'),
    (h4, 'not_required', null, null, null, null),
    (x, 'not_required', null, null, null, null),
    (w_soon, 'not_required', null, null, null, null);
  insert into public.appointment_home_visits (appointment_id, address, landmark)
  select id, '12 Test Street', 'Near the market'
  from unnest(array[h1, h2, h3, h4]) id;
  insert into public.appointment_occupancy (appointment_id, professional_id, occupied, expires_at) values
    (h2, ama, tstzrange(t3, t3 + interval '75 minutes', '[)'), moment + interval '60 minutes'),
    (h3, ama, tstzrange(t4, t4 + interval '75 minutes', '[)'), null),
    (x, ama, tstzrange(t6, t6 + interval '75 minutes', '[)'), moment - interval '1 minute'),
    (w_soon, kojo, tstzrange(soon, soon + interval '75 minutes', '[)'), null);
  insert into public.r3_ids (label, id, person, starts_at) values
    ('h1', h1, ama, t2),
    ('h2', h2, ama, t3),
    ('h3', h3, ama, t4),
    ('h4', h4, ama, t5),
    ('x', x, ama, t6),
    ('soon', w_soon, kojo, soon);
end
$r3$;

insert into public.r3_snapshots (label, fingerprint, fixture_rows)
select 'baseline', public._r3_fingerprint(), public._r3_rows(array['h1', 'h2', 'h3', 'h4', 'x', 'soon', 'w1']);

-- ---------------------------------------------------------------------------
-- C0: write-counter calibration. A real insert into public.appointments inside a
-- subtransaction that is rolled back must still raise the observed counter by 1.
-- ---------------------------------------------------------------------------

do $r3$
declare
  fp_before jsonb := public._r3_fingerprint();
  w_before jsonb := public._r3_writes();
  w_after jsonb;
  fp_after jsonb;
  inserted bigint;
  starts timestamptz := pg_catalog.clock_timestamp() + interval '3 days';
begin
  begin
    perform private.allow_booking_write();
    insert into public.appointments (
      customer_id, visit_type, branch_id, professional_id, allocation, starts_at, ends_at, status
    ) values (
      '55555555-5555-4555-8555-555555555555', 'walk-in', 'accra', null, 'anyone', starts, starts + interval '75 minutes', 'draft'
    );
    raise exception 'r3 calibration rollback';
  exception
    when others then
      if sqlerrm <> 'r3 calibration rollback' then
        raise;
      end if;
  end;
  w_after := public._r3_writes();
  fp_after := public._r3_fingerprint();
  inserted := public._r3_delta(w_before, w_after, 'appointments', 0);
  insert into public.r3_results (
    test_id, category, db_role, expected_state, actual_state, expected_message, actual_message,
    booking_writes, booking_write_total, other_write_total, fingerprint_equal, ok, detail
  ) values (
    'C0', 'calibration', 'owner', 'P0001', 'P0001', 'r3 calibration rollback', 'r3 calibration rollback',
    jsonb_build_object('before', w_before -> 'booking', 'after', w_after -> 'booking'),
    (w_after ->> 'booking_total')::bigint - (w_before ->> 'booking_total')::bigint,
    (w_after ->> 'other_total')::bigint - (w_before ->> 'other_total')::bigint,
    fp_after = fp_before,
    inserted = 1 and fp_after = fp_before,
    format('appointments inserts observed after rollback: %s (expected 1)', inserted)
  );
end
$r3$;

-- ---------------------------------------------------------------------------
-- A: home cancellation by the owning customer is refused
-- ---------------------------------------------------------------------------

select public._r3_probe('A1', 'home-cancel', '55555555-5555-4555-8555-555555555555', 'authenticated', 'authenticated',
  format('select public.cancel_my_appointment(%L)', (select id from public.r3_ids where label = 'h1')),
  'P0001', 'home service cancellation is not available');
select public._r3_probe('A2', 'home-cancel', '55555555-5555-4555-8555-555555555555', 'authenticated', 'authenticated',
  format('select public.cancel_my_appointment(%L)', (select id from public.r3_ids where label = 'h2')),
  'P0001', 'home service cancellation is not available');
select public._r3_probe('A3', 'home-cancel', '55555555-5555-4555-8555-555555555555', 'authenticated', 'authenticated',
  format('select public.cancel_my_appointment(%L)', (select id from public.r3_ids where label = 'h3')),
  'P0001', 'home service cancellation is not available');
select public._r3_probe('A4', 'home-cancel', '55555555-5555-4555-8555-555555555555', 'authenticated', 'authenticated',
  format('select public.cancel_my_appointment(%L)', (select id from public.r3_ids where label = 'h4')),
  'P0001', 'home service cancellation is not available');

-- ---------------------------------------------------------------------------
-- B: callers who are not the owner, or not a valid signed-in customer
-- ---------------------------------------------------------------------------

select public._r3_probe('B1', 'unauthorized-cancel', '66666666-6666-4666-8666-666666666666', 'authenticated', 'authenticated',
  format('select public.cancel_my_appointment(%L)', (select id from public.r3_ids where label = 'h2')),
  'P0001', 'not authorized');
select public._r3_probe('B2', 'unauthorized-cancel', '66666666-6666-4666-8666-666666666666', 'authenticated', 'authenticated',
  format('select public.cancel_my_appointment(%L)', (select id from public.r3_ids where label = 'w1')),
  'P0001', 'not authorized');
select public._r3_probe('B3', 'unauthorized-cancel', '55555555-5555-4555-8555-555555555555', 'authenticated', 'authenticated',
  $$select public.cancel_my_appointment('dddddddd-0000-4000-8000-000000000000')$$,
  'P0001', 'not authorized');
select public._r3_probe('B4', 'unauthorized-cancel', '55555555-5555-4555-8555-555555555555', 'authenticated', 'anon',
  format('select public.cancel_my_appointment(%L)', (select id from public.r3_ids where label = 'h2')),
  'P0001', 'not authorized');
select public._r3_probe('B5', 'unauthorized-cancel', null, 'authenticated', null,
  format('select public.cancel_my_appointment(%L)', (select id from public.r3_ids where label = 'h2')),
  'P0001', 'not authorized');

-- ---------------------------------------------------------------------------
-- C: anonymous and service-role callers cannot execute the cancel RPC
-- ---------------------------------------------------------------------------

select public._r3_probe('C1', 'role-cancel', null, 'anon', null,
  format('select public.cancel_my_appointment(%L)', (select id from public.r3_ids where label = 'h2')),
  '42501', 'permission denied for function cancel_my_appointment');
select public._r3_probe('C2', 'role-cancel', null, 'service_role', 'service_role',
  format('select public.cancel_my_appointment(%L)', (select id from public.r3_ids where label = 'h2')),
  '42501', 'permission denied for function cancel_my_appointment');

-- ---------------------------------------------------------------------------
-- D: the generic reservation path refuses home service before any write
-- D1 targets slot s6, which holds the expired walk-in hold x. Without the guard,
-- private.release_expired_booking_holds() would release x first.
-- ---------------------------------------------------------------------------

select public._r3_probe('D1', 'home-reserve', null, null, null,
  format(
    'select private.reserve_booking(%L, %L, %L, %L, %L, %L, %L, %L, null, null)',
    '55555555-5555-4555-8555-555555555555', 'accra', 'svc_mink_lash_extensions',
    (select person from public.r3_ids where label = 'ama'), (select starts_at from public.r3_ids where label = 's6'),
    'home', '12 Test Street', 'Near the market'),
  'P0001', 'home service requests cannot use the generic reservation path');
select public._r3_probe('D2', 'home-reserve', null, null, null,
  format(
    'select private.reserve_booking(%L, %L, %L, %L, %L, null, %L, %L, null, null)',
    '55555555-5555-4555-8555-555555555555', 'accra', 'svc_mink_lash_extensions',
    (select person from public.r3_ids where label = 'ama'), (select starts_at from public.r3_ids where label = 's6'),
    '12 Test Street', 'Near the market'),
  'P0001', 'home service requests cannot use the generic reservation path');
select public._r3_probe('D3', 'home-reserve', null, null, null,
  format(
    'select private.reserve_booking(%L, %L, %L, %L, %L, %L, null, null, null, null)',
    '55555555-5555-4555-8555-555555555555', 'accra', 'svc_mink_lash_extensions',
    (select person from public.r3_ids where label = 'ama'), (select starts_at from public.r3_ids where label = 's6'),
    'HOME'),
  'P0001', 'choose a walk-in visit or a home service');
select public._r3_probe('D4', 'home-reserve', null, null, null,
  format(
    'select private.reserve_booking(null, %L, %L, %L, %L, %L, null, null, null, null)',
    'accra', 'svc_mink_lash_extensions',
    (select person from public.r3_ids where label = 'ama'), (select starts_at from public.r3_ids where label = 's6'),
    'walk-in'),
  'P0001', 'not authorized');

select public._r3_probe('D5a', 'api-reserve', '55555555-5555-4555-8555-555555555555', 'authenticated', 'authenticated',
  format(
    'select private.reserve_booking(%L, %L, %L, %L, %L, %L, null, null, null, null)',
    '55555555-5555-4555-8555-555555555555', 'accra', 'svc_mink_lash_extensions',
    (select person from public.r3_ids where label = 'ama'), (select starts_at from public.r3_ids where label = 's8'), 'walk-in'),
  '42501', 'permission denied for schema private');
select public._r3_probe('D5b', 'api-reserve', null, 'anon', null,
  format(
    'select private.reserve_booking(%L, %L, %L, %L, %L, %L, null, null, null, null)',
    '55555555-5555-4555-8555-555555555555', 'accra', 'svc_mink_lash_extensions',
    (select person from public.r3_ids where label = 'ama'), (select starts_at from public.r3_ids where label = 's8'), 'walk-in'),
  '42501', 'permission denied for schema private');
select public._r3_probe('D5c', 'api-reserve', null, 'service_role', 'service_role',
  format(
    'select private.reserve_booking(%L, %L, %L, %L, %L, %L, null, null, null, null)',
    '55555555-5555-4555-8555-555555555555', 'accra', 'svc_mink_lash_extensions',
    (select person from public.r3_ids where label = 'ama'), (select starts_at from public.r3_ids where label = 's8'), 'walk-in'),
  '42501', 'permission denied for schema private');

select public._r3_probe('D6a', 'closed-home-request', '55555555-5555-4555-8555-555555555555', 'authenticated', 'authenticated',
  format(
    'select public.create_home_request(%L, %L, %L, %L, %L, %L, null, null)',
    'accra', 'svc_mink_lash_extensions', (select person from public.r3_ids where label = 'ama'),
    (select starts_at from public.r3_ids where label = 's8'), '12 Test Street', 'Near the market'),
  '42501', 'permission denied for function create_home_request');
select public._r3_probe('D6b', 'closed-home-request', null, 'anon', null,
  format(
    'select public.create_home_request(%L, %L, %L, %L, %L, %L, null, null)',
    'accra', 'svc_mink_lash_extensions', (select person from public.r3_ids where label = 'ama'),
    (select starts_at from public.r3_ids where label = 's8'), '12 Test Street', 'Near the market'),
  '42501', 'permission denied for function create_home_request');
select public._r3_probe('D6c', 'closed-home-request', null, 'service_role', 'service_role',
  format(
    'select public.create_home_request(%L, %L, %L, %L, %L, %L, null, null)',
    'accra', 'svc_mink_lash_extensions', (select person from public.r3_ids where label = 'ama'),
    (select starts_at from public.r3_ids where label = 's8'), '12 Test Street', 'Near the market'),
  '42501', 'permission denied for function create_home_request');

-- G5: API roles cannot write the booking tables directly.
select public._r3_probe('G5a', 'direct-write', '55555555-5555-4555-8555-555555555555', 'authenticated', 'authenticated',
  format(
    'insert into public.appointments (customer_id, visit_type, branch_id, professional_id, allocation, starts_at, ends_at, status) values (%L, %L, %L, %L, %L, %L, %L, %L)',
    '55555555-5555-4555-8555-555555555555', 'home', 'accra', (select person from public.r3_ids where label = 'ama'), 'selected',
    (select starts_at from public.r3_ids where label = 's8'), (select starts_at + interval '75 minutes' from public.r3_ids where label = 's8'), 'pending_approval'),
  '42501', 'permission denied for table appointments');
select public._r3_probe('G5b', 'direct-write', '55555555-5555-4555-8555-555555555555', 'authenticated', 'authenticated',
  format('delete from public.appointment_occupancy where appointment_id = %L', (select id from public.r3_ids where label = 'h2')),
  '42501', 'permission denied for table appointment_occupancy');
select public._r3_probe('G5c', 'direct-write', '55555555-5555-4555-8555-555555555555', 'authenticated', 'authenticated',
  format('update public.appointment_payments set state = %L where appointment_id = %L', 'not_required', (select id from public.r3_ids where label = 'h2')),
  '42501', 'permission denied for table appointment_payments');

-- D1X: the expired walk-in hold x is still held with its occupancy after every
-- rejected reservation, so release_expired_booking_holds() did not commit work.
do $r3$
declare
  passed boolean;
  x uuid := (select id from public.r3_ids where label = 'x');
begin
  passed := (select status = 'held' from public.appointments where id = x)
    and exists (
      select 1 from public.appointment_occupancy
      where appointment_id = x and expires_at <= pg_catalog.clock_timestamp()
    )
    and not exists (
      select 1 from public.appointment_events where appointment_id = x and action = 'booking_expired'
    );
  insert into public.r3_results (test_id, category, db_role, ok, detail)
  values ('D1X', 'control', 'owner', coalesce(passed, false), 'expired hold x still held with occupancy and no booking_expired event');
end
$r3$;

insert into public.r3_snapshots (label, fingerprint, fixture_rows)
select 'after_rejections', public._r3_fingerprint(), public._r3_rows(array['h1', 'h2', 'h3', 'h4', 'x', 'soon', 'w1']);

do $r3$
declare
  passed boolean;
begin
  passed := (select fingerprint from public.r3_snapshots where label = 'after_rejections')
      = (select fingerprint from public.r3_snapshots where label = 'baseline')
    and (select fixture_rows from public.r3_snapshots where label = 'after_rejections')
      = (select fixture_rows from public.r3_snapshots where label = 'baseline');
  insert into public.r3_results (test_id, category, db_role, ok, detail)
  values ('H1', 'committed-state', 'owner', coalesce(passed, false), 'committed fingerprint and fixture rows after all rejections equal the baseline');
end
$r3$;

-- ---------------------------------------------------------------------------
-- G: installed function security from the catalog
-- ---------------------------------------------------------------------------

do $r3$
declare
  table_owner text := (select pg_get_userbyid(relowner) from pg_catalog.pg_class where oid = 'public.appointments'::regclass);
  cancel_oid oid := to_regprocedure('public.cancel_my_appointment(uuid)');
  reserve_oid oid := to_regprocedure('private.reserve_booking(uuid, text, text, uuid, timestamptz, text, text, text, text, text)');
  home_oid oid := to_regprocedure('public.create_home_request(text, text, uuid, timestamptz, text, text, text, text)');
  cancel_def text;
  reserve_def text;
  passed boolean;
  detail text;
  grantees text[];
begin
  -- G1a: cancel_my_appointment signature, placement, definer, search_path, owner
  select
    (select count(*) from pg_catalog.pg_proc where proname = 'cancel_my_appointment') = 1
      and n.nspname = 'public'
      and pg_get_function_identity_arguments(p.oid) = 'target_appointment uuid'
      and pg_get_function_result(p.oid) = 'uuid'
      and p.prosecdef
      and p.provolatile = 'v'
      and l.lanname = 'plpgsql'
      and p.proconfig = array['search_path=pg_catalog, public, private']::text[]
      and pg_get_userbyid(p.proowner) = table_owner
      and table_owner = 'allure_race',
    format('schema=%s args=%s result=%s secdef=%s volatile=%s lang=%s config=%s owner=%s table_owner=%s',
      n.nspname, pg_get_function_identity_arguments(p.oid), pg_get_function_result(p.oid), p.prosecdef,
      p.provolatile, l.lanname, p.proconfig, pg_get_userbyid(p.proowner), table_owner)
  into passed, detail
  from pg_catalog.pg_proc p
  join pg_catalog.pg_namespace n on n.oid = p.pronamespace
  join pg_catalog.pg_language l on l.oid = p.prolang
  where p.oid = cancel_oid;
  insert into public.r3_results (test_id, category, db_role, ok, detail) values ('G1a', 'catalog', 'owner', coalesce(passed, false), detail);

  -- G1b: reserve_booking signature, placement, definer, search_path, owner
  select
    (select count(*) from pg_catalog.pg_proc where proname = 'reserve_booking') = 1
      and n.nspname = 'private'
      and pg_get_function_identity_arguments(p.oid) = 'target_customer uuid, target_branch text, target_service text, requested_professional uuid, starts_at timestamp with time zone, visit_type text, home_address text, home_landmark text, home_gps text, home_notes text'
      and pg_get_function_result(p.oid) = 'uuid'
      and p.prosecdef
      and p.provolatile = 'v'
      and l.lanname = 'plpgsql'
      and p.proconfig = array['search_path=pg_catalog, public, private']::text[]
      and pg_get_userbyid(p.proowner) = table_owner,
    format('schema=%s args=%s result=%s secdef=%s volatile=%s lang=%s config=%s owner=%s',
      n.nspname, pg_get_function_identity_arguments(p.oid), pg_get_function_result(p.oid), p.prosecdef,
      p.provolatile, l.lanname, p.proconfig, pg_get_userbyid(p.proowner))
  into passed, detail
  from pg_catalog.pg_proc p
  join pg_catalog.pg_namespace n on n.oid = p.pronamespace
  join pg_catalog.pg_language l on l.oid = p.prolang
  where p.oid = reserve_oid;
  insert into public.r3_results (test_id, category, db_role, ok, detail) values ('G1b', 'catalog', 'owner', coalesce(passed, false), detail);

  -- G2a: cancel_my_appointment EXECUTE only for the owner and authenticated
  select array_agg(distinct coalesce(r.rolname, 'PUBLIC') order by coalesce(r.rolname, 'PUBLIC'))
  into grantees
  from pg_catalog.pg_proc p
  cross join lateral aclexplode(p.proacl) acl
  left join pg_catalog.pg_roles r on r.oid = acl.grantee
  where p.oid = cancel_oid and acl.privilege_type = 'EXECUTE';
  passed := grantees = array['allure_race', 'authenticated']::text[]
    and has_function_privilege('authenticated', cancel_oid, 'execute')
    and not has_function_privilege('anon', cancel_oid, 'execute')
    and not has_function_privilege('service_role', cancel_oid, 'execute');
  insert into public.r3_results (test_id, category, db_role, ok, detail)
  values ('G2a', 'catalog', 'owner', coalesce(passed, false), format('execute grantees=%s', grantees));

  -- G2b: reserve_booking EXECUTE only for the owner
  select array_agg(distinct coalesce(r.rolname, 'PUBLIC') order by coalesce(r.rolname, 'PUBLIC'))
  into grantees
  from pg_catalog.pg_proc p
  cross join lateral aclexplode(p.proacl) acl
  left join pg_catalog.pg_roles r on r.oid = acl.grantee
  where p.oid = reserve_oid and acl.privilege_type = 'EXECUTE';
  passed := grantees = array['allure_race']::text[]
    and not has_function_privilege('authenticated', reserve_oid, 'execute')
    and not has_function_privilege('anon', reserve_oid, 'execute')
    and not has_function_privilege('service_role', reserve_oid, 'execute');
  insert into public.r3_results (test_id, category, db_role, ok, detail)
  values ('G2b', 'catalog', 'owner', coalesce(passed, false), format('execute grantees=%s', grantees));

  -- G2c: the closed home-request RPC has no API-role or PUBLIC execute
  select array_agg(distinct coalesce(r.rolname, 'PUBLIC') order by coalesce(r.rolname, 'PUBLIC'))
  into grantees
  from pg_catalog.pg_proc p
  cross join lateral aclexplode(p.proacl) acl
  left join pg_catalog.pg_roles r on r.oid = acl.grantee
  where p.oid = home_oid and acl.privilege_type = 'EXECUTE';
  passed := home_oid is not null
    and not (grantees && array['PUBLIC', 'anon', 'authenticated', 'service_role']::text[])
    and not has_function_privilege('authenticated', home_oid, 'execute')
    and not has_function_privilege('anon', home_oid, 'execute')
    and not has_function_privilege('service_role', home_oid, 'execute');
  insert into public.r3_results (test_id, category, db_role, ok, detail)
  values ('G2c', 'catalog', 'owner', coalesce(passed, false), format('execute grantees=%s', grantees));

  -- G3: schema privileges for the API roles
  passed := not has_schema_privilege('anon', 'private', 'usage')
    and not has_schema_privilege('authenticated', 'private', 'usage')
    and not has_schema_privilege('service_role', 'private', 'usage')
    and not has_schema_privilege('anon', 'public', 'create')
    and not has_schema_privilege('authenticated', 'public', 'create')
    and not has_schema_privilege('service_role', 'public', 'create');
  insert into public.r3_results (test_id, category, db_role, ok, detail)
  values ('G3', 'catalog', 'owner', coalesce(passed, false), 'no private usage and no public create for anon, authenticated, service_role');

  -- G4a: installed cancel guard runs after ownership and before every mutation
  cancel_def := pg_get_functiondef(cancel_oid);
  passed := position('not authorized' in cancel_def) > 0
    and position('not authorized' in cancel_def) < position('home service cancellation is not available' in cancel_def)
    and position('home service cancellation is not available' in cancel_def) < position('that appointment cannot move to the requested status' in cancel_def)
    and position('home service cancellation is not available' in cancel_def) < position('cancellation is no longer available' in cancel_def)
    and position('home service cancellation is not available' in cancel_def) < position('perform private.allow_booking_write()' in cancel_def)
    and position('home service cancellation is not available' in cancel_def) < position('delete from public.appointment_occupancy' in cancel_def)
    and position('home service cancellation is not available' in cancel_def) < position('update public.appointment_payments' in cancel_def)
    and position('home service cancellation is not available' in cancel_def) < position('update public.appointments' in cancel_def)
    and position('home service cancellation is not available' in cancel_def) < position('perform private.record_booking_event' in cancel_def);
  insert into public.r3_results (test_id, category, db_role, ok, detail)
  values ('G4a', 'guard-ordering', 'owner', coalesce(passed, false), 'installed cancel_my_appointment: ownership, then home guard, then status/cutoff and writes');

  -- G4b: installed reserve guard runs before locks, hold release, and writes
  reserve_def := pg_get_functiondef(reserve_oid);
  passed := position('home service requests cannot use the generic reservation path' in reserve_def) > 0
    and position('if target_customer is null' in reserve_def) < position('home service requests cannot use the generic reservation path' in reserve_def)
    and position('home service requests cannot use the generic reservation path' in reserve_def) < position('perform private.lock_professional_writes()' in reserve_def)
    and position('home service requests cannot use the generic reservation path' in reserve_def) < position('perform private.release_expired_booking_holds()' in reserve_def)
    and position('home service requests cannot use the generic reservation path' in reserve_def) < position('perform private.allow_booking_write()' in reserve_def)
    and position('home service requests cannot use the generic reservation path' in reserve_def) < position('insert into public.appointments' in reserve_def)
    and position('home service requests cannot use the generic reservation path' in reserve_def) < position('insert into public.appointment_occupancy' in reserve_def);
  insert into public.r3_results (test_id, category, db_role, ok, detail)
  values ('G4b', 'guard-ordering', 'owner', coalesce(passed, false), 'installed reserve_booking: null customer, then home guard, then locks, hold release, and writes');
end
$r3$;

-- ---------------------------------------------------------------------------
-- E: walk-in cancellation regression
-- ---------------------------------------------------------------------------

-- E1: positive control. The owning customer cancels walk-in w1 (more than 12 hours ahead).
do $r3$
declare
  w1 uuid := (select id from public.r3_ids where label = 'w1');
  c1 uuid := '55555555-5555-4555-8555-555555555555';
  w_before jsonb;
  w_after jsonb;
  returned uuid;
  events_before bigint := (select count(*) from public.appointment_events where appointment_id = w1);
  passed boolean;
begin
  w_before := public._r3_writes();
  perform set_config('request.jwt.claim.sub', c1::text, true);
  perform set_config('request.jwt.claims', json_build_object('role', 'authenticated', 'sub', c1)::text, true);
  set local role authenticated;
  returned := public.cancel_my_appointment(w1);
  reset role;
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', '', true);
  w_after := public._r3_writes();
  passed := returned = w1
    and (select status = 'cancelled' from public.appointments where id = w1)
    and not exists (select 1 from public.appointment_occupancy where appointment_id = w1)
    and (select state = 'not_required' from public.appointment_payments where appointment_id = w1)
    and (select count(*) from public.appointment_events where appointment_id = w1) = events_before + 1
    and exists (
      select 1 from public.appointment_events
      where appointment_id = w1 and action = 'booking_cancelled' and actor_id = c1
        and previous_state ->> 'status' = 'confirmed' and new_state ->> 'status' = 'cancelled'
    )
    and public._r3_delta(w_before, w_after, 'appointments', 1) = 1
    and public._r3_delta(w_before, w_after, 'appointment_occupancy', 2) = 1
    and public._r3_delta(w_before, w_after, 'appointment_events', 0) = 1;
  insert into public.r3_results (
    test_id, category, db_role, jwt_role, expected_state, actual_state, booking_writes,
    booking_write_total, other_write_total, ok, detail
  ) values (
    'E1', 'positive-control', 'authenticated', 'authenticated', 'none', 'none',
    jsonb_build_object('before', w_before -> 'booking', 'after', w_after -> 'booking'),
    (w_after ->> 'booking_total')::bigint - (w_before ->> 'booking_total')::bigint,
    (w_after ->> 'other_total')::bigint - (w_before ->> 'other_total')::bigint,
    coalesce(passed, false),
    'walk-in cancel succeeded: status cancelled, occupancy deleted, payment not_required, one booking_cancelled event; counters rose'
  );
end
$r3$;

select public._r3_probe('E2', 'walk-in-cancel', '55555555-5555-4555-8555-555555555555', 'authenticated', 'authenticated',
  format('select public.cancel_my_appointment(%L)', (select id from public.r3_ids where label = 'soon')),
  'P0001', 'cancellation is no longer available');
select public._r3_probe('E3', 'walk-in-cancel', '55555555-5555-4555-8555-555555555555', 'authenticated', 'authenticated',
  format('select public.cancel_my_appointment(%L)', (select id from public.r3_ids where label = 'w1')),
  'P0001', 'that appointment cannot move to the requested status');

-- ---------------------------------------------------------------------------
-- F: walk-in reservation regression
-- ---------------------------------------------------------------------------

-- F1: positive control. A new walk-in confirmation at s7 succeeds. The same call
-- runs release_expired_booking_holds(), so the expired hold x is released now
-- (F1X), which shows that the D probes would have released it had they reached it.
do $r3$
declare
  c1 uuid := '55555555-5555-4555-8555-555555555555';
  ama uuid := (select person from public.r3_ids where label = 'ama');
  slot timestamptz := (select starts_at from public.r3_ids where label = 's7');
  x uuid := (select id from public.r3_ids where label = 'x');
  h2 uuid := (select id from public.r3_ids where label = 'h2');
  created uuid;
  w_before jsonb;
  w_after jsonb;
  passed boolean;
  released boolean;
begin
  w_before := public._r3_writes();
  perform set_config('request.jwt.claim.sub', c1::text, true);
  perform set_config('request.jwt.claims', json_build_object('role', 'authenticated', 'sub', c1)::text, true);
  set local role authenticated;
  created := public.confirm_walk_in_booking('accra', 'svc_mink_lash_extensions', ama, slot, 'aaaaaaaa-0000-4000-8000-000000000007');
  reset role;
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', '', true);
  w_after := public._r3_writes();
  insert into public.r3_ids (label, id, person, starts_at) values ('f1', created, ama, slot);
  passed := created is not null
    and (select visit_type = 'walk-in' and status = 'confirmed' and customer_id = c1 and professional_id = ama
           and starts_at = slot and ends_at = slot + interval '75 minutes'
         from public.appointments where id = created)
    and exists (
      select 1 from public.appointment_occupancy
      where appointment_id = created and professional_id = ama
        and occupied = tstzrange(slot, slot + interval '75 minutes', '[)') and expires_at is null
    )
    and (select state = 'not_required' from public.appointment_payments where appointment_id = created)
    and (select price_ghs = 200 and duration_minutes = 60 and buffer_minutes = 15 from public.appointment_services where appointment_id = created)
    and exists (
      select 1 from public.booking_submission_keys
      where customer_id = c1 and idempotency_key = 'aaaaaaaa-0000-4000-8000-000000000007' and appointment_id = created
    )
    and (select array_agg(action order by action) from public.appointment_events where appointment_id = created)
      = array['walk_in_confirmed', 'walk_in_held']::text[]
    and public._r3_delta(w_before, w_after, 'appointments', 0) = 1
    and public._r3_delta(w_before, w_after, 'appointment_occupancy', 0) = 1;
  released := (select status = 'expired' from public.appointments where id = x)
    and not exists (select 1 from public.appointment_occupancy where appointment_id = x)
    and exists (select 1 from public.appointment_events where appointment_id = x and action = 'booking_expired' and actor_id is null)
    and (select status = 'awaiting_payment' from public.appointments where id = h2)
    and exists (select 1 from public.appointment_occupancy where appointment_id = h2);
  insert into public.r3_results (
    test_id, category, db_role, jwt_role, expected_state, actual_state, booking_writes,
    booking_write_total, other_write_total, ok, detail
  ) values (
    'F1', 'positive-control', 'authenticated', 'authenticated', 'none', 'none',
    jsonb_build_object('before', w_before -> 'booking', 'after', w_after -> 'booking'),
    (w_after ->> 'booking_total')::bigint - (w_before ->> 'booking_total')::bigint,
    (w_after ->> 'other_total')::bigint - (w_before ->> 'other_total')::bigint,
    coalesce(passed, false),
    'walk-in confirmation: confirmed row, 75-minute occupancy without expiry, not_required payment, snapshot, submission key, held+confirmed events'
  );
  insert into public.r3_results (test_id, category, db_role, ok, detail)
  values ('F1X', 'control', 'authenticated', coalesce(released, false),
    'the same reservation released expired hold x (expired, occupancy gone, booking_expired event); h2 untouched');
end
$r3$;

select public._r3_probe('F2', 'walk-in-overlap', '66666666-6666-4666-8666-666666666666', 'authenticated', 'authenticated',
  format('select public.confirm_walk_in_booking(%L, %L, %L, %L, %L)',
    'accra', 'svc_mink_lash_extensions', (select person from public.r3_ids where label = 'ama'),
    (select starts_at from public.r3_ids where label = 's7'), 'aaaaaaaa-0000-4000-8000-000000000008'),
  'P0001', 'that time is no longer available');
select public._r3_probe('F3', 'walk-in-overlap', null, null, null,
  format(
    'select private.reserve_booking(%L, %L, %L, %L, %L, %L, null, null, null, null)',
    '66666666-6666-4666-8666-666666666666', 'accra', 'svc_mink_lash_extensions',
    (select person from public.r3_ids where label = 'ama'), (select starts_at from public.r3_ids where label = 's7'), 'walk-in'),
  'P0001', 'that time is no longer available');
select public._r3_probe('F4', 'exclusion-backstop', null, null, null,
  format('select public._r3_overlap_insert(%L, %L)',
    (select person from public.r3_ids where label = 'ama'), (select starts_at from public.r3_ids where label = 's7')),
  '23P01', 'conflicting key value violates exclusion constraint "appointment_occupancy_no_overlap"', false);

insert into public.r3_snapshots (label, fingerprint, fixture_rows)
select 'final', public._r3_fingerprint(), public._r3_rows(array['h1', 'h2', 'h3', 'h4', 'x', 'soon', 'w1', 'f1']);

do $r3$
declare
  failed text;
begin
  select string_agg(test_id, ', ' order by test_id) into failed from public.r3_results where not ok;
  if failed is not null then
    raise exception 'r3 home guards suite failed: %', failed;
  end if;
end
$r3$;

\echo home guards suite completed
