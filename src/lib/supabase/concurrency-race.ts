import { localMigrationOrder } from "@/lib/supabase/migration-order"
import { applyApprovedMigrations, verifyApprovedMigrations, type MigrationApplyResult } from "@/lib/supabase/concurrency-migrations"
import type { MigrationFile } from "@/lib/supabase/staging-migrations"

export const staffLock = 4811206103000
export const professionalLock = 4811206104000
export const sessionTimeoutMs = 15000

export type SessionOutcome = {
  name: string
  status: number | null
  stdout: string
  stderr: string
  timedOut: boolean
}

export type RaceRule = {
  id: string
  sessions: readonly [string, string]
  expectedFailures: 0 | 1
  expectedError?: string
  coordination: readonly CoordinationStep[]
}

export type CoordinationStep =
  | { action: "open-holder"; session: "holder"; locks?: readonly number[]; staged?: string }
  | { action: "confirm-holder"; session: "observer"; locks?: readonly number[]; staged?: string }
  | { action: "commit-signal"; session: "signal"; step: string }
  | { action: "confirm-signal"; session: "observer"; step: string }
  | { action: "start-waiter"; session: "waiter" }
  | { action: "finish-holder"; session: "holder" }

export type ConcurrencyFamily = {
  id: "manager" | "professional" | "booking" | "walk-in" | "reschedule"
  database: string
  fixtures: readonly string[]
  races: readonly RaceRule[]
  check: string | null
}

export const concurrencyFamilies: readonly ConcurrencyFamily[] = [
  {
    id: "manager",
    database: "allure_race_manager",
    fixtures: ["manager_management.sql"],
    races: [{ id: "manager-revocation", sessions: ["manager_race_holder.sql", "manager_race_waiter.sql"], expectedFailures: 0, coordination: [] }],
    check: null,
  },
  {
    id: "professional",
    database: "allure_race_professional",
    fixtures: ["professional_management.sql"],
    races: [{ id: "professional-revocation", sessions: ["professional_race_holder.sql", "professional_race_waiter.sql"], expectedFailures: 0, coordination: [] }],
    check: null,
  },
  {
    id: "booking",
    database: "allure_race_booking",
    fixtures: ["professional_booking.sql", "booking_race_setup.sql"],
    races: [
      { id: "same-slot", sessions: ["booking_race_hold.sql", "booking_race_hold.sql"], expectedFailures: 1, expectedError: "that time is no longer available", coordination: sameSlotRaceCoordination() },
      { id: "transfer-overlap", sessions: ["booking_race_holder.sql", "booking_race_waiter.sql"], expectedFailures: 0, coordination: transferRaceCoordination() },
      { id: "exclusion", sessions: ["booking_race_exclude_holder.sql", "booking_race_exclude_waiter.sql"], expectedFailures: 1, expectedError: "appointment_occupancy_no_overlap", coordination: exclusionRaceCoordination() },
    ],
    check: "booking_race_check.sql",
  },
  {
    id: "walk-in",
    database: "allure_race_walk_in",
    fixtures: ["walk_in_booking.sql"],
    races: [
      { id: "two-customers", sessions: ["walk_in_race_a.sql", "walk_in_race_b.sql"], expectedFailures: 1, expectedError: "that time is no longer available", coordination: walkInTwoCustomerCoordination() },
      { id: "same-submission", sessions: ["walk_in_dup_a.sql", "walk_in_dup_b.sql"], expectedFailures: 0, coordination: walkInDuplicateCoordination() },
    ],
    check: "walk_in_race_check.sql",
  },
  {
    id: "reschedule",
    database: "allure_race_reschedule",
    fixtures: ["walk_in_reschedule.sql"],
    races: [
      {
        id: "reschedule-same-key",
        sessions: ["reschedule_dup_a.sql", "reschedule_dup_b.sql"],
        expectedFailures: 0,
        coordination: rescheduleDuplicateCoordination(),
      },
      {
        id: "reschedule-vs-booking",
        sessions: ["reschedule_race_slot_a.sql", "reschedule_race_slot_b.sql"],
        expectedFailures: 1,
        expectedError: "that time is no longer available",
        coordination: rescheduleVersusBookingCoordination(),
      },
      {
        id: "cancel-vs-reschedule",
        sessions: ["reschedule_cancel_holder.sql", "reschedule_cancel_waiter.sql"],
        expectedFailures: 1,
        expectedError: "that appointment cannot move to the requested status",
        coordination: rescheduleCancelCoordination(),
      },
    ],
    check: "reschedule_race_check.sql",
  },
]

export function sameSlotRaceCoordination(): CoordinationStep[] {
  return [
    { action: "open-holder", session: "holder", staged: "same-slot" },
    { action: "confirm-holder", session: "observer", staged: "same-slot" },
    { action: "commit-signal", session: "signal", step: "same-open" },
    { action: "confirm-signal", session: "observer", step: "same-open" },
    { action: "start-waiter", session: "waiter" },
    { action: "finish-holder", session: "holder" },
  ]
}

export function transferRaceCoordination(): CoordinationStep[] {
  return [
    { action: "open-holder", session: "holder", locks: [staffLock, professionalLock] },
    { action: "confirm-holder", session: "observer", locks: [staffLock, professionalLock] },
    { action: "commit-signal", session: "signal", step: "locked" },
    { action: "confirm-signal", session: "observer", step: "locked" },
    { action: "start-waiter", session: "waiter" },
    { action: "finish-holder", session: "holder" },
  ]
}

export function exclusionRaceCoordination(): CoordinationStep[] {
  return [
    { action: "open-holder", session: "holder", staged: "occupancy" },
    { action: "confirm-holder", session: "observer", staged: "occupancy" },
    { action: "commit-signal", session: "signal", step: "exclude-open" },
    { action: "confirm-signal", session: "observer", step: "exclude-open" },
    { action: "start-waiter", session: "waiter" },
    { action: "finish-holder", session: "holder" },
  ]
}

export function walkInTwoCustomerCoordination(): CoordinationStep[] {
  return [
    { action: "open-holder", session: "holder", staged: "walk-in-a" },
    { action: "confirm-holder", session: "observer", staged: "walk-in-a" },
    { action: "commit-signal", session: "signal", step: "walk-open" },
    { action: "confirm-signal", session: "observer", step: "walk-open" },
    { action: "start-waiter", session: "waiter" },
    { action: "finish-holder", session: "holder" },
  ]
}

export function walkInDuplicateCoordination(): CoordinationStep[] {
  return [
    { action: "open-holder", session: "holder", staged: "walk-in-dup" },
    { action: "confirm-holder", session: "observer", staged: "walk-in-dup" },
    { action: "commit-signal", session: "signal", step: "dup-open" },
    { action: "confirm-signal", session: "observer", step: "dup-open" },
    { action: "start-waiter", session: "waiter" },
    { action: "finish-holder", session: "holder" },
  ]
}

export function rescheduleDuplicateCoordination(): CoordinationStep[] {
  return [
    { action: "open-holder", session: "holder", staged: "reschedule-dup" },
    { action: "confirm-holder", session: "observer", staged: "reschedule-dup" },
    { action: "commit-signal", session: "signal", step: "reschedule-dup-open" },
    { action: "confirm-signal", session: "observer", step: "reschedule-dup-open" },
    { action: "start-waiter", session: "waiter" },
    { action: "finish-holder", session: "holder" },
  ]
}

export function rescheduleVersusBookingCoordination(): CoordinationStep[] {
  return [
    { action: "open-holder", session: "holder", staged: "reschedule-slot" },
    { action: "confirm-holder", session: "observer", staged: "reschedule-slot" },
    { action: "commit-signal", session: "signal", step: "reschedule-slot-open" },
    { action: "confirm-signal", session: "observer", step: "reschedule-slot-open" },
    { action: "start-waiter", session: "waiter" },
    { action: "finish-holder", session: "holder" },
  ]
}

export function rescheduleCancelCoordination(): CoordinationStep[] {
  return [
    { action: "open-holder", session: "holder", staged: "reschedule-cancel" },
    { action: "confirm-holder", session: "observer", staged: "reschedule-cancel" },
    { action: "commit-signal", session: "signal", step: "reschedule-cancel-open" },
    { action: "confirm-signal", session: "observer", step: "reschedule-cancel-open" },
    { action: "start-waiter", session: "waiter" },
    { action: "finish-holder", session: "holder" },
  ]
}

export function assertCommittedCoordination(steps: readonly CoordinationStep[]) {
  const at = (action: CoordinationStep["action"]) => steps.findIndex((step) => step.action === action)
  const opened = at("open-holder")
  const confirmed = at("confirm-holder")
  const signal = at("commit-signal")
  const visible = at("confirm-signal")
  const waiter = at("start-waiter")
  const finish = at("finish-holder")
  const open = steps[opened]
  const confirm = steps[confirmed]
  const committed = steps[signal]
  const seen = steps[visible]
  if (
    open?.action !== "open-holder"
    || confirm?.action !== "confirm-holder"
    || committed?.action !== "commit-signal"
    || seen?.action !== "confirm-signal"
    || confirmed < opened
    || signal < confirmed
    || visible < signal
    || waiter < visible
    || finish < waiter
  ) {
    throw new Error("The waiter must observe a committed signal after the holder transaction is visible.")
  }
  if (JSON.stringify(open.locks ?? null) !== JSON.stringify(confirm.locks ?? null) || (open.staged ?? null) !== (confirm.staged ?? null)) {
    throw new Error("The observer must confirm the holder transaction that is still open.")
  }
  if (committed.step !== seen.step || committed.session !== "signal") {
    throw new Error("The race signal must commit on its own session.")
  }
  if (steps.some((step) => JSON.stringify(step).toLowerCase().includes("pg_sleep") || JSON.stringify(step).includes("race_gate"))) {
    throw new Error("Sleep is not proof of the intended interleaving.")
  }
  return steps
}

export async function finishSession(outcome: SessionOutcome, terminate: () => Promise<void>) {
  if (outcome.timedOut) await terminate()
  return outcome
}

export function classifyRace(outcomes: readonly SessionOutcome[], rule: RaceRule) {
  if (outcomes.length !== 2 || outcomes[0]?.name !== rule.sessions[0] || outcomes[1]?.name !== rule.sessions[1]) {
    return { ok: false, reason: "unexpected race outcome" }
  }
  if (outcomes.some((outcome) => outcome.timedOut)) return { ok: false, reason: "a race session timed out" }
  const failed = outcomes.filter((outcome) => outcome.status !== 0 || /^error:/im.test(outcome.stderr))
  if (failed.length !== rule.expectedFailures) return { ok: false, reason: "unexpected race outcome" }
  if (rule.expectedError && failed.some((outcome) => !`${outcome.stderr}\n${outcome.stdout}`.toLowerCase().includes(rule.expectedError ?? ""))) {
    return { ok: false, reason: "unexpected race outcome" }
  }
  return { ok: true, reason: null }
}

export type SessionHandle = {
  done: Promise<SessionOutcome>
}

export type FamilyDatabase = {
  create(name: string): Promise<void>
  script(name: string, filename: string, timeoutMs: number): Promise<SessionOutcome>
  coordinate?(database: string, raceId: string, step: CoordinationStep, timeoutMs: number): Promise<SessionHandle>
  terminate?(filename: string): Promise<void>
  drop(name: string): Promise<void>
}

const authStubScript = "auth-stub.sql"

export type FamilyResult = {
  id: string
  migration: MigrationApplyResult | null
  races: { id: string; ok: boolean; reason: string | null }[]
  dropped: boolean
}

export async function executeFamily(
  family: ConcurrencyFamily,
  files: readonly MigrationFile[],
  database: FamilyDatabase,
) {
  verifyApprovedMigrations(files)
  let dropped = false
  const drop = async () => {
    if (dropped) return
    dropped = true
    await database.drop(family.database)
  }
  try {
    await database.create(family.database)
    const stub = await database.script(family.database, authStubScript, sessionTimeoutMs)
    if (stub.timedOut || stub.status !== 0) throw new Error(`${authStubScript} did not commit`)
    const migration = await applyApprovedMigrations(files, async (file) => {
      const outcome = await database.script(family.database, file.filename, sessionTimeoutMs)
      if (outcome.timedOut || outcome.status !== 0) throw new Error(outcome.stderr || "migration failed")
    })
    if (migration.failed) {
      await drop()
      return { id: family.id, migration, races: [], dropped } satisfies FamilyResult
    }
    for (const fixture of family.fixtures) {
      const outcome = await database.script(family.database, fixture, sessionTimeoutMs)
      if (outcome.timedOut || outcome.status !== 0) throw new Error(`${fixture} did not commit\n${outcome.stderr}`.slice(-4000))
    }
    const races = []
    for (const rule of family.races) {
      const coordinated = rule.coordination.length > 0 ? await coordinatedOutcomes(database, family.database, rule) : null
      if (coordinated && "failed" in coordinated) {
        races.push({ id: rule.id, ok: false, reason: coordinated.failed })
        await drop()
        return { id: family.id, migration, races, dropped } satisfies FamilyResult
      }
      const outcomes = coordinated
        ? coordinated.outcomes
        : await Promise.all(rule.sessions.map(async (name) => {
          const outcome = await database.script(family.database, name, sessionTimeoutMs)
          if (outcome.timedOut) await database.terminate?.(name)
          return outcome
        }))
      const classified = classifyRace(outcomes.map((outcome, index) => ({ ...outcome, name: rule.sessions[index] })), rule)
      races.push({ id: rule.id, ok: classified.ok, reason: classified.reason })
      if (!classified.ok) {
        await drop()
        return { id: family.id, migration, races, dropped } satisfies FamilyResult
      }
    }
    if (family.check) {
      const check = await database.script(family.database, family.check, sessionTimeoutMs)
      if (check.timedOut || check.status !== 0) throw new Error(`${family.check} failed`)
    }
    await drop()
    return { id: family.id, migration, races, dropped } satisfies FamilyResult
  } catch (error) {
    await drop()
    const message = error instanceof Error ? error.message : "family failed"
    const named = message.split(" ")[0]
    return {
      id: family.id,
      migration: { applied: [], failed: { filename: named?.endsWith(".sql") ? named : family.fixtures[0] ?? localMigrationOrder[0], reason: message } },
      races: [],
      dropped,
    } satisfies FamilyResult
  }
}

async function coordinatedOutcomes(
  database: FamilyDatabase,
  databaseName: string,
  rule: RaceRule,
): Promise<{ outcomes: SessionOutcome[] } | { failed: string }> {
  assertCommittedCoordination(rule.coordination)
  if (!database.coordinate) return { failed: "unexpected race outcome" }
  let waiter: Promise<SessionOutcome> | null = null
  let holder: SessionOutcome | null = null
  for (const step of rule.coordination) {
    const handle = await database.coordinate(databaseName, rule.id, step, sessionTimeoutMs)
    if (step.action === "start-waiter") {
      waiter = handle.done.then(async (outcome) => {
        if (outcome.timedOut) await database.terminate?.(rule.sessions[1])
        return { ...outcome, name: rule.sessions[1] }
      })
      continue
    }
    const outcome = await handle.done
    if (outcome.timedOut) {
      await database.terminate?.(rule.sessions[0])
      const waiting = waiter
        ? await waiter
        : { name: rule.sessions[1], status: null, stdout: "", stderr: "", timedOut: true }
      return { outcomes: [{ ...outcome, name: rule.sessions[0] }, waiting] }
    }
    if (step.action !== "finish-holder" && outcome.status !== 0) return { failed: "unexpected race outcome" }
    if (step.action === "finish-holder") holder = { ...outcome, name: rule.sessions[0] }
  }
  if (!holder || !waiter) return { failed: "unexpected race outcome" }
  return { outcomes: [holder, await waiter] }
}

export async function executeFamilies(
  families: readonly ConcurrencyFamily[],
  files: readonly MigrationFile[],
  database: FamilyDatabase,
) {
  const completed: FamilyResult[] = []
  for (const family of families) {
    const result = await executeFamily(family, files, database)
    completed.push(result)
    const raceFailed = result.races.some((race) => !race.ok)
    if (result.migration?.failed || raceFailed) return { completed, stopped: true }
  }
  return { completed, stopped: false }
}
