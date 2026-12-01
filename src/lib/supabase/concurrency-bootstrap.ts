import { randomBytes } from "node:crypto"
import { existsSync, writeFileSync } from "node:fs"
import { join, resolve, sep } from "node:path"

import { applyApprovedMigrations, authStubContract, verifyApprovedMigrations } from "@/lib/supabase/concurrency-migrations"
import {
  assertDisposableTarget,
  cleanupCluster,
  disposableClusterDirectory,
  prepareCluster,
  requiredPostgresVersion,
  type ClusterCommand,
} from "@/lib/supabase/concurrency-target"
import {
  executeClusterCommand,
  resolvePostgresBinaries,
  runProcess,
  selectDisposablePort,
  type PostgresBinaries,
} from "@/lib/supabase/concurrency-process"
import type { MigrationFile } from "@/lib/supabase/staging-migrations"

export function requiredRlsRelations(files: readonly MigrationFile[]) {
  verifyApprovedMigrations(files)
  const pattern = /alter\s+table\s+((?:public|private)\.[a-z0-9_]+)\s+enable\s+row\s+level\s+security\s*;/gi
  const names = new Set<string>()
  for (const file of files) {
    for (const match of file.sql.matchAll(pattern)) {
      if (match[1]) names.add(match[1].toLowerCase())
    }
  }
  return [...names]
}

function migrationFilePath(directory: string, filename: string) {
  if (!/^\d{14}_[a-z0-9_]+\.sql$/.test(filename)) {
    throw new Error("A disposable migration filename is not approved.")
  }
  const root = resolve(directory)
  const path = resolve(root, filename)
  if (!path.toLowerCase().startsWith(`${root.toLowerCase()}${sep}`)) {
    throw new Error("A disposable migration escaped its directory.")
  }
  return path
}

export function bootstrapAssertionSql(relations: readonly string[], port: number) {
  if (!Number.isInteger(port) || port === 5432 || port < 1024) {
    throw new Error("Disposable races refuse the default PostgreSQL port.")
  }
  const literals = relations.map((relation) => {
    if (!/^(?:public|private)\.[a-z0-9_]+$/.test(relation)) {
      throw new Error("A bootstrap assertion referenced an unexpected relation.")
    }
    return `'${relation}'`
  })
  return `
do $allure_bootstrap$
declare
  missing text;
  home_open boolean;
  readiness_ok boolean;
  conflict_ok boolean;
begin
  if current_setting('server_version') not in ('17.11', '17.12')
    or current_database() <> 'allure_race_bootstrap'
    or host(inet_server_addr()) <> '127.0.0.1'
    or inet_server_port() <> ${port}
    or current_setting('listen_addresses') <> '127.0.0.1'
    or current_user <> 'allure_race'
  then
    raise exception 'bootstrap connected to an unexpected database';
  end if;

  if to_regnamespace('auth') is null
    or to_regnamespace('private') is null
    or to_regclass('auth.users') is null
    or to_regprocedure('auth.uid()') is null
    or to_regprocedure('auth.jwt()') is null
    or to_regclass('public.appointment_occupancy') is null
    or to_regclass('public.booking_submission_keys') is null
    or to_regclass('private.transfer_booking_readiness') is null
    or to_regprocedure('private.transfer_booking_conflicts(uuid,text,text,date)') is null
    or to_regprocedure('private.transfer_booking_guard(uuid,text,text,date)') is null
    or to_regprocedure('public.admin_list_managers()') is null
    or to_regprocedure('public.explain_booking_availability(text,text,uuid,timestamptz)') is null
    or to_regprocedure('private.explain_booking_slots(text,text,uuid,date)') is null
  then
    raise exception 'bootstrap is missing a required schema object';
  end if;

  if not exists (
    select 1
    from pg_constraint constraint_
    join pg_class index_class on index_class.oid = constraint_.conindid
    join pg_am access_method on access_method.oid = index_class.relam
    where constraint_.conname = 'appointment_occupancy_no_overlap'
      and constraint_.contype = 'x'
      and access_method.amname = 'gist'
  ) then
    raise exception 'appointment occupancy exclusion constraint is missing';
  end if;

  if not exists (
    select 1
    from pg_constraint constraint_
    where constraint_.conname = 'booking_submission_keys_pkey'
      and constraint_.contype = 'p'
  ) then
    raise exception 'booking submission idempotency constraint is missing';
  end if;

  select count(*) = 1
    and bool_and(mode = 'enforced')
    and bool_and(integration_id = 'allure_booking_conflict_v1')
    and bool_and(approved_definition = pg_get_functiondef('private.transfer_booking_conflicts(uuid,text,text,date)'::regprocedure))
    and bool_and(position('allure_booking_ledger_query' in approved_definition) > 0)
  into readiness_ok
  from private.transfer_booking_readiness;
  if readiness_ok is not true then
    raise exception 'the readiness singleton does not match the installed conflict guard';
  end if;

  select prosecdef
    and proconfig = array['search_path=pg_catalog']::text[]
  into conflict_ok
  from pg_proc
  where oid = 'private.transfer_booking_conflicts(uuid,text,text,date)'::regprocedure;
  if conflict_ok is not true then
    raise exception 'the conflict guard is not the approved definer';
  end if;

  select string_agg(relation, ', ' order by relation)
  into missing
  from unnest(array[${literals.join(", ")}]::text[]) relation
  where to_regclass(relation) is null
    or not (
      select class.relrowsecurity
      from pg_class class
      where class.oid = to_regclass(relation)
    );
  if missing is not null then
    raise exception 'row level security is missing for %', missing;
  end if;

  select exists (
    select 1
    from pg_proc proc
    join pg_namespace namespace on namespace.oid = proc.pronamespace
    cross join lateral aclexplode(coalesce(proc.proacl, acldefault('f', proc.proowner))) acl
    where namespace.nspname = 'public'
      and proc.proname = 'create' || '_' || 'home' || '_' || 'request'
      and pg_catalog.pg_get_function_identity_arguments(proc.oid)
        = 'text, text, uuid, timestamp with time zone, text, text, text, text'
      and acl.privilege_type = 'EXECUTE'
      and acl.grantee in (
        0,
        (select oid from pg_roles where rolname = 'anon'),
        (select oid from pg_roles where rolname = 'authenticated'),
        (select oid from pg_roles where rolname = 'service_role')
      )
  ) into home_open;
  if home_open then
    raise exception 'the home request API is still executable';
  end if;

  if has_schema_privilege('anon', 'private', 'usage')
    or has_schema_privilege('authenticated', 'private', 'usage')
    or has_schema_privilege('service_role', 'private', 'usage')
    or has_table_privilege('anon', 'public.booking_submission_keys', 'select')
    or has_table_privilege('authenticated', 'private.transfer_booking_readiness', 'select')
    or has_table_privilege('service_role', 'private.transfer_booking_readiness', 'select')
  then
    raise exception 'a security-sensitive grant remained open';
  end if;

  if (select count(*) from auth.users) <> 0
    or (select count(*) from public.appointments) <> 0
    or (select count(*) from public.appointment_occupancy) <> 0
    or (select count(*) from public.professionals) <> 0
    or (select count(*) from public.customer_profiles) <> 0
    or (select count(*) from public.booking_submission_keys) <> 0
  then
    raise exception 'bootstrap created synthetic customer or appointment fixtures';
  end if;

  if not exists (
    select 1
    from pg_proc
    where oid = 'public.admin_list_managers()'::regprocedure
      and pg_get_function_result(oid) like '%email text%'
  ) then
    raise exception 'manager listing email is not text';
  end if;
end
$allure_bootstrap$;

select 'bootstrap-ok'
  || '|' || (select count(*)::text from public.services)
  || '|' || (select count(*)::text from public.branches)
  || '|' || current_setting('data_directory');
`.trim()
}

export type BootstrapReport = {
  version: string
  port: number
  database: string
  dataDirectory: string
  applied: string[]
  failed: { filename: string; reason: string } | null
  assertions: string | null
  removed: boolean
}

function sqlError(error: unknown) {
  const message = error instanceof Error ? error.message : "migration failed"
  return message.length > 4000 ? message.slice(-4000) : message
}

async function psql(
  binaries: PostgresBinaries,
  env: NodeJS.ProcessEnv,
  port: number,
  database: string,
  extra: string[],
) {
  if (database !== "postgres" && database !== "allure_race_bootstrap") {
    throw new Error("Disposable bootstrap refuses an unexpected database name.")
  }
  assertDisposableTarget({ host: "127.0.0.1", port, database: "allure_race_bootstrap", user: "allure_race" })
  return runProcess(binaries.psql, [
    "-h",
    "127.0.0.1",
    "-p",
    String(port),
    "-U",
    "allure_race",
    "-d",
    database,
    "-X",
    "-v",
    "ON_ERROR_STOP=1",
    ...extra,
  ], 120000, env)
}

export async function runDisposableBootstrap(
  binDirectory: string,
  directoryId: string,
  migrationsDirectory: string,
  files: readonly MigrationFile[],
  authStubSql: string,
): Promise<BootstrapReport> {
  const approved = verifyApprovedMigrations(files)
  const stub = authStubContract(authStubSql)
  const relations = requiredRlsRelations(approved)
  const binaries = await resolvePostgresBinaries(binDirectory)
  const port = await selectDisposablePort()
  const directory = disposableClusterDirectory(directoryId)
  const target = assertDisposableTarget({
    host: "127.0.0.1",
    port,
    database: "allure_race_bootstrap",
    user: "allure_race",
  })
  const env: NodeJS.ProcessEnv = { ...process.env }
  for (const key of Object.keys(env)) {
    if (/password|secret|supabase|database_url|pgpassword/i.test(key)) delete env[key]
  }
  env.PGHOST = "127.0.0.1"
  env.PGPORT = String(port)
  env.PGUSER = "allure_race"
  env.PGDATABASE = "allure_race_bootstrap"
  const pathKey = Object.keys(env).find((key) => key.toLowerCase() === "path") ?? "PATH"
  env[pathKey] = `${binaries.directory}${sep}${env[pathKey] ?? ""}`
  delete env.PGSERVICE
  delete env.PGSERVICEFILE
  const run = (command: ClusterCommand) => executeClusterCommand(binaries, command, env).then(() => undefined)
  let report: BootstrapReport | null = null
  try {
    await prepareCluster(target, directory, requiredPostgresVersion, run)
    const pgpass = join(directory, "pgpass.conf")
    if (!existsSync(pgpass)) writeFileSync(pgpass, "")
    env.PGPASSFILE = pgpass
    const identity = await psql(binaries, env, port, "postgres", [
      "-At",
      "-F",
      "|",
      "-c",
      "select version(), current_database(), host(inet_server_addr()), inet_server_port()::text, current_setting('listen_addresses'), current_setting('data_directory'), current_user",
    ])
    const identityLine = identity.split(/\r?\n/).map((entry) => entry.trim()).find((entry) => /^PostgreSQL 17\.(?:11|12)/.test(entry)) ?? ""
    const [version, database, address, serverPort, listen, dataDirectory, user] = identityLine.split("|").map((field) => field.trim())
    if (!version || address !== "127.0.0.1" || serverPort !== String(port) || listen !== "127.0.0.1" || user !== "allure_race" || database !== "postgres") {
      throw new Error("The disposable cluster is not an isolated PostgreSQL 17.11/17.12 server.")
    }
    if (resolve(dataDirectory ?? "").toLowerCase() !== resolve(directory).toLowerCase()) {
      throw new Error("The disposable cluster is not using its temporary data directory.")
    }
    await runProcess(binaries.createdb, ["-h", "127.0.0.1", "-p", String(port), "-U", "allure_race", "allure_race_bootstrap"], 30000, env)
    const stubPath = join(directory, "auth-stub.sql")
    writeFileSync(stubPath, stub)
    try {
      await psql(binaries, env, port, "allure_race_bootstrap", ["--single-transaction", "-f", stubPath])
    } catch (error) {
      report = {
        version,
        port,
        database: "allure_race_bootstrap",
        dataDirectory: resolve(directory),
        applied: [],
        failed: { filename: "auth-stub.sql", reason: sqlError(error) },
        assertions: null,
        removed: false,
      }
      return report
    }
    const migration = await applyApprovedMigrations(approved, async (file) => {
      await psql(binaries, env, port, "allure_race_bootstrap", [
        "--single-transaction",
        "-f",
        migrationFilePath(migrationsDirectory, file.filename),
      ])
    })
    if (migration.failed) {
      report = {
        version,
        port,
        database: "allure_race_bootstrap",
        dataDirectory: resolve(directory),
        applied: migration.applied,
        failed: { filename: migration.failed.filename, reason: sqlError(new Error(migration.failed.reason)) },
        assertions: null,
        removed: false,
      }
      return report
    }
    const assertionPath = join(directory, "bootstrap-assert.sql")
    writeFileSync(assertionPath, bootstrapAssertionSql(relations, port))
    const assertion = await psql(binaries, env, port, "allure_race_bootstrap", [
      "-At",
      "-v",
      "ON_ERROR_STOP=1",
      "-f",
      assertionPath,
    ])
    const summary = assertion.split(/\r?\n/).map((entry) => entry.trim()).find((entry) => entry.startsWith("bootstrap-ok|")) ?? ""
    const recordedDirectory = summary.split("|").at(-1) ?? ""
    if (!summary.startsWith("bootstrap-ok|") || resolve(recordedDirectory).toLowerCase() !== resolve(directory).toLowerCase()) {
      throw new Error("Bootstrap assertions did not confirm the temporary data directory.")
    }
    report = {
      version,
      port,
      database: "allure_race_bootstrap",
      dataDirectory: resolve(directory),
      applied: migration.applied,
      failed: null,
      assertions: summary,
      removed: false,
    }
  } finally {
    await cleanupCluster(directory, run)
    if (report) report.removed = !existsSync(directory)
  }
  if (!report) throw new Error("The disposable bootstrap did not finish.")
  return report
}

export function bootstrapDirectoryId() {
  return `phase5d-${randomBytes(4).toString("hex")}`
}
