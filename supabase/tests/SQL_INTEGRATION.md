# Walk-in SQL integration

Use a disposable local database for the full sequence below. Do not point that sequence at staging or production.

## Staging rollback harness

`npm run staging:sql` prints the eligible and excluded files and does not contact a database. A later approved run can pass `--execute`. That command uses the staging session connection only. It refuses the production project `flepawrrvhmmeiwmhkui` before opening a session.

Before the first suite, the harness reads the database name, the 19 migration-history versions, the ledger filenames and checksums, application table counts, `auth.users` count, public execute grants, and test-helper objects. Any mismatch stops the run before `BEGIN`. Both `supabase_migrations.schema_migrations` and `private.staging_migration_ledger` must match the complete 19-file baseline, including `20261123120000_admin_list_managers_email_text.sql` with SHA-256 `2e122b7e016aa0cb67999eb083d3d0b5152f10e8c20e4c957c16c72398d252ea`.

Each eligible file then runs in its own session:

```text
\set ON_ERROR_STOP off
BEGIN;
-- one eligible SQL file
ROLLBACK;
```

`ON_ERROR_STOP` stays off so an assertion error still reaches `ROLLBACK`. A transaction aborted by that error accepts `ROLLBACK` and no further work. The harness reads the baseline again. A missing `ROLLBACK`, a changed count, grant, helper, auth-user count, or migration record stops the run. Caught permission failures stay inside the SQL file and do not commit.

Eligible files, in launch order:

1. `home_request_api_closed.sql`
2. `customer_profiles.sql`
3. `manager_management.sql`
4. `professional_management.sql`
5. `professional_scheduling.sql`
6. `professional_transfers.sql`
7. `professional_booking.sql`
8. `walk_in_booking.sql`
9. `walk_in_launch_operations.sql`

Race, concurrency, setup, check, synthetic-fixture, and deferred home-service files are excluded. They need committed rows, a second session, or a fresh database. The harness does not reset staging or edit migration files.

The database must already contain `auth.users`, `auth.uid()`, `auth.jwt()`, and the roles `anon`, `authenticated`, and `service_role`. Migration `20261106103000_admin_access.sql` stops when any of those are missing. This repository does not create that cluster.

Apply migrations with `psql -v ON_ERROR_STOP=1 -f`, as the database owner, in this order:

1. `supabase/migrations/20261103000000_service_catalogue.sql`
2. `supabase/migrations/20261106100000_branch_configuration.sql`
3. `supabase/migrations/20261106103000_admin_access.sql`
4. `supabase/migrations/20261106104500_service_management.sql`
5. `supabase/migrations/20261109130000_manager_management.sql`
6. `supabase/migrations/20261109140000_professional_management.sql`
7. `supabase/migrations/20261109150000_professional_scheduling.sql`
8. `supabase/migrations/20261111090922_professional_transfers.sql`
9. `supabase/migrations/20261111135940_shared_booking_foundation.sql`
10. `supabase/migrations/20261111144820_home_service_approval_reservation.sql`
11. `supabase/migrations/20261111151305_walk_in_booking_confirmation.sql`
12. `supabase/migrations/20261112081500_customer_profiles.sql`
13. `supabase/migrations/20261112083400_walk_in_booking_permissions.sql`
14. `supabase/migrations/20261116100000_service_confirmation.sql`
15. `supabase/migrations/20261116110000_walk_in_desk_operations.sql`
16. `supabase/migrations/20261116120000_walk_in_completion_guard.sql`
17. `supabase/migrations/20261116130000_studio_customer_directory.sql`
18. `supabase/migrations/20261116140000_close_home_request_api.sql`
19. `supabase/migrations/20261123120000_admin_list_managers_email_text.sql`

Leave out `supabase/migrations/20261106110000_booking_foundation.sql`.

Each launch run below needs its own fresh database with those 19 files applied. The suites insert the same disposable auth ids, so they cannot share one database. Run each file with `psql -v ON_ERROR_STOP=1 -f`. A concurrent step means two `psql` sessions at the same time. One session in a conflict pair is expected to fail. Run the check file after both sessions finish.

## Walk-in launch runs

1. `supabase/tests/home_request_api_closed.sql`
2. `supabase/tests/customer_profiles.sql`
3. `supabase/tests/manager_management.sql`, then `manager_race_holder.sql` together with `manager_race_waiter.sql`
4. `supabase/tests/professional_management.sql`, then `professional_race_holder.sql` together with `professional_race_waiter.sql`
5. `supabase/tests/professional_scheduling.sql`
6. `supabase/tests/professional_transfers.sql`
7. `supabase/tests/professional_booking.sql`, then `booking_race_setup.sql`, then two sessions of `booking_race_hold.sql`, then `booking_race_holder.sql` together with `booking_race_waiter.sql`, then `booking_race_exclude_holder.sql` together with `booking_race_exclude_waiter.sql`, then `booking_race_check.sql`
8. `supabase/tests/walk_in_booking.sql`, then `walk_in_race_a.sql` together with `walk_in_race_b.sql`, then `walk_in_dup_a.sql` together with `walk_in_dup_b.sql`, then `walk_in_race_check.sql`
9. `supabase/tests/walk_in_launch_operations.sql`

`synthetic_accounts.sql` and `synthetic_catalogue.sql` are optional fixtures. They are not part of this run. They refuse the production project ref.

## Deferred home-service runs

Do not run these for the walk-in launch. They keep the home scenarios, including every `create_home_request` call that used to run as `authenticated`. That call is denied until the home workflow grants execute again.

1. `supabase/tests/deferred/home/home_service_approval.sql`, then these pairs, then `home_race_check.sql`:
   - `home_approval_race_a.sql` and `home_approval_race_b.sql`
   - `home_transfer_block_holder.sql` and `home_transfer_block_waiter.sql`
   - `home_transfer_first_holder.sql` and `home_transfer_first_waiter.sql`
   - `home_payment_holder.sql` and `home_payment_waiter.sql`
2. `supabase/tests/deferred/home/shared_booking_home_requests.sql` after the historical shared-booking setup and after execute is granted again
3. `supabase/tests/deferred/home/pending_home_from_customer_api.sql` after `walk_in_booking.sql` reaches the pending-home fixture and after execute is granted again

The machine-readable copy of this order is `src/lib/supabase/sql-suites.ts`.
