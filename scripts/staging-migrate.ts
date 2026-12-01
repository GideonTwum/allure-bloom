import { spawnSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

import { isProductionSupabaseTarget, productionProjectRef } from "@/lib/supabase/isolated"
import { obsoleteBookingFoundation, localMigrationOrder } from "@/lib/supabase/migration-order"
import { parseEnvFile, assertStagingConfiguration, stagingProjectRef } from "@/lib/supabase/staging"
import {
  inspectionSql,
  ledgerSql,
  loadApprovedMigrations,
  parseInspection,
  planStagingMigrations,
  relationsFromMigrations,
  stagingApplyScript,
  stagingDatabaseTarget,
  stagingSessionConnection,
  type LedgerRow,
} from "@/lib/supabase/staging-migrations"

const root = fileURLToPath(new URL("..", import.meta.url))
const apply = process.argv.includes("--apply")
const env = parseEnvFile(readFileSync(fileURLToPath(new URL("../.env.staging.local", import.meta.url)), "utf8"))
const files = loadApprovedMigrations(fileURLToPath(new URL("../supabase/migrations/", import.meta.url)))

console.log(apply ? "Staging migration apply." : "Staging migration dry run. No migration will be applied.")
console.log(`Approved migrations: ${files.length}`)
console.log(`Excluded: ${obsoleteBookingFoundation}`)
if (files.map((file) => file.filename).join("\n") !== localMigrationOrder.join("\n")) {
  throw new Error("The approved migration list is not unique or is out of order.")
}

assertStagingConfiguration(env)
const databaseUrl = env.ALLURE_TEST_DATABASE_URL?.trim() ?? ""
if (!databaseUrl || isProductionSupabaseTarget(databaseUrl)) {
  throw new Error("Staging migrations require the staging database URL. No database was contacted.")
}
const identity = stagingDatabaseTarget({
  ALLURE_TEST_DATABASE_URL: databaseUrl,
  ALLURE_TEST_SUPABASE_URL: env.ALLURE_TEST_SUPABASE_URL,
})
if (identity.ref !== stagingProjectRef) {
  throw new Error("Staging migrations must use the staging Supabase database.")
}
const connection = stagingSessionConnection(databaseUrl)
const route = connection.host.endsWith(".pooler.supabase.com") ? "session pooler" : "direct database host"
console.log(
  `Destination reference: ${identity.ref}; database=${connection.database}; port=${connection.port}; sslmode=${connection.sslmode}; route=${route}`,
)

const inspected = JSON.parse(queryDatabase(databaseUrl, inspectionSql(relationsFromMigrations(files)))) as Record<string, unknown>
const inspection = parseInspection(inspected)
const sessionIdentity = [inspection.currentUser, inspection.sessionUser, inspection.backendUser, inspection.databaseName].join(" ")
if (sessionIdentity.includes(productionProjectRef)) {
  console.log("Blocked: the connected database session names the production project.")
  console.log("No database writes were made.")
  process.exit(1)
}
const ledger = inspection.ledgerPresent ? ledgerRows(queryDatabase(databaseUrl, ledgerSql())) : []
const plan = planStagingMigrations(files, inspection, ledger)
console.log(`Database name: ${inspection.databaseName || "unknown"}`)
console.log(`Database role: ${inspection.currentUser || "unknown"}`)
console.log(`Session user: ${inspection.sessionUser || "unknown"}`)
console.log(`Backend user: ${inspection.backendUser || "unknown"}`)
console.log(`Search path: ${inspection.searchPath || "unknown"}`)
console.log(`Auth user rows: ${inspection.authUserCount ?? "unknown"}`)
console.log(`Extensions: ${inspection.extensions.join(", ") || "none of btree_gist, pgcrypto, uuid-ossp"}`)
console.log(`gen_random_uuid(): ${inspection.uuidGenerator}`)
console.log(`Untracked public or private relations: ${inspection.otherRelations.length === 0 ? "none" : inspection.otherRelations.join(", ")}`)
console.log(`Auth users table: ${inspection.authUsers}`)
console.log(`auth.uid(): ${inspection.authUid}`)
console.log(`auth.jwt(): ${inspection.authJwt}`)
console.log(`Required roles present: ${["anon", "authenticated", "service_role"].every((role) => inspection.roles.includes(role))}`)
console.log(`Can create in public: ${inspection.createPublic}`)
console.log(`btree_gist schema: ${inspection.btreeGistSchema ?? "not installed"}`)
console.log(`Private schema: ${inspection.privateSchema}`)
console.log(`Migration ledger: ${inspection.ledgerPresent}`)
console.log(`Hosted migration rows: ${inspection.supabaseMigrationRows ?? "none"}`)
console.log(`History columns: ${inspection.historyColumns.length === 0 ? "absent; the runner can create the standard table" : inspection.historyColumns.join(", ")}`)
console.log(`Existing application relations: ${inspection.relations.length === 0 ? "none" : inspection.relations.join(", ")}`)
console.log("Migration order:")
for (const [index, file] of files.entries()) console.log(`${index + 1}. ${file.filename}`)
console.log(`Completed: ${plan.completed.length}`)
console.log(`Pending: ${plan.pending.map((file) => file.filename).join(", ") || "none"}`)
if (!plan.ready || plan.blocked) {
  console.log(`Blocked: ${plan.blocked}`)
  console.log("No database writes were made.")
  process.exit(1)
}
if (!apply) {
  console.log("Dry run passed. No database writes were made.")
  process.exit(0)
}

const applied = runPsql(databaseUrl, stagingApplyScript(files, inspection, ledger), false)
const status = readStatus(databaseUrl)
console.log(`Ledger files: ${status.ledger.join(", ") || "none"}`)
console.log(`History versions: ${status.versions.join(", ") || "none"}`)
console.log(`create_home_request anon execute: ${status.homeAnon}`)
console.log(`create_home_request authenticated execute: ${status.homeAuthenticated}`)
console.log(`Public tables without row security: ${status.rlsDisabled.join(", ") || "none"}`)
console.log(`Anon-executable public functions: ${status.anonExecute.join(", ") || "none"}`)
if (applied.status !== 0) {
  console.log("Migration stopped on the first error. Later files were not started.")
  process.exit(applied.status ?? 1)
}
const expectedVersions = files.map((file) => file.filename.slice(0, 14))
const historyMatches = expectedVersions.every((version, index) => status.versions[index] === version)
const ledgerMatches = files.every((file, index) => status.ledger[index] === file.filename)
if (!historyMatches || !ledgerMatches || status.homeAnon || status.homeAuthenticated || status.ledger.length !== files.length) {
  console.log("Postflight did not match the approved staging result.")
  process.exit(1)
}
console.log("Staging migrations completed and the postflight checks passed.")

function ledgerRows(text: string): LedgerRow[] {
  if (!text.trim()) return []
  return text.split(/\r?\n/).map((line) => {
    const [filename, checksum, appliedAt] = line.split("|")
    return { filename: filename ?? "", checksum: checksum ?? "", appliedAt: appliedAt ?? "" }
  })
}

function readStatus(databaseUrl: string) {
  const payload = JSON.parse(queryDatabase(databaseUrl, statusSql())) as {
    ledger?: unknown
    versions?: unknown
    homeAnon?: unknown
    homeAuthenticated?: unknown
    rlsDisabled?: unknown
    anonExecute?: unknown
  }
  return {
    ledger: stringList(payload.ledger),
    versions: stringList(payload.versions),
    homeAnon: payload.homeAnon === true,
    homeAuthenticated: payload.homeAuthenticated === true,
    rlsDisabled: stringList(payload.rlsDisabled),
    anonExecute: stringList(payload.anonExecute),
  }
}

function statusSql() {
  return `
select json_build_object(
  'ledger', coalesce((
    select json_agg(filename order by applied_at, filename)
    from private.staging_migration_ledger
  ), '[]'::json),
  'versions', coalesce((
    select json_agg(version order by version)
    from supabase_migrations.schema_migrations
  ), '[]'::json),
  'homeAnon', has_function_privilege('anon', 'public.create_home_request(text,text,uuid,timestamptz,text,text,text,text)', 'EXECUTE'),
  'homeAuthenticated', has_function_privilege('authenticated', 'public.create_home_request(text,text,uuid,timestamptz,text,text,text,text)', 'EXECUTE'),
  'rlsDisabled', coalesce((
    select json_agg(relname order by relname)
    from pg_class
    where relnamespace = 'public'::regnamespace
      and relkind = 'r'
      and not relrowsecurity
  ), '[]'::json),
  'anonExecute', coalesce((
    select json_agg(proname order by proname)
    from pg_proc
    where pronamespace = 'public'::regnamespace
      and has_function_privilege('anon', oid, 'EXECUTE')
  ), '[]'::json)
)::text
`.trim()
}

function stringList(value: unknown) {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is string => typeof item === "string")
}

function queryDatabase(databaseUrl: string, sql: string) {
  if (!/^\s*select\b/i.test(sql)) throw new Error("The staging preflight can only run a read-only query.")
  const result = runPsql(databaseUrl, sql, true)
  if (result.status !== 0) process.exit(result.status ?? 1)
  return result.stdout.trim()
}

function runPsql(databaseUrl: string, sql: string, tuplesOnly: boolean) {
  const connection = stagingSessionConnection(databaseUrl)
  const password = decodeURIComponent(new URL(databaseUrl).password)
  const args = tuplesOnly
    ? ["-v", "ON_ERROR_STOP=1", "-At", "-F", "|", "-f", "-"]
    : ["-v", "ON_ERROR_STOP=1", "-f", "-"]
  const result = spawnSync(psqlBin(), args, {
    cwd: root,
    encoding: "utf8",
    windowsHide: true,
    input: sql,
    env: {
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
      NODE_ENV: process.env.NODE_ENV ?? "production",
      PGHOST: connection.host,
      PGPORT: connection.port,
      PGUSER: connection.user,
      PGPASSWORD: password,
      PGDATABASE: connection.database,
      PGSSLMODE: connection.sslmode,
    },
  })
  const output = redact(`${result.stderr ?? ""}\n${result.stdout ?? ""}`, password, connection.host).trim()
  if (!tuplesOnly && output) console.log(output)
  if (tuplesOnly && result.status !== 0 && output) console.log(output)
  return result
}

function psqlBin() {
  const installed = "C:\\Program Files\\PostgreSQL\\18\\bin\\psql.exe"
  return existsSync(installed) ? installed : "psql"
}

function redact(text: string, password: string, host: string) {
  let safe = text.replace(/postgres(?:ql)?:\/\/\S+/gi, "[connection]")
  if (password) safe = safe.split(password).join("[redacted]")
  if (host) safe = safe.split(host).join("[staging-host]")
  return safe.replace(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g, "[address]").replace(/[ \t]+\n/g, "\n").slice(0, 2000)
}
