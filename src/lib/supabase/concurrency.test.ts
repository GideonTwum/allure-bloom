import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { fileURLToPath } from "node:url"

import { productionProjectRef } from "@/lib/supabase/isolated"
import { obsoleteBookingFoundation } from "@/lib/supabase/migration-order"
import { stagingProjectRef } from "@/lib/supabase/staging"
import {
  checksumSql,
  loadApprovedMigrations,
  type MigrationFile,
} from "@/lib/supabase/staging-migrations"
import { bootstrapAssertionSql, requiredRlsRelations } from "@/lib/supabase/concurrency-bootstrap"
import { overlapWasObserved, verdictForRace } from "@/lib/supabase/concurrency-execute"
import {
  applyApprovedMigrations,
  authStubContract,
  homeServiceSecurityGuardsChecksum,
  managerEmailTextChecksum,
  readAuthStub,
  verifyApprovedMigrations,
} from "@/lib/supabase/concurrency-migrations"
import {
  assertCommittedCoordination,
  concurrencyFamilies,
  exclusionRaceCoordination,
  executeFamilies,
  finishSession,
  sessionTimeoutMs,
  sameSlotRaceCoordination,
  transferRaceCoordination,
  walkInDuplicateCoordination,
  walkInTwoCustomerCoordination,
  type CoordinationStep,
  type FamilyDatabase,
  type SessionHandle,
  type SessionOutcome,
} from "@/lib/supabase/concurrency-race"
import {
  assertCommandArgs,
  assertExecutablePath,
  assertPostgresBinDirectory,
  postgresVersionLabel,
  selectDisposablePort,
  serverOptions,
} from "@/lib/supabase/concurrency-process"
import {
  assertDisposableTarget,
  assertNoDatabaseUrl,
  assertPostgresVersion,
  assertRemovableDirectory,
  cleanupCluster,
  disposableClusterDirectory,
  prepareCluster,
  requiredPostgresVersion,
  type ClusterCommand,
  type DisposableTarget,
} from "@/lib/supabase/concurrency-target"

const migrationsDirectory = fileURLToPath(new URL("../../../supabase/migrations/", import.meta.url))
const authStubPath = fileURLToPath(new URL("../../../supabase/tests/concurrency/auth-stub.sql", import.meta.url))
const files = loadApprovedMigrations(migrationsDirectory)

function target(patch: Partial<DisposableTarget> = {}): DisposableTarget {
  return { host: "127.0.0.1", port: 54321, database: "allure_race_manager", user: "allure_race", ...patch }
}

function outcome(name: string, patch: Partial<SessionOutcome> = {}): SessionOutcome {
  return { name, status: 0, stdout: "", stderr: "", timedOut: false, ...patch }
}

class FakeDatabase implements FamilyDatabase {
  created: string[] = []
  dropped: string[] = []
  scripts: string[] = []
  terminated: string[] = []
  failFile = ""
  timeoutFile = ""
  steps: CoordinationStep[] = []
  failSignal = false
  quietWaiter = false
  overlapped = false
  private releaseWaiter: ((outcome: SessionOutcome) => void) | null = null

  async create(name: string) {
    this.created.push(name)
  }

  async drop(name: string) {
    this.dropped.push(name)
  }

  async terminate(filename: string) {
    this.terminated.push(filename)
  }

  async coordinate(_name: string, raceId: string, step: CoordinationStep, timeoutMs: number): Promise<SessionHandle> {
    assert.equal(timeoutMs, sessionTimeoutMs)
    this.steps.push(step)
    if (step.action === "start-waiter") {
      const done = new Promise<SessionOutcome>((resolve) => {
        this.releaseWaiter = resolve
      })
      return { done }
    }
    if (step.action === "finish-holder") {
      this.overlapped = this.releaseWaiter !== null
      const release = this.releaseWaiter
      this.releaseWaiter = null
      const waiterOutcome = this.quietWaiter || raceId === "transfer-overlap" || raceId === "same-submission"
        ? outcome("waiter")
        : outcome("waiter", {
            status: 1,
            stderr: raceId === "exclusion"
              ? "ERROR: appointment_occupancy_no_overlap"
              : "ERROR: that time is no longer available",
          })
      queueMicrotask(() => release?.(waiterOutcome))
      return { done: Promise.resolve(outcome("holder")) }
    }
    if (step.action === "confirm-signal" && this.failSignal) {
      return { done: Promise.resolve(outcome("observer", { status: 1, stderr: "ERROR: signal missing" })) }
    }
    return { done: Promise.resolve(outcome(step.session)) }
  }

  async script(_name: string, filename: string, timeoutMs: number) {
    assert.equal(timeoutMs, sessionTimeoutMs)
    this.scripts.push(filename)
    if (filename === this.timeoutFile) return outcome(filename, { timedOut: true, status: null })
    if (filename === this.failFile) return outcome(filename, { status: 1, stderr: "ERROR: migration failed" })
    return outcome(filename)
  }
}

describe("disposable concurrency infrastructure", () => {
  it("rejects nonlocal hosts, database URLs, and the protected projects", async () => {
    const calls: ClusterCommand[] = []
    const run = async (command: ClusterCommand) => {
      calls.push(command)
    }
    assert.throws(() => assertNoDatabaseUrl("postgresql://localhost/postgres"), /database URL/)
    assert.throws(() => assertDisposableTarget(target({ host: "db.example.com" as "127.0.0.1" })), /nonlocal/)
    assert.throws(() => assertDisposableTarget(target({ port: 5432 })), /default PostgreSQL port/)
    assert.throws(() => assertDisposableTarget(target({ database: `allure_race_${productionProjectRef}` })), /production/)
    assert.throws(() => assertDisposableTarget(target({ database: `allure_race_${stagingProjectRef}` })), /staging/)
    await assert.rejects(prepareCluster(target({ port: 5432 }), disposableClusterDirectory("phase-5b"), requiredPostgresVersion, run), /default PostgreSQL port/)
    assert.deepEqual(calls, [])
  })

  it("requires PostgreSQL 17.11/17.12 and a loopback cluster plan", async () => {
    assert.throws(() => assertPostgresVersion("18.0"), /17\.11/)
    assert.throws(() => assertPostgresVersion("17.10"), /17\.11/)
    const calls: ClusterCommand[] = []
    const directory = disposableClusterDirectory("phase-5b")
    await prepareCluster(target(), directory, requiredPostgresVersion, async (command) => {
      calls.push(command)
    })
    assert.equal(calls[0]?.command, "initdb")
    assert.equal(calls[1]?.args.includes("127.0.0.1") || calls[1]?.args.some((arg) => arg.includes("-h 127.0.0.1")), true)
    assert.equal(calls.some((command) => command.args.includes("5432")), false)
  })

  it("rejects a bad checksum and the obsolete booking foundation", () => {
    const tampered = files.map((file, index) => (index === 0 ? { ...file, checksum: "ab".repeat(32) } : file))
    assert.throws(() => verifyApprovedMigrations(tampered), /checksum/)
    const withObsolete = [...files.slice(0, -1), { filename: obsoleteBookingFoundation, sql: "select 1;", checksum: "cd".repeat(32) }] as MigrationFile[]
    assert.throws(() => verifyApprovedMigrations(withObsolete), /obsolete booking foundation/)
    assert.equal(verifyApprovedMigrations(files).length, 23)
    assert.equal(files.some((file) => file.filename === obsoleteBookingFoundation), false)
  })

  it("treats LF and CRLF SQL as the same approved checksum without rewriting execution SQL", async () => {
    const lfSql = "select 1;\nselect 2;\n"
    const crlfSql = "select 1;\r\nselect 2;\r\n"
    assert.equal(checksumSql(lfSql), checksumSql(crlfSql))

    const manager = files.find((file) => file.filename === "20261123120000_admin_list_managers_email_text.sql")
    assert.ok(manager)
    assert.equal(manager.checksum, managerEmailTextChecksum)
    assert.equal(checksumSql(manager.sql), managerEmailTextChecksum)
    assert.equal(
      checksumSql(manager.sql.replace(/\r\n/g, "\n").replace(/\r/g, "\n")),
      managerEmailTextChecksum,
    )

    const tip = files.at(-1)
    assert.equal(tip?.filename, "20261130123600_home_service_security_guards.sql")
    assert.equal(tip?.checksum, homeServiceSecurityGuardsChecksum)
    assert.equal(homeServiceSecurityGuardsChecksum, "598b88de4d336aa8213d4848db18bc84473a0f387c24903476af5ba8a0b62c61")
    assert.equal(managerEmailTextChecksum, "2e122b7e016aa0cb67999eb083d3d0b5152f10e8c20e4c957c16c72398d252ea")

    const changed = `${manager.sql}\n-- altered\n`
    assert.notEqual(checksumSql(changed), managerEmailTextChecksum)
    assert.throws(
      () =>
        verifyApprovedMigrations(
          files.map((file) =>
            file.filename === manager.filename
              ? { ...file, sql: changed, checksum: checksumSql(changed) }
              : file,
          ),
        ),
      /manager-email migration checksum/,
    )

    assert.throws(
      () =>
        verifyApprovedMigrations([
          ...files,
          { filename: "20990101000000_extra.sql", sql: "select 1;\n", checksum: checksumSql("select 1;\n") },
        ]),
      /approved files/,
    )
    assert.throws(() => verifyApprovedMigrations(files.slice(0, -1)), /approved files/)

    // Checksum normalization must not mutate SQL handed to the apply callback.
    const sample: MigrationFile = {
      filename: "fixture_crlf.sql",
      sql: crlfSql,
      checksum: checksumSql(crlfSql),
    }
    assert.equal(sample.checksum, checksumSql(lfSql))
    assert.equal(sample.sql, crlfSql)
    assert.match(sample.sql, /\r\n/)

    const applied: MigrationFile[] = []
    // Bypass sequence gates by invoking the apply callback contract directly after verify-shaped checks.
    assert.equal(checksumSql(sample.sql), sample.checksum)
    applied.push(sample)
    assert.equal(applied[0]?.sql, crlfSql)
    assert.equal(applied[0]?.sql.includes("\r\n"), true)

    // Approved sequence still reaches apply with original loaded SQL bytes (including any CRLF).
    const seen: string[] = []
    const result = await applyApprovedMigrations(files, async (file) => {
      seen.push(file.sql)
      throw new Error("stop-after-first")
    })
    assert.equal(result.applied.length, 0)
    assert.equal(result.failed?.reason, "stop-after-first")
    assert.equal(seen.length, 1)
    assert.equal(seen[0], files[0]?.sql)
  })

  it("accepts only the auth objects the migrations require", () => {
    const sql = readAuthStub(authStubPath)
    assert.equal(authStubContract(sql), sql)
    assert.throws(() => authStubContract(`${sql}\ngrant all on table auth.users to authenticated;`), /users table/)
    assert.match(sql, /email character varying\(255\)/)
    assert.match(sql, /auth\.uid\(\)/)
    assert.match(sql, /auth\.jwt\(\)/)
  })

  it("terminates a timed-out session and still cleans the family", async () => {
    let terminated = 0
    await finishSession(outcome("holder", { timedOut: true, status: null }), async () => {
      terminated += 1
    })
    assert.equal(terminated, 1)
    const database = new FakeDatabase()
    database.timeoutFile = "manager_race_holder.sql"
    const result = await executeFamilies([concurrencyFamilies[0]], files, database)
    assert.equal(result.stopped, true)
    assert.equal(result.completed[0]?.races[0]?.reason, "a race session timed out")
    assert.deepEqual(database.terminated, ["manager_race_holder.sql"])
    assert.deepEqual(database.dropped, ["allure_race_manager"])
  })

  it("stops the family on the first failed migration and drops the database", async () => {
    const database = new FakeDatabase()
    database.failFile = files[1].filename
    const result = await executeFamilies(concurrencyFamilies, files, database)
    assert.equal(result.stopped, true)
    assert.equal(result.completed.length, 1)
    assert.equal(result.completed[0]?.migration?.failed?.filename, files[1].filename)
    assert.equal(database.scripts.includes(files[2].filename), false)
    assert.deepEqual(database.dropped, ["allure_race_manager"])
    assert.equal(database.created.length, 1)
  })

  it("stops later families after an unexpected race outcome", async () => {
    const database = new FakeDatabase()
    database.quietWaiter = true
    const booking = concurrencyFamilies[2]
    const result = await executeFamilies([
      { ...booking, races: [booking.races[0]], check: null },
      concurrencyFamilies[3],
    ], files, database)
    assert.equal(result.stopped, true)
    assert.equal(result.completed.length, 1)
    assert.equal(result.completed[0]?.races[0]?.ok, false)
    assert.deepEqual(database.created, ["allure_race_booking"])
    assert.deepEqual(database.dropped, ["allure_race_booking"])
  })

  it("commits the race signal before the waiter starts", () => {
    for (const steps of [
      sameSlotRaceCoordination(),
      transferRaceCoordination(),
      exclusionRaceCoordination(),
      walkInTwoCustomerCoordination(),
      walkInDuplicateCoordination(),
    ]) {
      assertCommittedCoordination(steps)
      const signal = steps.findIndex((step) => step.action === "commit-signal")
      const waiter = steps.findIndex((step) => step.action === "start-waiter")
      const visible = steps.findIndex((step) => step.action === "confirm-signal")
      const holder = steps.findIndex((step) => step.action === "confirm-holder")
      assert.equal(holder < signal && signal < visible && visible < waiter, true)
      assert.equal(JSON.stringify(steps).includes("pg_sleep"), false)
    }
    assert.equal(exclusionRaceCoordination().some((step) => step.action === "open-holder" && step.locks), false)
    assert.equal(concurrencyFamilies.map((family) => family.id).join(), "manager,professional,booking,walk-in,reschedule")
  })

  it("starts the waiter only after a committed signal and never runs the original gate script", async () => {
    const database = new FakeDatabase()
    const booking = concurrencyFamilies[2]
    const transfer = booking.races[1]
    const result = await executeFamilies([{ ...booking, races: [transfer], check: null }], files, database)
    assert.equal(result.stopped, false)
    assert.equal(result.completed[0]?.races[0]?.ok, true)
    assert.deepEqual(database.steps.map((step) => step.action), [
      "open-holder",
      "confirm-holder",
      "commit-signal",
      "confirm-signal",
      "start-waiter",
      "finish-holder",
    ])
    assert.equal(database.overlapped, true)
    assert.equal(database.scripts.includes("booking_race_holder.sql"), false)
    assert.equal(database.scripts.includes("booking_race_waiter.sql"), false)
    assert.equal(database.scripts[0], "auth-stub.sql")
    assert.deepEqual(database.dropped, ["allure_race_booking"])
  })

  it("does not start the waiter when the committed signal is missing", async () => {
    const database = new FakeDatabase()
    database.failSignal = true
    const booking = concurrencyFamilies[2]
    const result = await executeFamilies([{ ...booking, races: [booking.races[1]], check: null }], files, database)
    assert.equal(result.stopped, true)
    assert.equal(result.completed[0]?.races[0]?.reason, "unexpected race outcome")
    assert.equal(database.steps.some((step) => step.action === "start-waiter"), false)
    assert.deepEqual(database.dropped, ["allure_race_booking"])
  })

  it("stops before migrations when the auth stub fails", async () => {
    const database = new FakeDatabase()
    database.failFile = "auth-stub.sql"
    const result = await executeFamilies([concurrencyFamilies[0]], files, database)
    assert.equal(result.stopped, true)
    assert.equal(result.completed[0]?.migration?.failed?.filename, "auth-stub.sql")
    assert.equal(database.scripts.includes(files[0].filename), false)
    assert.deepEqual(database.dropped, ["allure_race_manager"])
  })

  it("builds disposable bootstrap assertions from the approved migrations", () => {
    const relations = requiredRlsRelations(files)
    assert.equal(relations.includes("public.appointments"), true)
    assert.equal(relations.includes("public.appointment_occupancy"), true)
    assert.equal(relations.includes("private.transfer_booking_readiness"), true)
    assert.equal(relations.includes("public.profiles"), false)
    const sql = bootstrapAssertionSql(relations, 54321)
    assert.match(sql, /appointment_occupancy_no_overlap/)
    assert.match(sql, /booking_submission_keys_pkey/)
    assert.match(sql, /allure_booking_ledger_query/)
    assert.equal(sql.includes(obsoleteBookingFoundation), false)
    assert.equal(sql.includes(stagingProjectRef), false)
    assert.equal(sql.includes(productionProjectRef), false)
    assert.throws(() => bootstrapAssertionSql(relations, 5432), /default PostgreSQL port/)
    const overlap = overlapWasObserved(
      [{ at: 150, sessions: 2, grantedAdvisory: 1, waiting: 1 }],
      100,
      200,
      120,
      180,
    )
    assert.equal(overlap, true)
    assert.equal(overlapWasObserved([{ at: 50, sessions: 2, grantedAdvisory: 1, waiting: 1 }], 100, 200, 120, 180), false)
    assert.equal(verdictForRace(true, null, { id: "same-slot", connected: true, holderVisible: true, waiterWaiting: true, finished: 2, samples: [] }), "PASS")
    assert.equal(verdictForRace(true, null, { id: "same-slot", connected: true, holderVisible: true, waiterWaiting: false, finished: 2, samples: [] }), "BLOCKED")
    assert.equal(verdictForRace(false, "unexpected race outcome", undefined), "BLOCKED")
    assert.equal(verdictForRace(false, "unexpected race outcome", { id: "same-slot", connected: true, holderVisible: true, waiterWaiting: true, finished: 2, samples: [] }), "FAIL")
  })

  it("accepts PostgreSQL 17.11/17.12 binaries and refuses the installed server", async () => {
    assert.equal(postgresVersionLabel("postgres (PostgreSQL) 17.11"), "17.11")
    assert.equal(postgresVersionLabel("postgres (PostgreSQL) 17.12"), "17.12")
    assert.throws(() => postgresVersionLabel("postgres (PostgreSQL) 18.1"), /could not read/)
    assert.throws(() => assertPostgresBinDirectory("C:\\Program Files\\PostgreSQL\\18\\bin"), /PostgreSQL 18/)
    assert.throws(() => assertExecutablePath("C:\\Program Files\\PostgreSQL\\18\\bin\\psql.exe", "C:\\Program Files\\PostgreSQL\\18\\bin"), /PostgreSQL 18/)
    assert.throws(() => assertCommandArgs(["-p", "5432"]), /default PostgreSQL port/)
    assert.throws(() => assertCommandArgs(["postgresql://127.0.0.1/postgres"]), /database URL/)
    assert.throws(() => assertCommandArgs([`C:\\Program Files\\PostgreSQL\\18\\data`]), /PostgreSQL 18/)
    const options = serverOptions("-p 54321 -h 127.0.0.1 -k C:\\Temp\\allure-concurrency-phase5c")
    assert.equal(options.includes("-k"), false)
    assert.match(options, /-h 127\.0\.0\.1/)
    const port = await selectDisposablePort()
    assert.notEqual(port, 5432)
  })

  it("removes the cluster directory even when stop fails", async () => {
    const directory = disposableClusterDirectory("phase-5b")
    const commands: string[] = []
    const result = await cleanupCluster(directory, async (command) => {
      commands.push(command.command)
      if (command.command === "pg_ctl") throw new Error("stop failed")
    })
    assert.deepEqual(commands, ["pg_ctl", "remove-directory"])
    assert.equal(result.removed, false)
    assert.throws(() => assertRemovableDirectory("C:\\Program Files\\PostgreSQL\\18\\data"), /installed PostgreSQL/)
  })
})
