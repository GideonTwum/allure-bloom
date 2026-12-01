/**
 * Disposable local runner for walk-in reschedule foundation tests.
 * Does not touch staging or production.
 *
 * Usage:
 *   node --experimental-strip-types --import ./src/lib/admin/test-alias.mjs scripts/run-reschedule-suite.ts --bin "C:\\Program Files\\PostgreSQL\\17\\bin"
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
const authStubSql = readFileSync(fileURLToPath(new URL("../supabase/tests/concurrency/auth-stub.sql", import.meta.url)), "utf8")
const files = verifyApprovedMigrations(loadApprovedMigrations(migrationsDirectory))

const binaries = await resolvePostgresBinaries(binDirectory)
const port = await selectDisposablePort()
const directoryId = `phase5g2-${randomBytes(3).toString("hex")}`
const directory = disposableClusterDirectory(directoryId)
const databaseName = "allure_race_reschedule"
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

const report: Record<string, unknown> = {
  version: requiredPostgresVersion,
  port,
  database: databaseName,
  applied: [] as string[],
  sequential: null as null | { ok: boolean; detail: string },
  races: [] as { id: string; ok: boolean; detail: string }[],
  removed: false,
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

  await runProcess(binaries.createdb, ["-h", "127.0.0.1", "-p", String(port), "-U", "allure_race", databaseName], 30000, env)
  env.PGDATABASE = databaseName

  const stubPath = join(directory, "auth-stub.sql")
  writeFileSync(stubPath, authStubContract(authStubSql))
  await runProcess(
    binaries.psql,
    ["-h", "127.0.0.1", "-p", String(port), "-U", "allure_race", "-d", databaseName, "-X", "-v", "ON_ERROR_STOP=1", "--single-transaction", "-f", stubPath],
    120000,
    env,
  )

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
  report.applied = migration.applied
  if (migration.failed) {
    report.sequential = { ok: false, detail: `${migration.failed.filename}: ${migration.failed.reason}` }
    throw new Error(String((report.sequential as { detail: string }).detail))
  }

  const sequentialPath = join(testsDirectory, "walk_in_reschedule.sql")
  try {
    await runProcess(
      binaries.psql,
      [
        "-h", "127.0.0.1", "-p", String(port), "-U", "allure_race", "-d", databaseName,
        "-X", "-v", "ON_ERROR_STOP=1", "-f", sequentialPath,
      ],
      180000,
      env,
    )
    report.sequential = { ok: true, detail: "walk_in_reschedule.sql passed" }
  } catch (error) {
    report.sequential = {
      ok: false,
      detail: error instanceof Error ? error.message : String(error),
    }
    throw error
  }

  async function racePair(id: string, left: string, right: string, expectOneFailure: boolean) {
    const leftProc = runProcess(
      binaries.psql,
      ["-h", "127.0.0.1", "-p", String(port), "-U", "allure_race", "-d", databaseName, "-X", "-v", "ON_ERROR_STOP=1", "-f", join(testsDirectory, left)],
      60000,
      env,
    ).then(() => ({ name: left, ok: true, detail: "" })).catch((error: Error) => ({ name: left, ok: false, detail: error.message }))
    // Stagger the second session slightly so both contend after fixture load without sleep-as-proof coordination.
    await new Promise((resolve) => setTimeout(resolve, 50))
    const rightProc = runProcess(
      binaries.psql,
      ["-h", "127.0.0.1", "-p", String(port), "-U", "allure_race", "-d", databaseName, "-X", "-v", "ON_ERROR_STOP=1", "-f", join(testsDirectory, right)],
      60000,
      env,
    ).then(() => ({ name: right, ok: true, detail: "" })).catch((error: Error) => ({ name: right, ok: false, detail: error.message }))
    const outcomes = await Promise.all([leftProc, rightProc])
    const failures = outcomes.filter((outcome) => !outcome.ok)
    const ok = expectOneFailure ? failures.length === 1 : failures.length === 0
    ;(report.races as { id: string; ok: boolean; detail: string }[]).push({
      id,
      ok,
      detail: outcomes.map((outcome) => `${outcome.name}:${outcome.ok ? "ok" : outcome.detail}`).join(" | "),
    })
  }

  await racePair("reschedule-same-key", "reschedule_dup_a.sql", "reschedule_dup_b.sql", false)
  await racePair("reschedule-vs-booking", "reschedule_race_slot_a.sql", "reschedule_race_slot_b.sql", true)

  // Coordinated cancel-then-reschedule: cancel must commit before reschedule observes status.
  await runProcess(
    binaries.psql,
    ["-h", "127.0.0.1", "-p", String(port), "-U", "allure_race", "-d", databaseName, "-X", "-v", "ON_ERROR_STOP=1", "-f", join(testsDirectory, "reschedule_cancel_holder.sql")],
    60000,
    env,
  )
  let cancelWaiterFailed = false
  let cancelWaiterDetail = "ok"
  try {
    await runProcess(
      binaries.psql,
      ["-h", "127.0.0.1", "-p", String(port), "-U", "allure_race", "-d", databaseName, "-X", "-v", "ON_ERROR_STOP=1", "-f", join(testsDirectory, "reschedule_cancel_waiter.sql")],
      60000,
      env,
    )
  } catch (error) {
    cancelWaiterFailed = true
    cancelWaiterDetail = error instanceof Error ? error.message : String(error)
  }
  ;(report.races as { id: string; ok: boolean; detail: string }[]).push({
    id: "cancel-vs-reschedule",
    ok: cancelWaiterFailed && /cannot move to the requested status/i.test(cancelWaiterDetail),
    detail: cancelWaiterFailed ? cancelWaiterDetail : "waiter unexpectedly succeeded after cancel",
  })

  await runProcess(
    binaries.psql,
    ["-h", "127.0.0.1", "-p", String(port), "-U", "allure_race", "-d", databaseName, "-X", "-v", "ON_ERROR_STOP=1", "-f", join(testsDirectory, "reschedule_race_check.sql")],
    60000,
    env,
  )
} finally {
  await cleanupCluster(directory, run)
  report.removed = !existsSync(directory)
}

const sequentialOk = Boolean((report.sequential as { ok?: boolean } | null)?.ok)
const racesOk = (report.races as { ok: boolean }[]).every((race) => race.ok)
process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
process.exit(sequentialOk && racesOk && report.removed ? 0 : 1)
