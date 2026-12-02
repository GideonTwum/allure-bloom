-- Phase 5H.4a-R3-B: separate-session verifier for home_service_guards.sql.
-- DISPOSABLE LOCAL CLUSTER ONLY. Never run this file against staging or production.
-- scripts/run-home-guards-suite.ts runs it in a new psql session after the suite
-- session has exited, so every value read here is committed state seen by a
-- different backend. Nothing in this file writes.

\set ON_ERROR_STOP on
set statement_timeout = '20s';
set lock_timeout = '5s';
set idle_in_transaction_session_timeout = '60s';
set default_transaction_read_only = on;

select pg_catalog.set_config('r3.expected_sysid', :'expected_sysid', false);
select pg_catalog.set_config('r3.expected_port', :'expected_port', false);

do $r3$
declare
  expected text[] := array[
    'C0', 'A1', 'A2', 'A3', 'A4', 'B1', 'B2', 'B3', 'B4', 'B5', 'C1', 'C2',
    'D1', 'D2', 'D3', 'D4', 'D5a', 'D5b', 'D5c', 'D6a', 'D6b', 'D6c', 'G5a', 'G5b', 'G5c',
    'D1X', 'H1', 'G1a', 'G1b', 'G2a', 'G2b', 'G2c', 'G3', 'G4a', 'G4b',
    'E1', 'E2', 'E3', 'F1', 'F1X', 'F2', 'F3', 'F4'
  ];
  zero_write_probes text[] := array[
    'A1', 'A2', 'A3', 'A4', 'B1', 'B2', 'B3', 'B4', 'B5', 'C1', 'C2',
    'D1', 'D2', 'D3', 'D4', 'D5a', 'D5b', 'D5c', 'D6a', 'D6b', 'D6c', 'G5a', 'G5b', 'G5c',
    'E2', 'E3', 'F2', 'F3'
  ];
  problem text;
  baseline jsonb;
  after_rejections jsonb;
  final_snapshot jsonb;
  current_fp jsonb;
  baseline_rows jsonb;
  current_rows jsonb;
  fixture_label text;
begin
  if current_database() <> 'allure_race_home_guards'
    or current_user <> 'allure_race'
    or host(inet_server_addr()) <> '127.0.0.1'
    or inet_server_port() in (5432, 5433)
    or inet_server_port()::text <> current_setting('r3.expected_port')
    or current_setting('listen_addresses') <> '127.0.0.1'
    or current_setting('server_version') <> '17.12'
    or (select system_identifier::text from pg_catalog.pg_control_system()) <> current_setting('r3.expected_sysid')
    or to_regclass('public.r3_results') is null
  then
    raise exception 'r3 check refuses this database';
  end if;

  -- Every expected result was committed, and nothing else.
  select string_agg(t, ', ') into problem
  from unnest(expected) t
  where not exists (select 1 from public.r3_results r where r.test_id = t);
  if problem is not null then
    raise exception 'r3 check: missing committed results: %', problem;
  end if;
  select string_agg(r.test_id, ', ') into problem
  from public.r3_results r
  where not (r.test_id = any(expected));
  if problem is not null then
    raise exception 'r3 check: unexpected results: %', problem;
  end if;
  select string_agg(r.test_id, ', ' order by r.test_id) into problem
  from public.r3_results r where not r.ok;
  if problem is not null then
    raise exception 'r3 check: failed results: %', problem;
  end if;

  -- Rejection evidence is recorded separately and each kind is present.
  select string_agg(r.test_id, ', ' order by r.test_id) into problem
  from public.r3_results r
  where r.test_id = any(zero_write_probes)
    and (r.actual_state is distinct from r.expected_state
      or r.actual_message is distinct from r.expected_message
      or r.booking_write_total is distinct from 0
      or r.other_write_total is distinct from 0
      or r.fingerprint_equal is not true);
  if problem is not null then
    raise exception 'r3 check: rejection evidence incomplete for %', problem;
  end if;
  if (select booking_write_total from public.r3_results where test_id = 'C0') < 1
    or (select booking_write_total from public.r3_results where test_id = 'E1') < 1
    or (select booking_write_total from public.r3_results where test_id = 'F1') < 1
    or (select fingerprint_equal from public.r3_results where test_id = 'F4') is not true
    or (select actual_state from public.r3_results where test_id = 'F4') <> '23P01'
  then
    raise exception 'r3 check: calibration or positive controls did not register';
  end if;

  -- Committed state, recomputed by this backend.
  select fingerprint, fixture_rows into baseline, baseline_rows from public.r3_snapshots where label = 'baseline';
  select fingerprint into after_rejections from public.r3_snapshots where label = 'after_rejections';
  select fingerprint into final_snapshot from public.r3_snapshots where label = 'final';
  if baseline is null or after_rejections is null or final_snapshot is null then
    raise exception 'r3 check: a snapshot is missing';
  end if;
  if after_rejections <> baseline then
    raise exception 'r3 check: committed booking state changed during the rejection probes';
  end if;
  current_fp := public._r3_fingerprint();
  if current_fp <> final_snapshot then
    raise exception 'r3 check: committed state differs from the suite final snapshot';
  end if;

  -- The protected home rows and the inside-cutoff walk-in are byte-identical to the baseline.
  current_rows := public._r3_rows(array['h1', 'h2', 'h3', 'h4', 'soon']);
  foreach fixture_label in array array['h1', 'h2', 'h3', 'h4', 'soon'] loop
    if current_rows -> fixture_label is distinct from baseline_rows -> fixture_label then
      raise exception 'r3 check: fixture % changed: baseline % current %', fixture_label, baseline_rows -> fixture_label, current_rows -> fixture_label;
    end if;
  end loop;

  -- Exact net change from baseline to now: E1 cancel, F1 confirm, and the F1 release of x.
  if (current_fp -> 'appointments' ->> 'rows')::bigint - (baseline -> 'appointments' ->> 'rows')::bigint <> 1
    or (current_fp -> 'appointment_services' ->> 'rows')::bigint - (baseline -> 'appointment_services' ->> 'rows')::bigint <> 1
    or (current_fp -> 'appointment_home_visits' ->> 'rows')::bigint - (baseline -> 'appointment_home_visits' ->> 'rows')::bigint <> 0
    or (current_fp -> 'appointment_payments' ->> 'rows')::bigint - (baseline -> 'appointment_payments' ->> 'rows')::bigint <> 1
    or (current_fp -> 'appointment_occupancy' ->> 'rows')::bigint - (baseline -> 'appointment_occupancy' ->> 'rows')::bigint <> -1
    or (current_fp -> 'appointment_events' ->> 'rows')::bigint - (baseline -> 'appointment_events' ->> 'rows')::bigint <> 4
    or (current_fp -> 'booking_submission_keys' ->> 'rows')::bigint - (baseline -> 'booking_submission_keys' ->> 'rows')::bigint <> 1
  then
    raise exception 'r3 check: unexpected net change baseline % current %', baseline, current_fp;
  end if;

  -- Home invariants.
  if (select count(*) from public.appointments where visit_type = 'home') <> 4
    or exists (
      select 1 from public.appointment_occupancy occupancy
      join public.appointments appointment on appointment.id = occupancy.appointment_id
      where appointment.visit_type = 'home'
        and appointment.id not in (select id from public.r3_ids where label in ('h2', 'h3'))
    )
    or exists (
      select 1 from public.appointment_events event
      join public.appointments appointment on appointment.id = event.appointment_id
      where appointment.visit_type = 'home'
    )
  then
    raise exception 'r3 check: a home appointment gained occupancy or events';
  end if;

  -- Walk-in outcomes.
  if (select status from public.appointments where id = (select id from public.r3_ids where label = 'w1')) <> 'cancelled'
    or (select status from public.appointments where id = (select id from public.r3_ids where label = 'f1')) <> 'confirmed'
    or (select status from public.appointments where id = (select id from public.r3_ids where label = 'x')) <> 'expired'
    or (select status from public.appointments where id = (select id from public.r3_ids where label = 'soon')) <> 'confirmed'
  then
    raise exception 'r3 check: walk-in outcomes differ';
  end if;

  -- No open or prepared work remains in the database.
  if exists (select 1 from pg_catalog.pg_prepared_xacts)
    or exists (
      select 1 from pg_catalog.pg_stat_activity
      where datname = current_database() and pid <> pg_backend_pid() and state like 'idle in transaction%'
    )
  then
    raise exception 'r3 check: open or prepared transactions remain';
  end if;
end
$r3$;

\echo home guards check passed
