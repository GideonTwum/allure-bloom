import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { describe, it } from "node:test"
import { fileURLToPath } from "node:url"

import { localMigrationOrder } from "@/lib/supabase/migration-order"
import {
  nextWalkInStatus,
  walkInDeskDecision,
  type WalkInSubject,
} from "./booking-operations.ts"

const migrations = fileURLToPath(new URL("../../../supabase/migrations/", import.meta.url))
const now = new Date("2026-11-16T12:00:00.000Z")

function sql(filename: string) {
  return readFileSync(`${migrations}${filename}`, "utf8").replace(/--.*$/gm, "")
}

function visit(overrides: Partial<WalkInSubject> = {}): WalkInSubject {
  return {
    branchId: "accra",
    visitType: "walk-in",
    status: "confirmed",
    startsAt: "2026-11-16T11:00:00.000Z",
    ...overrides,
  }
}

describe("booking operation security", () => {
  it("places the completion guard immediately after the walk-in desk migration", () => {
    const guard = localMigrationOrder.indexOf("20261116120000_walk_in_completion_guard.sql")
    const desk = localMigrationOrder.indexOf("20261116110000_walk_in_desk_operations.sql")
    assert.equal(guard, desk + 1)
    assert.equal(localMigrationOrder[guard + 1], "20261116130000_studio_customer_directory.sql")
  })

  it("refuses home completion, another studio, and a caller who is not studio staff", () => {
    const home = walkInDeskDecision({
      role: "owner",
      assignedBranchIds: ["accra", "kumasi"],
      appointment: visit({ visitType: "home" }),
      action: "complete",
      now,
    })
    assert.equal(home.ok, false)
    const otherStudio = walkInDeskDecision({
      role: "manager",
      assignedBranchIds: ["accra"],
      appointment: visit({ branchId: "kumasi" }),
      action: "complete",
      now,
    })
    assert.equal(otherStudio.ok, false)
    const customer = walkInDeskDecision({
      role: "customer",
      assignedBranchIds: ["accra"],
      appointment: visit(),
      action: "complete",
      now,
    })
    assert.equal(customer.ok, false)
  })

  it("rejects a second completion after the status has changed", () => {
    const first = walkInDeskDecision({
      role: "owner",
      assignedBranchIds: ["accra"],
      appointment: visit(),
      action: "complete",
      now,
    })
    assert.equal(first.ok, true)
    const replay = walkInDeskDecision({
      role: "owner",
      assignedBranchIds: ["accra"],
      appointment: visit({ status: nextWalkInStatus("complete") }),
      action: "complete",
      now,
    })
    assert.equal(replay.ok, false)
  })

  it("restricts direct completion to a locked confirmed walk-in", () => {
    const body = sql("20261116120000_walk_in_completion_guard.sql")
    assert.match(body, /security definer/)
    assert.match(body, /set search_path = pg_catalog, public, private/)
    assert.match(body, /private\.lock_professional_writes\(\)/)
    assert.match(body, /for update/)
    assert.match(body, /private\.require_studio_staff\(current_row\.branch_id\)/)
    assert.match(body, /visit_type is distinct from 'walk-in'/)
    assert.match(body, /status is distinct from 'confirmed'/)
    assert.match(body, /starts_at > pg_catalog\.clock_timestamp\(\)/)
    assert.match(body, /'booking_completed'/)
    assert.doesNotMatch(body, /delete from public\.appointment_occupancy/)
    assert.match(body, /revoke all on function public\.complete_appointment\(uuid\)/)
    assert.match(body, /from public, anon, authenticated, service_role/)
    assert.match(body, /grant execute on function public\.complete_appointment\(uuid\) to authenticated/)
  })

  it("keeps no-show and studio cancellation on the locked appointment row", () => {
    const noShow = sql("20261111135940_shared_booking_foundation.sql")
    assert.match(noShow, /function public\.mark_walk_in_no_show/)
    assert.match(noShow, /visit_type is distinct from 'walk-in'/)
    assert.match(noShow, /private\.require_studio_staff\(current_row\.branch_id\)/)
    assert.match(noShow, /'walk_in_no_show'/)
    const cancel = sql("20261116110000_walk_in_desk_operations.sql")
    assert.match(cancel, /private\.require_studio_staff\(current_row\.branch_id\)/)
    assert.match(cancel, /for update/)
    assert.match(cancel, /status is distinct from 'confirmed'/)
  })

  it("limits the studio list to the caller's studio and omits email", () => {
    const body = sql("20261112081500_customer_profiles.sql")
    const list = body.slice(body.indexOf("function public.list_studio_appointments"))
    assert.match(list, /private\.require_studio_staff\(target_branch\)/)
    assert.match(list, /where appointment\.branch_id = target_branch/)
    assert.match(list, /customer_name text/)
    assert.doesNotMatch(list.slice(0, list.indexOf("comment on function public.list_studio_appointments")), /email/)
  })

  it("does not let customer cancellation act for a studio", () => {
    const body = sql("20261111135940_shared_booking_foundation.sql")
    const start = body.indexOf("function public.cancel_my_appointment")
    const end = body.indexOf("function public.approve_home_appointment")
    const cancel = body.slice(start, end)
    assert.match(cancel, /private\.require_booking_customer\(\)/)
    assert.match(cancel, /current_row\.customer_id is distinct from actor/)
    assert.match(cancel, /for update/)
    assert.match(cancel, /cancellation_cutoff_hours/)
    assert.doesNotMatch(cancel, /require_studio_staff/)
    assert.doesNotMatch(cancel, /target_branch/)
  })
})
