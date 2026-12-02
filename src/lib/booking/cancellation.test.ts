import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { describe, it } from "node:test"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"

import {
  customerCancelCutoffCopy,
  customerWalkInCancellationOpen,
  estimateCustomerWalkInCancel,
  mapCustomerCancelFailure,
} from "./cancellation.ts"
import { bookingPolicy } from "./flow.ts"

const root = join(dirname(fileURLToPath(import.meta.url)), "../../..")

describe("customer walk-in cancellation helpers", () => {
  const now = new Date("2026-11-24T12:00:00.000Z")
  const eligibleStart = "2026-11-26T10:00:00.000Z"
  const withinCutoff = "2026-11-24T20:00:00.000Z"

  it("offers cancel only for confirmed walk-ins outside the 12-hour window", () => {
    assert.equal(bookingPolicy.walkIn.cancellationHours, 12)
    assert.equal(customerWalkInCancellationOpen(eligibleStart, now), true)
    assert.equal(customerWalkInCancellationOpen(withinCutoff, now), false)

    assert.deepEqual(
      estimateCustomerWalkInCancel({
        visitType: "walk-in",
        status: "confirmed",
        startsAt: eligibleStart,
        now,
      }),
      { offerCancel: true, reason: "eligible" },
    )
    assert.deepEqual(
      estimateCustomerWalkInCancel({
        visitType: "walk-in",
        status: "confirmed",
        startsAt: withinCutoff,
        now,
      }),
      { offerCancel: false, reason: "cutoff" },
    )
    assert.deepEqual(
      estimateCustomerWalkInCancel({
        visitType: "home",
        status: "confirmed",
        startsAt: eligibleStart,
        now,
      }),
      { offerCancel: false, reason: "not_walk_in" },
    )
    assert.deepEqual(
      estimateCustomerWalkInCancel({
        visitType: "walk-in",
        status: "cancelled",
        startsAt: eligibleStart,
        now,
      }),
      { offerCancel: false, reason: "closed" },
    )
    assert.deepEqual(
      estimateCustomerWalkInCancel({
        visitType: "walk-in",
        status: "pending_approval",
        startsAt: eligibleStart,
        now,
      }),
      { offerCancel: false, reason: "not_confirmed" },
    )
  })

  it("maps database refusal messages without inventing refunds", () => {
    assert.match(customerCancelCutoffCopy(), /12 hours/)
    assert.equal(mapCustomerCancelFailure("cancellation is no longer available").code, "cutoff")
    assert.match(mapCustomerCancelFailure("cancellation is no longer available").message, /Contact the studio/)
    assert.equal(mapCustomerCancelFailure("not authorized").code, "unauthorized")
    assert.equal(
      mapCustomerCancelFailure("that appointment cannot move to the requested status").code,
      "closed",
    )
    assert.equal(mapCustomerCancelFailure("home service cancellation is not available").code, "closed")
    assert.match(
      mapCustomerCancelFailure("home service cancellation is not available").message,
      /Home-service appointments cannot be cancelled here yet/,
    )
    assert.equal(mapCustomerCancelFailure("connection reset").code, "failed")
    assert.doesNotMatch(mapCustomerCancelFailure("connection reset").message, /refund/i)
  })

  it("wires the authenticated cancel RPC through the customer action and UI", () => {
    const server = readFileSync(join(root, "src/lib/booking/server.ts"), "utf8")
    const actions = readFileSync(join(root, "src/app/(public)/booking/actions.ts"), "utf8")
    const ui = readFileSync(
      join(root, "src/components/booking/customer-appointment-cancel.tsx"),
      "utf8",
    )
    const appointments = readFileSync(
      join(root, "src/app/(public)/booking/appointments/page.tsx"),
      "utf8",
    )
    const guards = readFileSync(
      join(root, "supabase/migrations/20261130123600_home_service_security_guards.sql"),
      "utf8",
    )

    assert.match(server, /cancel_my_appointment/)
    assert.match(server, /target_appointment: appointmentId/)
    assert.match(server, /customerAppointment\(appointmentId\)/)
    assert.match(server, /visitType !== "walk-in"/)
    assert.match(server, /home service cancellation is not available/)
    assert.doesNotMatch(server, /service_role|sb_secret_|createService/)
    assert.match(actions, /cancelCustomerWalkIn/)
    assert.match(actions, /cancelMyWalkInAppointment/)
    assert.match(actions, /revalidatePath\("\/booking\/appointments"\)/)
    assert.doesNotMatch(actions, /service_role|sb_secret_/)
    assert.match(ui, /Cancel appointment/)
    assert.match(ui, /Yes, cancel appointment/)
    assert.match(ui, /cancelCustomerWalkIn/)
    assert.match(ui, /pending/)
    assert.match(ui, /Contact the studio/)
    assert.match(ui, /no longer reserved/)
    assert.match(ui, /does not promise a refund[\s\S]*notification/i)
    assert.doesNotMatch(ui, /you will (be )?refunded|notification will/i)
    assert.match(appointments, /CustomerAppointmentCancel/)
    assert.match(appointments, /History/)
    assert.match(guards, /home service cancellation is not available/)
    assert.match(guards, /visit_type is distinct from 'walk-in'/)
    assert.match(guards, /grant execute on function public\.cancel_my_appointment\(uuid\) to authenticated/)
  })
})
