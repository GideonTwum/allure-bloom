import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process"
import { randomBytes } from "node:crypto"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join, resolve, sep } from "node:path"

import { executeFamilies, type CoordinationStep, type FamilyDatabase, type SessionHandle, type SessionOutcome } from "@/lib/supabase/concurrency-race"
import { concurrencyFamilies } from "@/lib/supabase/concurrency-race"
import {
  assertDisposableTarget,
  cleanupCluster,
  disposableClusterDirectory,
  prepareCluster,
  requiredPostgresVersion,
  type ClusterCommand,
} from "@/lib/supabase/concurrency-target"
import { executeClusterCommand, resolvePostgresBinaries, runProcess, selectDisposablePort, type PostgresBinaries } from "@/lib/supabase/concurrency-process"
import { authStubContract } from "@/lib/supabase/concurrency-migrations"
import { topLevelStatements } from "@/lib/supabase/sql-harness"
import type { MigrationFile } from "@/lib/supabase/staging-migrations"

const raceBudgetMs = 45000
const fixtureBudgetMs = 300000

const fixtureStateReset = `do $allure_harness_reset$
begin
  perform pg_catalog.set_config('allure.admin_write', null::text, true);
  perform pg_catalog.set_config('allure.booking_write', null::text, true);
  perform pg_catalog.set_config('allure.schedule_move_appointment', null::text, true);
  perform pg_catalog.set_config('request.jwt.claims', null::text, true);
  perform pg_catalog.set_config('request.jwt.claim.sub', null::text, true);
  perform pg_catalog.set_config('request.jwt.claim.role', null::text, true);
  reset role;
end
$allure_harness_reset$;`

function isolatedFixture(source: string) {
  return topLevelStatements(source)
    .map((statement) => statement.trim())
    .filter((statement) => statement.length > 0)
    .map((statement) => `${statement}\n${fixtureStateReset}`)
    .join("\n")
}

export type LockSample = {
  at: number
  sessions: number
  grantedAdvisory: number
  waiting: number
}

export function overlapWasObserved(samples: readonly LockSample[], firstStart: number, firstEnd: number, secondStart: number, secondEnd: number) {
  const start = Math.max(firstStart, secondStart)
  const end = Math.min(firstEnd, secondEnd)
  if (!(start < end)) return false
  return samples.some((sample) => sample.at >= start && sample.at <= end && sample.sessions >= 2 && sample.waiting > 0 && (sample.grantedAdvisory > 0 || sample.waiting > 0))
}

type LiveSession = {
  name: string
  child: ChildProcessWithoutNullStreams
  stdout: string
  stderr: string
  notify: () => void
}

function isolatedEnv(binDirectory: string, port: number, database: string, applicationName: string) {
  const env: NodeJS.ProcessEnv = { ...process.env }
  for (const key of Object.keys(env)) {
    if (/password|secret|supabase|database_url|pgpassword/i.test(key)) delete env[key]
  }
  const pathKey = Object.keys(env).find((key) => key.toLowerCase() === "path") ?? "PATH"
  env[pathKey] = `${binDirectory}${sep}${env[pathKey] ?? ""}`
  env.PGHOST = "127.0.0.1"
  env.PGPORT = String(port)
  env.PGUSER = "allure_race"
  env.PGDATABASE = database
  env.PGAPPNAME = applicationName
  delete env.PGSERVICE
  delete env.PGSERVICEFILE
  env.PGPASSFILE = "NUL"
  return env
}

function openSession(binaries: PostgresBinaries, port: number, database: string, name: string) {
  assertDisposableTarget({ host: "127.0.0.1", port, database: "allure_race_manager", user: "allure_race" })
  if (!/^allure_race_[a-z0-9_]+$/.test(database)) throw new Error("Disposable races refuse an unexpected database name.")
  const child = spawn(binaries.psql, [
    "-h", "127.0.0.1", "-p", String(port), "-U", "allure_race", "-d", database,
    "-X", "-v", "ON_ERROR_STOP=0", "--no-readline",
  ], {
    env: isolatedEnv(binaries.directory, port, database, name),
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"],
  }) as ChildProcessWithoutNullStreams
  const session: LiveSession = { name, child, stdout: "", stderr: "", notify: () => undefined }
  child.stdin.on("error", () => undefined)
  child.on("error", () => undefined)
  child.stdout.setEncoding("utf8")
  child.stderr.setEncoding("utf8")
  child.stdout.on("data", (chunk: string) => {
    session.stdout += chunk
    session.notify()
  })
  child.stderr.on("data", (chunk: string) => {
    session.stderr += chunk
    session.notify()
  })
  return session
}

function submit(session: LiveSession, sql: string, timeoutMs: number): Promise<SessionOutcome> {
  const marker = `ALLURE_MARK_${randomBytes(4).toString("hex")}`
  const outStart = session.stdout.length
  const errStart = session.stderr.length
  session.child.stdin.write(`\\pset tuples_only on\n\\pset format unaligned\n\\pset pager off\n${sql.trim().endsWith(";") ? sql.trim() : `${sql.trim()};`}\n\\echo ${marker}\n`)
  return new Promise((resolveOutcome) => {
    const timer = setTimeout(() => {
      session.notify = () => undefined
      resolveOutcome({ name: session.name, status: null, stdout: session.stdout.slice(outStart), stderr: session.stderr.slice(errStart), timedOut: true })
    }, timeoutMs)
    const check = () => {
      if (!session.stdout.slice(outStart).includes(marker)) return
      clearTimeout(timer)
      session.notify = () => undefined
      const stderr = session.stderr.slice(errStart)
      const failed = /^error:|ERROR:/m.test(stderr)
      resolveOutcome({
        name: session.name,
        status: failed ? 1 : 0,
        stdout: session.stdout.slice(outStart, session.stdout.indexOf(marker, outStart)),
        stderr,
        timedOut: false,
      })
    }
    session.notify = check
    check()
  })
}

function closeSession(session: LiveSession | undefined) {
  if (!session || session.child.killed) return
  session.child.kill()
}

async function runFile(
  binaries: PostgresBinaries,
  port: number,
  database: string,
  file: string,
  timeoutMs: number,
  applicationName: string,
  singleTransaction: boolean,
): Promise<SessionOutcome> {
  if (!/^allure_race_[a-z0-9_]+$/.test(database) && database !== "postgres") {
    throw new Error("Disposable races refuse an unexpected database name.")
  }
  const args = [
    "-h", "127.0.0.1", "-p", String(port), "-U", "allure_race", "-d", database,
    "-X", "-v", "ON_ERROR_STOP=1",
  ]
  if (singleTransaction) args.push("--single-transaction")
  args.push("-f", file)
  try {
    const stdout = await runProcess(binaries.psql, args, timeoutMs, isolatedEnv(binaries.directory, port, database, applicationName))
    return { name: applicationName, status: 0, stdout, stderr: "", timedOut: false }
  } catch (error) {
    const stderr = error instanceof Error ? error.message : "psql failed"
    return { name: applicationName, status: stderr.includes("timed out") ? null : 1, stdout: "", stderr, timedOut: stderr.includes("timed out") }
  }
}

function resolvedTestFile(testsDirectory: string, migrationsDirectory: string, stubPath: string, filename: string) {
  if (filename === "auth-stub.sql") return stubPath
  if (/^\d{14}_[a-z0-9_]+\.sql$/.test(filename)) return resolve(migrationsDirectory, filename)
  return resolve(testsDirectory, filename)
}

const transferFinishSql = `
select private.reserve_booking(
  '66666666-6666-4666-8666-666666666666',
  'accra',
  'svc_mink_lash_extensions',
  (select person_id from public.race_ids where label = 'lock'),
  (select starts_at from public.race_ids where label = 'lock'),
  'walk-in', null, null, null, null
);
commit;
`

const sameSlotOpenSql = `
begin;
select private.reserve_booking(
  '66666666-6666-4666-8666-666666666666',
  'accra',
  'svc_mink_lash_extensions',
  (select person_id from public.race_ids where label = 'book'),
  (select starts_at from public.race_ids where label = 'book'),
  'walk-in', null, null, null, null
);
`

const walkInOpenSql = (label: string, customer: string) => `
begin;
select set_config('request.jwt.claim.sub', '${customer}', true);
select set_config(
  'request.jwt.claims',
  json_build_object('role', 'authenticated', 'sub', '${customer}')::text,
  true
);
set local role authenticated;
select public.confirm_walk_in_booking(
  'accra',
  'svc_mink_lash_extensions',
  (select person_id from public.walk_in_race where label = '${label}'),
  (select starts_at from public.walk_in_race where label = '${label}'),
  (select idempotency_key from public.walk_in_race where label = '${label}')
);
`

const exclusionOpenSql = `
begin;
select private.allow_booking_write();
insert into public.appointments (
  id, customer_id, visit_type, branch_id, professional_id, allocation, starts_at, ends_at, status
)
select gen_random_uuid(), '66666666-6666-4666-8666-666666666666', 'walk-in', 'accra', book.person_id, 'selected', slot.starts_at, slot.starts_at + interval '75 minutes', 'held'
from public.race_ids book
join public.race_ids slot on slot.label = 'exclude'
where book.label = 'book';
insert into public.appointment_services (appointment_id, service_id, service_name, price_ghs, currency, duration_minutes, buffer_minutes)
select id, 'svc_mink_lash_extensions', 'Mink lash extensions', 200, 'GHS', 60, 15
from public.appointments
where customer_id = '66666666-6666-4666-8666-666666666666'
  and professional_id = (select person_id from public.race_ids where label = 'book')
  and starts_at = (select starts_at from public.race_ids where label = 'exclude');
insert into public.appointment_payments (appointment_id, state)
select id, 'not_required'
from public.appointments
where customer_id = '66666666-6666-4666-8666-666666666666'
  and professional_id = (select person_id from public.race_ids where label = 'book')
  and starts_at = (select starts_at from public.race_ids where label = 'exclude');
insert into public.appointment_occupancy (appointment_id, professional_id, occupied, expires_at)
select id, professional_id, tstzrange(starts_at, ends_at, '[)'), pg_catalog.clock_timestamp() + interval '30 minutes'
from public.appointments
where customer_id = '66666666-6666-4666-8666-666666666666'
  and professional_id = (select person_id from public.race_ids where label = 'book')
  and starts_at = (select starts_at from public.race_ids where label = 'exclude');
`

const lockProbe = `
select
  (select count(distinct activity.pid) from pg_stat_activity activity
    where activity.datname = current_database() and activity.application_name like 'allure-session-%' and activity.application_name <> 'allure-observer')::int,
  (select count(*) from pg_locks lock join pg_stat_activity activity on activity.pid = lock.pid
    where activity.datname = current_database() and activity.application_name like 'allure-session-%' and lock.locktype = 'advisory' and lock.granted)::int,
  (select count(*) from pg_locks lock join pg_stat_activity activity on activity.pid = lock.pid
    where activity.datname = current_database() and activity.application_name like 'allure-session-%' and not lock.granted)::int;
`

export type RaceEvidence = {
  id: string
  connected: boolean
  holderVisible: boolean
  waiterWaiting: boolean
  finished: number
  samples: LockSample[]
  detail?: string
}

export async function executeIsolatedRaces(input: {
  binDirectory: string
  directoryId: string
  migrationsDirectory: string
  testsDirectory: string
  authStubSql: string
  files: readonly MigrationFile[]
}) {
  const stub = authStubContract(input.authStubSql)
  const binaries = await resolvePostgresBinaries(input.binDirectory)
  const port = await selectDisposablePort()
  const directory = disposableClusterDirectory(input.directoryId)
  const target = assertDisposableTarget({ host: "127.0.0.1", port, database: "allure_race_manager", user: "allure_race" })
  const env = isolatedEnv(binaries.directory, port, "postgres", "allure-session-cluster")
  const run = (command: ClusterCommand) => executeClusterCommand(binaries, command, env).then(() => undefined)
  const evidence: RaceEvidence[] = []
  const children: ChildProcessWithoutNullStreams[] = []
  const report = {
    version: "",
    port,
    dataDirectory: directory,
    result: null as Awaited<ReturnType<typeof executeFamilies>> | null,
    evidence,
    removed: false,
  }
  try {
    await prepareCluster(target, directory, requiredPostgresVersion, run)
    const version = await runProcess(binaries.psql, [
      "-h", "127.0.0.1", "-p", String(port), "-U", "allure_race", "-d", "postgres", "-X", "-At", "-c", "select version()",
    ], 15000, env)
    if (!/PostgreSQL 17\.(?:11|12)/.test(version)) throw new Error("The disposable cluster is not PostgreSQL 17.11/17.12.")
    const stubPath = join(directory, "auth-stub.sql")
    writeFileSync(stubPath, stub)
    const observed = new Map<string, RaceEvidence>()
    const probes = new Map<string, ReturnType<typeof setInterval>>()
    const observers = new Map<string, LiveSession>()
    const sessions = new Map<string, LiveSession>()
    const database: FamilyDatabase = {
      async create(name) {
        await runProcess(binaries.createdb, ["-h", "127.0.0.1", "-p", String(port), "-U", "allure_race", name], 30000, env)
      },
      async drop(name) {
        await runProcess(binaries.dropdb, ["-h", "127.0.0.1", "-p", String(port), "-U", "allure_race", "--if-exists", name], 30000, env).catch(() => undefined)
      },
      async terminate() {
        for (const child of children) if (!child.killed) child.kill()
      },
      async script(name, filename, timeoutMs) {
        const race = concurrencyFamilies.flatMap((family) => family.races).find((item) => item.sessions.includes(filename) && item.coordination.length === 0)
        const migration = /^\d{14}_[a-z0-9_]+\.sql$/.test(filename) || filename === "auth-stub.sql"
        const budget = race ? Math.max(timeoutMs, raceBudgetMs) : fixtureBudgetMs
        const applicationName = `allure-session-${filename.replace(/\.sql$/, "")}-${randomBytes(2).toString("hex")}`
        let path = filename === "auth-stub.sql" ? stubPath : resolvedTestFile(input.testsDirectory, input.migrationsDirectory, stubPath, filename)
        if (!migration && !race) {
          path = join(directory, `${filename}.isolated.sql`)
          writeFileSync(path, isolatedFixture(readFileSync(resolvedTestFile(input.testsDirectory, input.migrationsDirectory, stubPath, filename), "utf8")))
        }
        let current: RaceEvidence | undefined
        if (race) {
          current = observed.get(race.id) ?? { id: race.id, connected: false, holderVisible: false, waiterWaiting: false, finished: 0, samples: [] }
          observed.set(race.id, current)
          if (current.samples.length === 0) {
            const observer = openSession(binaries, port, name, "allure-observer")
            children.push(observer.child)
            observers.set(race.id, observer)
            let probing = false
            const timer = setInterval(() => {
              if (probing || observer.child.exitCode !== null || observer.child.killed) {
                if (observer.child.exitCode !== null || observer.child.killed) clearInterval(timer)
                return
              }
              probing = true
              void submit(observer, lockProbe, 2000).then((outcome) => {
                const line = outcome.stdout.trim().split(/\r?\n/).find((entry) => entry.includes("|"))
                probing = false
                if (!line || !current) return
                const [sessionsSeen, granted, waiting] = line.split("|").map((field) => Number(field.trim()))
                current.samples.push({ at: Date.now(), sessions: sessionsSeen, grantedAdvisory: granted, waiting })
                if (sessionsSeen >= 2) current.connected = true
                if (granted > 0) current.holderVisible = true
                if (waiting > 0) current.waiterWaiting = true
              }).catch(() => {
                probing = false
              })
            }, 5)
            probes.set(race.id, timer)
            current.samples.push({ at: Date.now(), sessions: 0, grantedAdvisory: 0, waiting: 0 })
            setTimeout(() => clearInterval(timer), budget + 1000)
          }
        }
        const outcome = await runFile(binaries, port, name, path, budget, applicationName, !race)
        if (race && current) {
          current.detail = `${current.detail ?? ""}${filename}: status ${outcome.status ?? "timeout"} ${outcome.stderr.replace(/\s+/g, " ").slice(0, 700)}\n`
          current.finished += 1
          if (current.finished >= 2) {
            const timer = probes.get(race.id)
            if (timer) clearInterval(timer)
            closeSession(observers.get(race.id))
          }
          if (current.finished >= 2 && (!current.waiterWaiting || !current.connected || !current.holderVisible)) {
            return { name: filename, status: 1, stdout: outcome.stdout, stderr: "ERROR: the competing session was not in flight", timedOut: false }
          }
        }
        return { ...outcome, name: filename }
      },
      async coordinate(name, raceId, step, timeoutMs): Promise<SessionHandle> {
        const current = observed.get(raceId) ?? { id: raceId, connected: false, holderVisible: false, waiterWaiting: false, finished: 0, samples: [] }
        observed.set(raceId, current)
        const holderKey = `${raceId}:holder`
        if (step.action === "open-holder") {
          const holder = openSession(binaries, port, name, `allure-session-${raceId}-holder`)
          children.push(holder.child)
          sessions.set(holderKey, holder)
          const sql = step.staged === "occupancy"
            ? exclusionOpenSql
            : step.staged === "same-slot"
              ? sameSlotOpenSql
              : step.staged === "walk-in-a"
                ? walkInOpenSql("slot-a", "55555555-5555-4555-8555-555555555555")
                : step.staged === "walk-in-dup"
                  ? walkInOpenSql("dup-a", "55555555-5555-4555-8555-555555555555")
                  : `begin;\n${(step.locks ?? []).map((lock) => `select pg_catalog.pg_advisory_xact_lock(${lock});`).join("\n")}`
          return { done: submit(holder, sql, timeoutMs) }
        }
        if (step.action === "confirm-holder" || step.action === "confirm-signal") {
          const observer = openSession(binaries, port, name, "allure-observer")
          children.push(observer.child)
          const sql = step.action === "confirm-signal"
            ? `select count(*) from public.race_gate where step = '${step.step}'`
            : step.locks
              ? `select count(*) from pg_locks lock join pg_stat_activity activity on activity.pid = lock.pid where activity.application_name = 'allure-session-${raceId}-holder' and lock.granted and lock.locktype = 'advisory'`
              : `select count(*) from pg_stat_activity where application_name = 'allure-session-${raceId}-holder' and state = 'idle in transaction'`
          const outcome = await submit(observer, sql, timeoutMs)
          closeSession(observer)
          const count = Number(outcome.stdout.trim().split(/\r?\n/).pop())
          if (count < (step.action === "confirm-holder" && step.locks ? step.locks.length : 1)) {
            return { done: Promise.resolve({ ...outcome, status: 1, stderr: "ERROR: the holder transaction was not visible" }) }
          }
          current.holderVisible = true
          current.connected = true
          return { done: Promise.resolve({ ...outcome, status: 0, stderr: "" }) }
        }
        if (step.action === "commit-signal") {
          const signal = openSession(binaries, port, name, `allure-session-${raceId}-signal`)
          children.push(signal.child)
          const outcome = await submit(signal, `insert into public.race_gate (step) values ('${step.step}');`, timeoutMs)
          closeSession(signal)
          return { done: Promise.resolve(outcome) }
        }
        if (step.action === "start-waiter") {
          const family = concurrencyFamilies.find((item) => item.races.some((race) => race.id === raceId))
          const race = family?.races.find((item) => item.id === raceId)
          const waiterFile = race ? resolve(input.testsDirectory, race.sessions[1]) : ""
          const waiterSql = readFileSync(waiterFile, "utf8")
          const waiter = openSession(binaries, port, name, `allure-session-${raceId}-waiter`)
          children.push(waiter.child)
          const done = submit(waiter, waiterSql, Math.max(timeoutMs, raceBudgetMs)).then((outcome) => {
            current.detail = `${current.detail ?? ""}waiter: status ${outcome.status ?? "timeout"} ${outcome.stderr.replace(/\s+/g, " ").slice(0, 700)}\n`
            return outcome
          })
          const seen = await waitForWaiter(binaries, port, name, raceId, current)
          if (!seen) {
            current.detail = `${current.detail ?? ""}start-waiter: competing session was not in flight\n`
            return { done: Promise.resolve({ name: waiter.name, status: 1, stdout: "", stderr: "ERROR: the competing session was not in flight", timedOut: false }) }
          }
          current.waiterWaiting = true
          current.connected = true
          return { done }
        }
        if (step.action === "finish-holder") {
          const holder = sessions.get(holderKey)
          if (!holder) return { done: Promise.resolve({ name: "holder", status: 1, stdout: "", stderr: "ERROR: the holder session is not open", timedOut: false }) }
          const sql = finishHolderSql(raceId)
          const done = submit(holder, sql, timeoutMs).then((outcome) => {
            current.detail = `${current.detail ?? ""}finish-holder: status ${outcome.status ?? "timeout"} ${outcome.stderr.replace(/\s+/g, " ").slice(0, 500)}\n`
            return outcome
          })
          return { done }
        }
        throw new Error("Unexpected coordination step.")
      },
    }
    const result = await executeFamilies(concurrencyFamilies, input.files, database)
    for (const item of observed.values()) evidence.push(item)
    report.version = version.trim()
    report.result = result
    return report
  } finally {
    for (const child of children) if (!child.killed) child.kill()
    await cleanupCluster(directory, run)
    report.removed = !existsSync(directory)
  }
}

function finishHolderSql(raceId: string) {
  if (raceId === "exclusion" || raceId === "same-slot" || raceId === "two-customers" || raceId === "same-submission") {
    return "commit;"
  }
  return transferFinishSql
}

async function waitForWaiter(binaries: PostgresBinaries, port: number, database: string, raceId: string, evidence: RaceEvidence) {
  const observer = openSession(binaries, port, database, "allure-observer")
  const deadline = Date.now() + 8000
  try {
    while (Date.now() < deadline) {
      const outcome = await submit(observer, `select count(*) from pg_locks lock join pg_stat_activity activity on activity.pid = lock.pid where activity.application_name = 'allure-session-${raceId}-waiter' and not lock.granted`, 2000)
      const waiting = Number(outcome.stdout.trim().split(/\r?\n/).pop())
      evidence.samples.push({ at: Date.now(), sessions: 2, grantedAdvisory: evidence.holderVisible ? 1 : 0, waiting })
      if (waiting > 0) return true
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 40))
    }
    return false
  } finally {
    closeSession(observer)
  }
}

export function verdictForRace(ok: boolean, reason: string | null, proof: RaceEvidence | undefined) {
  const overlapped = Boolean(proof?.connected && proof.holderVisible && proof.waiterWaiting)
  if (!overlapped) return "BLOCKED"
  if (!ok || reason === "a race session timed out") return "FAIL"
  return "PASS"
}
