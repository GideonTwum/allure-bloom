import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { describe, it } from "node:test"
import { fileURLToPath } from "node:url"

import { bookingPolicy } from "@/lib/booking/flow"
import {
  customerCancellationStillOpen,
  nextWalkInStatus,
  statusAllowsAnotherConfirmation,
  visibleAppointments,
  walkInDeskActions,
  walkInDeskDecision,
  type WalkInSubject,
} from "./booking-operations.ts"

const now = new Date("2026-11-16T12:00:00.000Z")
const future = "2026-11-16T18:00:00.000Z"
const soon = "2026-11-16T13:00:00.000Z"
const started = "2026-11-16T11:00:00.000Z"

function visit(overrides: Partial<WalkInSubject> = {}): WalkInSubject {
  return {
    branchId: "accra",
    visitType: "walk-in",
    status: "confirmed",
    startsAt: started,
    ...overrides,
  }
}

describe("walk-in desk operations", () => {
  it("lets an owner operate a confirmed walk-in at either studio", () => {
    for (const branchId of ["accra", "kumasi"]) {
      const decision = walkInDeskDecision({
        role: "owner",
        assignedBranchIds: ["accra", "kumasi"],
        appointment: visit({ branchId, startsAt: future }),
        action: "cancel",
        now,
      })
      assert.equal(decision.ok, true)
    }
    assert.equal(bookingPolicy.leadTimeHours, 24)
  })

  it("lets an assigned manager operate that studio only", () => {
    const allowed = walkInDeskDecision({
      role: "manager",
      assignedBranchIds: ["accra"],
      appointment: visit(),
      action: "complete",
      now,
    })
    assert.equal(allowed.ok, true)
    const denied = walkInDeskDecision({
      role: "manager",
      assignedBranchIds: ["accra"],
      appointment: visit({ branchId: "kumasi" }),
      action: "complete",
      now,
    })
    assert.equal(denied.ok, false)
    if (denied.ok) return
    assert.match(denied.error, /another studio/)
  })

  it("hides the other studio's customer details from a manager", () => {
    const rows = [
      { id: "accra-visit", branchId: "accra", customerName: "Ama Mensah", customerPhone: "+233200000001" },
      { id: "kumasi-visit", branchId: "kumasi", customerName: "Esi Boateng", customerPhone: "+233200000002" },
    ]
    const visible = visibleAppointments(rows, ["accra"])
    assert.deepEqual(visible.map((row) => row.id), ["accra-visit"])
    assert.equal(JSON.stringify(visible).includes("Esi"), false)
    assert.equal(JSON.stringify(visible).includes("+233200000002"), false)
  })

  it("refuses a cancelled, completed, or no-show transition and a second request", () => {
    for (const status of ["cancelled", "completed", "no_show"]) {
      const decision = walkInDeskDecision({
        role: "owner",
        assignedBranchIds: ["accra"],
        appointment: visit({ status }),
        action: "complete",
        now,
      })
      assert.equal(decision.ok, false)
    }
    const first = walkInDeskDecision({
      role: "owner",
      assignedBranchIds: ["accra"],
      appointment: visit(),
      action: "no_show",
      now,
    })
    assert.equal(first.ok, true)
    const second = walkInDeskDecision({
      role: "owner",
      assignedBranchIds: ["accra"],
      appointment: visit({ status: nextWalkInStatus("no_show") }),
      action: "no_show",
      now,
    })
    assert.equal(second.ok, false)
    assert.equal(statusAllowsAnotherConfirmation("completed"), false)
    assert.equal(statusAllowsAnotherConfirmation("no_show"), false)
    assert.equal(walkInDeskActions.includes("cancel"), true)
  })

  it("cancels inside the customer cutoff without treating that cutoff as a staff rule", () => {
    assert.equal(customerCancellationStillOpen(soon, now), false)
    assert.equal(bookingPolicy.walkIn.cancellationHours, 12)
    const decision = walkInDeskDecision({
      role: "manager",
      assignedBranchIds: ["accra"],
      appointment: visit({ startsAt: soon }),
      action: "cancel",
      now,
    })
    assert.equal(decision.ok, true)
    assert.equal(nextWalkInStatus("cancel"), "cancelled")
  })

  it("waits until the scheduled time for completion and no-show", () => {
    const early = walkInDeskDecision({
      role: "owner",
      assignedBranchIds: ["accra"],
      appointment: visit({ startsAt: future }),
      action: "complete",
      now,
    })
    assert.equal(early.ok, false)
    if (early.ok) return
    assert.match(early.error, /scheduled time/)
    const ready = walkInDeskDecision({
      role: "owner",
      assignedBranchIds: ["accra"],
      appointment: visit({ startsAt: started }),
      action: "no_show",
      now,
    })
    assert.equal(ready.ok, true)
  })

  it("leaves a home visit unchanged and refuses a stale status", () => {
    const home = walkInDeskDecision({
      role: "owner",
      assignedBranchIds: ["accra"],
      appointment: visit({ visitType: "home" }),
      action: "cancel",
      now,
    })
    assert.equal(home.ok, false)
    const stale = walkInDeskDecision({
      role: "owner",
      assignedBranchIds: ["accra"],
      appointment: visit({ status: "cancelled" }),
      action: "no_show",
      now,
    })
    assert.equal(stale.ok, false)
  })

  it("locks the studio cancellation and does not read the customer cutoff", () => {
    const sql = readFileSync(
      fileURLToPath(new URL("../../../supabase/migrations/20261116110000_walk_in_desk_operations.sql", import.meta.url)),
      "utf8",
    )
    const body = sql.replace(/--.*$/gm, "")
    assert.match(body, /admin_cancel_walk_in\(target_appointment uuid\)/)
    assert.match(body, /private\.lock_professional_writes\(\)/)
    assert.match(body, /for update/)
    assert.match(body, /private\.require_studio_staff\(current_row\.branch_id\)/)
    assert.match(body, /visit_type is distinct from 'walk-in'/)
    assert.match(body, /status is distinct from 'confirmed'/)
    assert.match(body, /walk_in_cancelled_by_studio/)
    assert.doesNotMatch(body, /cancellation_cutoff_hours|lead_time_hours/)
    assert.match(body, /grant execute on function public\.admin_cancel_walk_in\(uuid\) to authenticated/)
  })
})
