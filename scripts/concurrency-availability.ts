import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join, resolve, sep } from "node:path"
import { randomBytes } from "node:crypto"
import { fileURLToPath } from "node:url"

import {
  applyApprovedMigrations,
  authStubContract,
  verifyApprovedMigrations,
} from "@/lib/supabase/concurrency-migrations"
import {
  executeClusterCommand,
  resolvePostgresBinaries,
  runProcess,
  selectDisposablePort,
} from "@/lib/supabase/concurrency-process"
import {
  assertDisposableTarget,
  cleanupCluster,
  disposableClusterDirectory,
  prepareCluster,
  requiredPostgresVersion,
  type ClusterCommand,
} from "@/lib/supabase/concurrency-target"
import { topLevelStatements } from "@/lib/supabase/sql-harness"
import { loadApprovedMigrations } from "@/lib/supabase/staging-migrations"

const binFlag = process.argv.indexOf("--bin")
const binDirectory = binFlag === -1 ? "" : process.argv[binFlag + 1] ?? ""
if (!binDirectory) {
  process.stderr.write("A PostgreSQL 17.11 bin directory is required.\n")
  process.exit(1)
}

const migrationsDirectory = fileURLToPath(new URL("../supabase/migrations/", import.meta.url))
const testsDirectory = fileURLToPath(new URL("../supabase/tests/", import.meta.url))
const authStubSql = authStubContract(
  readFileSync(fileURLToPath(new URL("../supabase/tests/concurrency/auth-stub.sql", import.meta.url)), "utf8"),
)
const files = verifyApprovedMigrations(loadApprovedMigrations(migrationsDirectory))
const binaries = await resolvePostgresBinaries(binDirectory)
const directoryId = `phase5d4-${randomBytes(3).toString("hex")}`
const directory = disposableClusterDirectory(directoryId)
const port = await selectDisposablePort()
const target = assertDisposableTarget({
  host: "127.0.0.1",
  port,
  database: "allure_race_availability",
  user: "allure_race",
})

const fixtureReset = `do $allure_harness_reset$
begin
  perform pg_catalog.set_config('allure.admin_write', null::text, true);
  perform pg_catalog.set_config('request.jwt.claims', null::text, true);
  perform pg_catalog.set_config('request.jwt.claim.sub', null::text, true);
  perform pg_catalog.set_config('request.jwt.claim.role', null::text, true);
  reset role;
end
$allure_harness_reset$;`

function isolated(source: string) {
  return topLevelStatements(source)
    .map((statement) => statement.trim())
    .filter((statement) => statement.length > 0)
    .map((statement) => `${statement}\n${fixtureReset}`)
    .join("\n")
}

async function psql(env: NodeJS.ProcessEnv, database: string, extra: string[]) {
  return runProcess(binaries.psql, [
    "-h", "127.0.0.1", "-p", String(port), "-U", "allure_race", "-d", database,
    "-X", "-v", "ON_ERROR_STOP=1", ...extra,
  ], 300000, { ...env, PGDATABASE: database })
}

const env: NodeJS.ProcessEnv = { ...process.env }
for (const key of Object.keys(env)) {
  if (/password|secret|supabase|database_url|pgpassword/i.test(key)) delete env[key]
}
const pathKey = Object.keys(env).find((key) => key.toLowerCase() === "path") ?? "PATH"
env[pathKey] = `${binaries.directory}${sep}${env[pathKey] ?? ""}`
env.PGHOST = "127.0.0.1"
env.PGPORT = String(port)
env.PGUSER = "allure_race"
env.PGDATABASE = "allure_race_availability"
delete env.PGSERVICE
delete env.PGSERVICEFILE

const run = (command: ClusterCommand) => executeClusterCommand(binaries, command, env).then(() => undefined)
let removed = false
let marker: string | null = null
let applied = 0
let failed: string | null = null
let version = ""

try {
  await prepareCluster(target, directory, requiredPostgresVersion, run)
  const pgpass = join(directory, "pgpass.conf")
  if (!existsSync(pgpass)) writeFileSync(pgpass, "")
  env.PGPASSFILE = pgpass

  const identity = await psql(env, "postgres", [
    "-At", "-F", "|", "-c",
    "select version(), current_database(), host(inet_server_addr()), inet_server_port()::text, current_setting('listen_addresses')",
  ])
  const identityLine = identity.split(/\r?\n/).map((entry) => entry.trim()).find((entry) => entry.startsWith("PostgreSQL 17.11")) ?? ""
  const [serverVersion, database, address, serverPort, listen] = identityLine.split("|").map((field) => field.trim())
  version = serverVersion ?? ""
  if (!version || database !== "postgres" || address !== "127.0.0.1" || serverPort !== String(port) || listen !== "127.0.0.1") {
    throw new Error("The disposable cluster is not an isolated PostgreSQL 17.11 server.")
  }

  await runProcess(binaries.createdb, ["-h", "127.0.0.1", "-p", String(port), "-U", "allure_race", "allure_race_availability"], 30000, env)
  const stubPath = join(directory, "auth-stub.sql")
  writeFileSync(stubPath, authStubSql)
  await psql(env, "allure_race_availability", ["--single-transaction", "-f", stubPath])

  const migration = await applyApprovedMigrations(files, async (file) => {
    await psql(env, "allure_race_availability", [
      "--single-transaction",
      "-f",
      resolve(migrationsDirectory, file.filename),
    ])
  })
  applied = migration.applied.length
  if (migration.failed) {
    failed = `${migration.failed.filename}: ${migration.failed.reason}`
  } else {
    for (const name of ["professional_booking.sql", "booking_availability.sql"]) {
      const path = join(directory, `${name}.isolated.sql`)
      writeFileSync(path, isolated(readFileSync(join(testsDirectory, name), "utf8")))
      try {
        const stdout = await psql(env, "allure_race_availability", ["--single-transaction", "-f", path])
        if (name === "booking_availability.sql") {
          marker = stdout.split(/\r?\n/).map((line) => line.trim()).find((line) => line === "booking availability sql tests passed") ?? null
        }
      } catch (error) {
        failed = `${name}: ${error instanceof Error ? error.message : "failed"}`
        break
      }
    }
  }
} catch (error) {
  failed = error instanceof Error ? error.message : "availability validation failed"
} finally {
  await cleanupCluster(directory, run)
  removed = !existsSync(directory)
}

process.stdout.write(`${JSON.stringify({
  version,
  port,
  applied,
  failed,
  marker,
  removed,
}, null, 2)}\n`)
process.exit(removed && failed === null && marker === "booking availability sql tests passed" && applied === files.length ? 0 : 1)
