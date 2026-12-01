/**
 * Disposable compatibility after the walk-in reschedule migration.
 * Re-runs confirm, desk lifecycle, and availability suites on a fresh
 * database with all 22 approved migrations (including protect replace).
 * Does not touch staging or production.
 *
 * Usage:
 *   node --experimental-strip-types --import ./src/lib/admin/test-alias.mjs scripts/run-reschedule-compat.ts --bin "C:\\Program Files\\PostgreSQL\\17\\bin"
 */
import { randomBytes } from "node:crypto"
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs"
import { join, sep } from "node:path"
import { fileURLToPath } from "node:url"

import { authStubContract } from "@/lib/supabase/concurrency-migrations"
import {
  cleanupCluster,
  prepareCluster,
  requiredPostgresVersion,
  assertDisposableTarget,
  disposableClusterDirectory,
  type ClusterCommand,
} from "@/lib/supabase/concurrency-target"
import {
  resolvePostgresBinaries,
  runProcess,
  executeClusterCommand,
  selectDisposablePort,
} from "@/lib/supabase/concurrency-process"
import { loadApprovedMigrations } from "@/lib/supabase/staging-migrations"
import { applyApprovedMigrations, verifyApprovedMigrations } from "@/lib/supabase/concurrency-migrations"

const binFlag = process.argv.indexOf("--bin")
const binDirectory = binFlag === -1 ? "" : process.argv[binFlag + 1] ?? ""
if (!binDirectory) {
  process.stderr.write("Pass --bin <PostgreSQL 17 bin directory>\n")
  process.exit(1)
}

const migrationsDirectory = fileURLToPath(new URL("../supabase/migrations/", import.meta.url))
const testsDirectory = fileURLToPath(new URL("../supabase/tests/", import.meta.url))
const fixturesDirectory = fileURLToPath(new URL("../.local/staging-fixtures/", import.meta.url))
const authStubSql = readFileSync(fileURLToPath(new URL("../supabase/tests/concurrency/auth-stub.sql", import.meta.url)), "utf8")
const files = verifyApprovedMigrations(loadApprovedMigrations(migrationsDirectory))

const binaries = await resolvePostgresBinaries(binDirectory)
const port = await selectDisposablePort()
const directoryId = `phase5g3-compat-${randomBytes(3).toString("hex")}`
const directory = disposableClusterDirectory(directoryId)
const databaseName = "allure_race_compat"
const target = assertDisposableTarget({
  host: "127.0.0.1",
  port,
  database: databaseName,
  user: "allure_race",
})

const env: NodeJS.ProcessEnv = { ...process.env }
for (const key of Object.keys(env)) {
  if (/password|secret|supabase|database_url|pgpassword/i.test(key)) delete env[key]
}
env.PGHOST = "127.0.0.1"
env.PGPORT = String(port)
env.PGUSER = "allure_race"
env.PGDATABASE = "postgres"
const pathKey = Object.keys(env).find((key) => key.toLowerCase() === "path") ?? "PATH"
env[pathKey] = `${binaries.directory}${sep}${env[pathKey] ?? ""}`

const run = (command: ClusterCommand) => executeClusterCommand(binaries, command, env).then(() => undefined)

/** Fresh-database suites, plus availability which depends on professional_booking seed. */
const freshSuites = ["walk_in_booking.sql", "walk_in_launch_operations.sql"] as const
const availabilityChain = ["professional_booking.sql", "booking_availability.sql"] as const

const report: Record<string, unknown> = {
  phase: "5G.3-compat",
  version: requiredPostgresVersion,
  port,
  database: databaseName,
  applied: [] as string[],
  suites: [] as { id: string; ok: boolean; detail: string }[],
  removed: false,
}

async function applyAll() {
  const migration = await applyApprovedMigrations(files, async (file) => {
    await runProcess(
      binaries.psql,
      [
        "-h", "127.0.0.1", "-p", String(port), "-U", "allure_race", "-d", databaseName,
        "-X", "-v", "ON_ERROR_STOP=1", "--single-transaction",
        "-f", join(migrationsDirectory, file.filename),
      ],
      120000,
      env,
    )
  })
  if (migration.failed) {
    throw new Error(`${migration.failed.filename}: ${migration.failed.reason}`)
  }
  return migration.applied
}

async function resetDatabase(stubPath: string) {
  await runProcess(
    binaries.dropdb,
    ["-h", "127.0.0.1", "-p", String(port), "-U", "allure_race", "--if-exists", databaseName],
    30000,
    env,
  )
  await runProcess(binaries.createdb, ["-h", "127.0.0.1", "-p", String(port), "-U", "allure_race", databaseName], 30000, env)
  env.PGDATABASE = databaseName
  await runProcess(
    binaries.psql,
    ["-h", "127.0.0.1", "-p", String(port), "-U", "allure_race", "-d", databaseName, "-X", "-v", "ON_ERROR_STOP=1", "--single-transaction", "-f", stubPath],
    120000,
    env,
  )
  report.applied = await applyAll()
}

async function runSuite(name: string) {
  try {
    await runProcess(
      binaries.psql,
      [
        "-h", "127.0.0.1", "-p", String(port), "-U", "allure_race", "-d", databaseName,
        "-X", "-v", "ON_ERROR_STOP=1", "-f", join(testsDirectory, name),
      ],
      300000,
      env,
    )
    ;(report.suites as { id: string; ok: boolean; detail: string }[]).push({
      id: name,
      ok: true,
      detail: "passed",
    })
  } catch (error) {
    ;(report.suites as { id: string; ok: boolean; detail: string }[]).push({
      id: name,
      ok: false,
      detail: error instanceof Error ? error.message : String(error),
    })
    throw error
  }
}

try {
  await prepareCluster(target, directory, requiredPostgresVersion, run)
  const version = await runProcess(
    binaries.psql,
    ["-h", "127.0.0.1", "-p", String(port), "-U", "allure_race", "-d", "postgres", "-X", "-At", "-c", "select version()"],
    15000,
    env,
  )
  if (!/PostgreSQL 17\.(?:11|12)/.test(version)) {
    throw new Error(`Unexpected PostgreSQL version: ${version}`)
  }
  report.version = version.trim()

  const stubPath = join(directory, "auth-stub.sql")
  writeFileSync(stubPath, authStubContract(authStubSql))

  for (const name of freshSuites) {
    await resetDatabase(stubPath)
    await runSuite(name)
  }

  await resetDatabase(stubPath)
  for (const name of availabilityChain) {
    await runSuite(name)
  }
} finally {
  await cleanupCluster(directory, run)
  report.removed = !existsSync(directory)
}

mkdirSync(fixturesDirectory, { recursive: true })
writeFileSync(join(fixturesDirectory, "phase5g3-compat.json"), `${JSON.stringify(report, null, 2)}\n`)
process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
const suitesOk = (report.suites as { ok: boolean }[]).every((suite) => suite.ok)
process.exit(suitesOk && report.removed ? 0 : 1)
