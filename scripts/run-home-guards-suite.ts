/**
 * Phase 5H.4a-R3-B: disposable runner for the home-service security guard suite.
 * Local PostgreSQL 17.12 only. Never staging, production, or an installed service.
 *
 * Usage:
 *   node --experimental-strip-types --import ./src/lib/admin/test-alias.mjs scripts/run-home-guards-suite.ts --bin "C:\\Program Files\\PostgreSQL\\17\\bin"
 *   ... --self-check   validates the isolation guards and the migration inventory without starting PostgreSQL
 *
 * One cluster at a time, under %TEMP%\allure-concurrency-r3b-<hex>, bound to 127.0.0.1 on a random
 * high port (5432 and 5433 refused). Port, data directory, version, and system identifier are
 * verified before any SQL file runs. The report goes to stdout only; nothing is written to the repo.
 */
import { createHash, randomBytes } from "node:crypto"
import { existsSync, lstatSync, readdirSync, readFileSync, statfsSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

import {
  applyApprovedMigrations,
  authStubContract,
  homeServiceSecurityGuardsChecksum,
  verifyApprovedMigrations,
} from "@/lib/supabase/concurrency-migrations"
import {
  assertExecutablePath,
  assertPostgresBinDirectory,
  executeClusterCommand,
  postgresVersionLabel,
  resolvePostgresBinaries,
  runProcess,
  selectDisposablePort,
} from "@/lib/supabase/concurrency-process"
import {
  assertDisposableTarget,
  assertRemovableDirectory,
  cleanupCluster,
  disposableClusterDirectory,
  prepareCluster,
  requiredPostgresVersion,
  type ClusterCommand,
} from "@/lib/supabase/concurrency-target"
import { localMigrationOrder, obsoleteBookingFoundation } from "@/lib/supabase/migration-order"
import { checksumSql, loadApprovedMigrations } from "@/lib/supabase/staging-migrations"

const approvedBinDirectory = "C:\\Program Files\\PostgreSQL\\17\\bin"
const refusedPorts = new Set([5432, 5433])
const databaseName = "allure_race_home_guards"
const guardsTip = "20261130123600_home_service_security_guards.sql"
const gib = 1024 * 1024 * 1024
const minFreeAtStart = 3 * gib
const minFreeDuring = 2 * gib
const maxClusterBytes = 1 * gib

const repoRoot = fileURLToPath(new URL("../", import.meta.url))
const migrationsDirectory = fileURLToPath(new URL("../supabase/migrations/", import.meta.url))
const suitePath = fileURLToPath(new URL("../supabase/tests/security/home_service_guards.sql", import.meta.url))
const checkPath = fileURLToPath(new URL("../supabase/tests/security/home_service_guards_check.sql", import.meta.url))
const authStubPath = fileURLToPath(new URL("../supabase/tests/concurrency/auth-stub.sql", import.meta.url))

function log(event: Record<string, unknown>) {
  process.stderr.write(`${JSON.stringify({ at: new Date().toISOString(), ...event })}\n`)
}

export function assertR3Port(port: number) {
  if (refusedPorts.has(port)) throw new Error(`R3 refuses port ${port}.`)
  assertDisposableTarget({ host: "127.0.0.1", port, database: databaseName, user: "allure_race" })
  return port
}

/**
 * Exactly "postgres" (the maintenance database, used only for the identity check on the cluster this
 * runner created) or an allure_race_* test database. Both are refused unless the port passes the R3
 * port rules, so this exception never reaches the installed services on 5432 or 5433.
 */
export function assertR3Database(database: string, port: number) {
  assertR3Port(port)
  if (database === "postgres") return database
  assertDisposableTarget({ host: "127.0.0.1", port, database, user: "allure_race" })
  return database
}

export function assertApprovedBin(directory: string) {
  const root = assertPostgresBinDirectory(directory)
  if (root.toLowerCase() !== resolve(approvedBinDirectory).toLowerCase()) {
    throw new Error("R3 uses only the PostgreSQL 17 bin directory under Program Files.")
  }
  if (lstatSync(root).isSymbolicLink()) throw new Error("R3 refuses a linked bin directory.")
  return root
}

export function sanitizedEnvironment(source: NodeJS.ProcessEnv, binDirectory: string, port: number) {
  const env: NodeJS.ProcessEnv = { ...source }
  for (const key of Object.keys(env)) {
    if (/password|secret|supabase|database_url|pgpassword|token|paystack|resend|api_?key/i.test(key) || /^PG/i.test(key)) {
      delete env[key]
    }
  }
  const pathKey = Object.keys(env).find((key) => key.toLowerCase() === "path") ?? "PATH"
  env[pathKey] = `${binDirectory};${env[pathKey] ?? ""}`
  env.PGHOST = "127.0.0.1"
  env.PGPORT = String(port)
  env.PGUSER = "allure_race"
  env.PGDATABASE = "postgres"
  env.PGAPPNAME = "allure-r3b-home-guards"
  env.PGCONNECT_TIMEOUT = "10"
  return env
}

function freeBytes(path: string) {
  const stats = statfsSync(path)
  return Number(stats.bavail) * Number(stats.bsize)
}

function directoryBytes(directory: string): number {
  let total = 0
  let entries: string[] = []
  try {
    entries = readdirSync(directory)
  } catch {
    return 0
  }
  for (const name of entries) {
    const path = join(directory, name)
    try {
      const stats = lstatSync(path)
      if (stats.isSymbolicLink()) continue
      total += stats.isDirectory() ? directoryBytes(path) : stats.size
    } catch {
      // A file removed while the server runs is not counted.
    }
  }
  return total
}

function existingClusterDirectories() {
  return readdirSync(tmpdir()).filter((name) => {
    if (!name.startsWith("allure-concurrency-")) return false
    try {
      return lstatSync(join(tmpdir(), name)).isDirectory()
    } catch {
      return false
    }
  })
}

export function verifyMigrationInventory() {
  const onDisk = readdirSync(migrationsDirectory).filter((name) => name.endsWith(".sql")).sort()
  const expected = [...localMigrationOrder, obsoleteBookingFoundation].sort()
  if (onDisk.join("\n") !== expected.join("\n")) {
    throw new Error("The migration directory is not the 23 approved files plus the excluded obsolete foundation.")
  }
  for (const name of onDisk) {
    if (lstatSync(join(migrationsDirectory, name)).isSymbolicLink()) throw new Error(`${name} is a link.`)
  }
  const files = verifyApprovedMigrations(loadApprovedMigrations(migrationsDirectory))
  if (files.length !== 23 || files.at(-1)?.filename !== guardsTip) {
    throw new Error("The approved sequence does not end at the home-service guards migration.")
  }
  const tipBytes = readFileSync(join(migrationsDirectory, guardsTip))
  const tipRaw = createHash("sha256").update(tipBytes).digest("hex")
  const tipCanonical = checksumSql(tipBytes.toString("utf8"))
  if (tipCanonical !== homeServiceSecurityGuardsChecksum) {
    throw new Error("The guards migration LF checksum is not the approved value.")
  }
  return {
    files,
    inventory: files.map((file, index) => ({ order: index + 1, filename: file.filename, lfSha256: file.checksum })),
    tip: { filename: guardsTip, rawSha256: tipRaw, lfSha256: tipCanonical, approved: homeServiceSecurityGuardsChecksum },
  }
}

function selfCheck(binDirectory: string) {
  const checks: { name: string; ok: boolean; detail?: string }[] = []
  const expectThrow = (name: string, action: () => unknown) => {
    try {
      action()
      checks.push({ name, ok: false, detail: "did not refuse" })
    } catch (error) {
      checks.push({ name, ok: true, detail: error instanceof Error ? error.message : "refused" })
    }
  }
  const expectPass = (name: string, action: () => unknown) => {
    try {
      action()
      checks.push({ name, ok: true })
    } catch (error) {
      checks.push({ name, ok: false, detail: error instanceof Error ? error.message : "failed" })
    }
  }
  expectThrow("refuses port 5432", () => assertR3Port(5432))
  expectThrow("refuses port 5433", () => assertR3Port(5433))
  expectThrow("refuses port 80", () => assertR3Port(80))
  expectPass("accepts port 54321", () => assertR3Port(54321))
  expectPass("accepts the maintenance database on an R3 port", () => assertR3Database("postgres", 54321))
  expectPass("accepts the R3 test database on an R3 port", () => assertR3Database(databaseName, 54321))
  expectThrow("refuses the maintenance database on port 5432", () => assertR3Database("postgres", 5432))
  expectThrow("refuses the maintenance database on port 5433", () => assertR3Database("postgres", 5433))
  expectThrow("refuses template1", () => assertR3Database("template1", 54321))
  expectThrow("refuses a near-miss maintenance name", () => assertR3Database("Postgres", 54321))
  expectThrow("refuses an unrelated database name", () => assertR3Database("allure", 54321))
  expectThrow("refuses an empty database name", () => assertR3Database("", 54321))
  expectThrow("refuses a nonlocal host", () => assertDisposableTarget({ host: "10.0.0.1" as "127.0.0.1", port: 54321, database: databaseName, user: "allure_race" }))
  expectThrow("refuses PostgreSQL 18 binaries", () => assertApprovedBin("C:\\Program Files\\PostgreSQL\\18\\bin"))
  expectThrow("refuses another bin directory", () => assertApprovedBin(join(repoRoot, "scripts")))
  expectPass("accepts the approved PostgreSQL 17 bin directory", () => assertApprovedBin(binDirectory))
  expectThrow("refuses removing the repository", () => assertRemovableDirectory(repoRoot))
  expectThrow("refuses removing a temp directory outside the cluster root", () => assertRemovableDirectory(join(tmpdir(), "not-allure")))
  expectPass("accepts an R3 cluster directory", () => assertRemovableDirectory(disposableClusterDirectory("r3b-selfcheck")))
  expectPass("sanitizes secrets and remote PG settings", () => {
    const env = sanitizedEnvironment(
      { NODE_ENV: "test", PATH: "x", SUPABASE_SERVICE_ROLE_KEY: "s", DATABASE_URL: "d", PGHOST: "db.example.com", PGPASSWORD: "p", PAYSTACK_SECRET_KEY: "k", RESEND_API_KEY: "r" },
      binDirectory,
      54321,
    )
    const leaked = ["SUPABASE_SERVICE_ROLE_KEY", "DATABASE_URL", "PGPASSWORD", "PAYSTACK_SECRET_KEY", "RESEND_API_KEY"].filter((key) => key in env)
    if (leaked.length > 0 || env.PGHOST !== "127.0.0.1") throw new Error(`leaked ${leaked.join(",")}`)
  })
  let inventory: ReturnType<typeof verifyMigrationInventory> | null = null
  expectPass("migration inventory and checksums", () => {
    inventory = verifyMigrationInventory()
  })
  const clusters = existingClusterDirectories()
  checks.push({ name: "no existing disposable cluster directories", ok: clusters.length === 0, detail: clusters.join(",") })
  const free = freeBytes(tmpdir())
  checks.push({ name: "at least 3 GiB free", ok: free >= minFreeAtStart, detail: `${(free / gib).toFixed(2)} GiB` })
  const ok = checks.every((check) => check.ok)
  process.stdout.write(`${JSON.stringify({ mode: "self-check", ok, checks, inventory: inventory ? (inventory as ReturnType<typeof verifyMigrationInventory>).inventory : null, tip: inventory ? (inventory as ReturnType<typeof verifyMigrationInventory>).tip : null }, null, 2)}\n`)
  process.exit(ok ? 0 : 1)
}

const binFlag = process.argv.indexOf("--bin")
const binArgument = binFlag === -1 ? "" : process.argv[binFlag + 1] ?? ""
if (!binArgument) {
  process.stderr.write("Pass --bin \"C:\\Program Files\\PostgreSQL\\17\\bin\"\n")
  process.exit(1)
}
const binDirectory = assertApprovedBin(binArgument)
if (process.argv.includes("--self-check")) selfCheck(binDirectory)

type Report = {
  phase: string
  version: string | null
  port: number | null
  dataDirectory: string | null
  systemIdentifier: string | null
  postmasterPid: number | null
  migrationInventory: { order: number; filename: string; lfSha256: string }[]
  tip: unknown
  applied: string[]
  suite: { ok: boolean; detail: string } | null
  results: unknown[] | null
  check: { ok: boolean; detail: string } | null
  resources: { freeAtStartGiB: number; minFreeGiB: number; maxClusterMiB: number; breaches: string[] }
  teardown: { removed: boolean; postmasterGone: boolean | null; errors: string[] } | null
  failed: string | null
}

const report: Report = {
  phase: "preflight",
  version: null,
  port: null,
  dataDirectory: null,
  systemIdentifier: null,
  postmasterPid: null,
  migrationInventory: [],
  tip: null,
  applied: [],
  suite: null,
  results: null,
  check: null,
  resources: { freeAtStartGiB: 0, minFreeGiB: Number.POSITIVE_INFINITY, maxClusterMiB: 0, breaches: [] },
  teardown: null,
  failed: null,
}

const verified = verifyMigrationInventory()
report.migrationInventory = verified.inventory
report.tip = verified.tip
const stub = authStubContract(readFileSync(authStubPath, "utf8"))
for (const path of [suitePath, checkPath]) {
  if (!existsSync(path)) throw new Error(`Missing ${path}`)
}

const binaries = await resolvePostgresBinaries(binDirectory)
if (binaries.version !== "17.12") throw new Error(`R3 requires PostgreSQL 17.12, found ${binaries.version}.`)
const controldata = assertExecutablePath(join(binaries.directory, "pg_controldata.exe"), binaries.directory)
if (postgresVersionLabel(await runProcess(controldata, ["--version"], 15000)) !== "17.12") {
  throw new Error("R3 requires pg_controldata 17.12.")
}

const others = existingClusterDirectories()
if (others.length > 0) throw new Error(`R3 runs one cluster at a time; found ${others.join(", ")}.`)
const freeAtStart = freeBytes(tmpdir())
report.resources.freeAtStartGiB = Number((freeAtStart / gib).toFixed(3))
report.resources.minFreeGiB = report.resources.freeAtStartGiB
if (freeAtStart < minFreeAtStart) throw new Error("R3 needs at least 3 GiB free before a cluster starts.")

const port = assertR3Port(await selectDisposablePort())
const directory = assertRemovableDirectory(disposableClusterDirectory(`r3b-${randomBytes(4).toString("hex")}`))
if (existsSync(directory)) throw new Error("The R3 cluster directory already exists.")
const target = assertDisposableTarget({ host: "127.0.0.1", port, database: databaseName, user: "allure_race" })
const env = sanitizedEnvironment(process.env, binaries.directory, port)
const run = (command: ClusterCommand) => executeClusterCommand(binaries, command, env).then(() => undefined)
report.port = port
report.dataDirectory = directory
log({ event: "cluster-planned", directory, port })

function resourceCheck(label: string) {
  const free = freeBytes(tmpdir())
  const size = existsSync(directory) ? directoryBytes(directory) : 0
  report.resources.minFreeGiB = Math.min(report.resources.minFreeGiB, Number((free / gib).toFixed(3)))
  report.resources.maxClusterMiB = Math.max(report.resources.maxClusterMiB, Number((size / (1024 * 1024)).toFixed(1)))
  if (free < minFreeDuring) report.resources.breaches.push(`${label}: free ${(free / gib).toFixed(2)} GiB`)
  if (size > maxClusterBytes) report.resources.breaches.push(`${label}: cluster ${(size / (1024 * 1024)).toFixed(0)} MiB`)
  if (report.resources.breaches.length > 0) throw new Error(`Resource limit breached: ${report.resources.breaches.join("; ")}`)
}

const monitor = setInterval(() => {
  try {
    resourceCheck("monitor")
  } catch {
    // Recorded in breaches; the next phase boundary stops the run.
  }
}, 5000)

function psql(database: string, args: string[], timeoutMs: number) {
  assertR3Database(database, port)
  return runProcess(binaries.psql, [
    "-h", "127.0.0.1", "-p", String(port), "-U", "allure_race", "-d", database, "-X", "-v", "ON_ERROR_STOP=1", ...args,
  ], timeoutMs, { ...env, PGDATABASE: database })
}

async function verifyIdentity(database: string) {
  const output = await psql(database, ["-At", "-F", "|", "-c",
    "select current_setting('server_version'), current_database(), host(inet_server_addr()), inet_server_port()::text, current_setting('listen_addresses'), current_setting('data_directory'), current_user, (select system_identifier::text from pg_control_system())"], 15000)
  const line = output.split(/\r?\n/).map((entry) => entry.trim()).find((entry) => entry.startsWith("17.")) ?? ""
  const [version, current, address, serverPort, listen, dataDirectory, user, systemIdentifier] = line.split("|")
  if (version !== "17.12" || current !== database || address !== "127.0.0.1" || serverPort !== String(port)
    || listen !== "127.0.0.1" || user !== "allure_race"
    || resolve(dataDirectory ?? "").toLowerCase() !== resolve(directory).toLowerCase()
    || systemIdentifier !== report.systemIdentifier) {
    throw new Error(`The disposable cluster identity does not match: ${line}`)
  }
  return version
}

let postmasterGone: boolean | null = null
try {
  report.phase = "cluster"
  await prepareCluster(target, directory, requiredPostgresVersion, run)
  if (lstatSync(directory).isSymbolicLink()) throw new Error("The R3 cluster directory is a link.")
  const pidLines = readFileSync(join(directory, "postmaster.pid"), "utf8").split(/\r?\n/)
  report.postmasterPid = Number(pidLines[0])
  if (resolve(pidLines[1] ?? "").toLowerCase() !== resolve(directory).toLowerCase() || Number(pidLines[3]) !== port) {
    throw new Error("postmaster.pid does not match the R3 directory and port.")
  }
  const control = await runProcess(controldata, ["-D", directory], 15000, env)
  report.systemIdentifier = control.match(/Database system identifier:\s+(\d+)/)?.[1] ?? null
  if (!report.systemIdentifier) throw new Error("pg_controldata did not report a system identifier.")
  log({ event: "cluster-started", directory, port, postmasterPid: report.postmasterPid, systemIdentifier: report.systemIdentifier })
  const pgpass = join(directory, "pgpass.conf")
  if (!existsSync(pgpass)) writeFileSync(pgpass, "")
  env.PGPASSFILE = pgpass
  delete env.PGSERVICE
  delete env.PGSERVICEFILE

  report.version = await verifyIdentity("postgres")
  await runProcess(binaries.createdb, ["-h", "127.0.0.1", "-p", String(port), "-U", "allure_race", databaseName], 30000, env)
  await verifyIdentity(databaseName)
  resourceCheck("after-createdb")

  report.phase = "migrations"
  const stubPath = join(directory, "auth-stub.sql")
  writeFileSync(stubPath, stub)
  await psql(databaseName, ["--single-transaction", "-f", stubPath], 60000)
  const migration = await applyApprovedMigrations(verified.files, async (file) => {
    await psql(databaseName, ["--single-transaction", "-f", join(migrationsDirectory, file.filename)], 120000)
  })
  report.applied = migration.applied
  if (migration.failed) throw new Error(`Migration ${migration.failed.filename} failed: ${migration.failed.reason.slice(-1500)}`)
  if (migration.applied.length !== 23) throw new Error("Not every approved migration was applied.")
  resourceCheck("after-migrations")

  report.phase = "suite"
  const vars = ["-v", `expected_sysid=${report.systemIdentifier}`, "-v", `expected_port=${port}`]
  try {
    const output = await psql(databaseName, [...vars, "-f", suitePath], 300000)
    const completed = output.split(/\r?\n/).some((entry) => entry.trim() === "home guards suite completed")
    report.suite = { ok: completed, detail: completed ? "home guards suite completed" : output.slice(-1500) }
  } catch (error) {
    report.suite = { ok: false, detail: (error instanceof Error ? error.message : String(error)).slice(-3000) }
  }
  try {
    const rows = await psql(databaseName, ["-At", "-c",
      "select coalesce(json_agg(json_build_object('id', test_id, 'category', category, 'role', db_role, 'jwt', jwt_role, 'expectedState', expected_state, 'state', actual_state, 'expectedMessage', expected_message, 'message', actual_message, 'bookingWrites', booking_write_total, 'otherWrites', other_write_total, 'fingerprintEqual', fingerprint_equal, 'ok', ok, 'detail', detail) order by recorded_at), '[]') from public.r3_results"], 30000)
    report.results = JSON.parse(rows.trim().split(/\r?\n/).filter((entry) => entry.startsWith("[")).join("")) as unknown[]
  } catch (error) {
    report.results = [{ error: error instanceof Error ? error.message.slice(-500) : "results unavailable" }]
  }
  if (!report.suite.ok) throw new Error("The home guards suite did not complete.")
  resourceCheck("after-suite")

  report.phase = "check"
  try {
    const output = await psql(databaseName, [...vars, "-f", checkPath], 120000)
    const passed = output.split(/\r?\n/).some((entry) => entry.trim() === "home guards check passed")
    report.check = { ok: passed, detail: passed ? "home guards check passed (separate session)" : output.slice(-1500) }
  } catch (error) {
    report.check = { ok: false, detail: (error instanceof Error ? error.message : String(error)).slice(-3000) }
  }
  if (!report.check.ok) throw new Error("The separate-session check did not pass.")
  resourceCheck("after-check")
  report.phase = "complete"
} catch (error) {
  report.failed = error instanceof Error ? error.message.slice(-3000) : String(error)
} finally {
  clearInterval(monitor)
  const cleanup = await cleanupCluster(directory, run)
  if (report.postmasterPid) {
    try {
      process.kill(report.postmasterPid, 0)
      postmasterGone = false
    } catch {
      postmasterGone = true
    }
  }
  report.teardown = { removed: !existsSync(directory), postmasterGone, errors: cleanup.errors }
  log({ event: "cluster-teardown", directory, removed: report.teardown.removed, postmasterGone })
}

process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
const passed = report.failed === null && report.suite?.ok === true && report.check?.ok === true
  && report.teardown?.removed === true && report.teardown.postmasterGone !== false
process.exit(passed ? 0 : 1)
