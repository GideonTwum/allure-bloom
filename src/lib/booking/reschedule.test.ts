import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { describe, it } from "node:test"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"

import { bookingPolicy } from "./flow.ts"
import { repeatedSubmissionKey } from "./customer.ts"
import {
  customerRescheduleCutoffCopy,
  customerRescheduleLeadCopy,
  customerRescheduleReviewBinding,
  customerWalkInRescheduleOpen,
  estimateCustomerWalkInReschedule,
  mapCustomerRescheduleFailure,
  rescheduleFingerprint,
  rescheduleIneligibilityCopy,
  shouldFetchRescheduleSlots,
  validateRescheduleSubmission,
  withCurrentOccupancySlot,
} from "./reschedule.ts"

const root = join(dirname(fileURLToPath(import.meta.url)), "../../..")

describe("customer walk-in reschedule helpers", () => {
  const now = new Date("2026-11-26T12:00:00.000Z")
  const eligibleStart = "2026-11-28T10:00:00.000Z"
  const withinCutoff = "2026-11-26T20:00:00.000Z"
  const professionalId = "5d7a1e76-779f-4f24-9019-04fbaa100c44"
  const appointmentId = "cb750b0d-7039-4479-8784-4d167f4414d1"

  it("offers reschedule only for confirmed walk-ins outside the 12-hour window", () => {
    assert.equal(bookingPolicy.walkIn.cancellationHours, 12)
    assert.equal(customerWalkInRescheduleOpen(eligibleStart, now), true)
    assert.equal(customerWalkInRescheduleOpen(withinCutoff, now), false)

    assert.deepEqual(
      estimateCustomerWalkInReschedule({
        visitType: "walk-in",
        status: "confirmed",
        startsAt: eligibleStart,
        professionalId,
        branchId: "accra",
        now,
      }),
      { offerReschedule: true, reason: "eligible" },
    )
    assert.deepEqual(
      estimateCustomerWalkInReschedule({
        visitType: "walk-in",
        status: "confirmed",
        startsAt: withinCutoff,
        professionalId,
        branchId: "accra",
        now,
      }),
      { offerReschedule: false, reason: "cutoff" },
    )
  })

  it("hides reschedule for cancelled, completed, no-show, and non-walk-in visits", () => {
    for (const status of ["cancelled", "completed", "no_show"] as const) {
      assert.deepEqual(
        estimateCustomerWalkInReschedule({
          visitType: "walk-in",
          status,
          startsAt: eligibleStart,
          professionalId,
          branchId: "accra",
          now,
        }),
        { offerReschedule: false, reason: "closed" },
      )
    }
    assert.deepEqual(
      estimateCustomerWalkInReschedule({
        visitType: "home",
        status: "confirmed",
        startsAt: eligibleStart,
        professionalId,
        branchId: "accra",
        now,
      }),
      { offerReschedule: false, reason: "not_walk_in" },
    )
    assert.match(rescheduleIneligibilityCopy("closed"), /no longer be rescheduled/)
  })

  it("maps database refusals without leaking SQL details", () => {
    assert.match(customerRescheduleCutoffCopy(), /12 hours/)
    assert.match(customerRescheduleLeadCopy(), /24 hours/)
    assert.equal(mapCustomerRescheduleFailure("rescheduling is no longer available").code, "cutoff")
    assert.equal(mapCustomerRescheduleFailure("choose a time at least 24 hours ahead").code, "lead_time")
    assert.equal(mapCustomerRescheduleFailure("that time is no longer available").code, "unavailable")
    assert.equal(
      mapCustomerRescheduleFailure("that professional cannot take this appointment").code,
      "professional",
    )
    assert.equal(mapCustomerRescheduleFailure("not authorized").code, "unauthorized")
    assert.equal(
      mapCustomerRescheduleFailure("that appointment cannot move to the requested status").code,
      "closed",
    )
    assert.equal(
      mapCustomerRescheduleFailure("that submission does not match the original request").code,
      "idempotency",
    )
    assert.doesNotMatch(mapCustomerRescheduleFailure("relation does not exist").message, /relation|sql/i)
  })

  it("validates submission ids and retains the same idempotency key for an identical payload", () => {
    const startsAt = "2026-11-29T11:00:00.000Z"
    const key = "aaaaaaaa-1111-4111-8111-111111111101"
    assert.equal(
      validateRescheduleSubmission({
        appointmentId,
        professionalId,
        startsAt,
        idempotencyKey: key,
      }).ok,
      true,
    )
    assert.equal(
      validateRescheduleSubmission({
        appointmentId: "not-a-uuid",
        professionalId,
        startsAt,
        idempotencyKey: key,
      }).ok,
      false,
    )

    const fingerprint = rescheduleFingerprint({ appointmentId, professionalId, startsAt })
    const first = { fingerprint, key }
    assert.equal(repeatedSubmissionKey(first, fingerprint, "bbbbbbbb-2222-4222-8222-222222222201"), key)
    assert.notEqual(
      repeatedSubmissionKey(first, `${fingerprint}|changed`, "bbbbbbbb-2222-4222-8222-222222222201"),
      key,
    )
  })

  it("injects the current occupancy slot only for the same professional when lead time allows", () => {
    const current = "2026-11-29T10:00:00.000Z"
    const slots = [
      {
        id: "2026-11-29T14:00:00.000Z",
        startIso: "2026-11-29T14:00:00.000Z",
        label: "14:00",
        professionalId,
      },
    ]
    const merged = withCurrentOccupancySlot(slots, {
      professionalId,
      currentProfessionalId: professionalId,
      currentStartsAt: current,
      currentLabel: "10:00",
      now,
    })
    assert.equal(merged[0]?.startIso, current)
    assert.equal(
      withCurrentOccupancySlot(slots, {
        professionalId: "0119d1ee-6b8e-4593-ab5e-3a51e28e9cf5",
        currentProfessionalId: professionalId,
        currentStartsAt: current,
        currentLabel: "10:00",
        now,
      }).length,
      1,
    )
  })

  it("keeps the chosen start when moving from schedule to review", () => {
    const professionalId = "d6a18bf6-1681-47ce-a9c1-f76cd2cb87b0"
    let selectedStart: string | null = "2026-12-03T13:45:00.000Z"
    const step = "review"
    if (shouldFetchRescheduleSlots(step)) selectedStart = null
    const review = customerRescheduleReviewBinding({
      selectedStart,
      professionalId,
      durationMinutes: 75,
      currentStartsAt: "2026-12-03T12:15:00.000Z",
      currentEndsAt: "2026-12-03T13:45:00.000Z",
    })
    assert.equal(shouldFetchRescheduleSlots("schedule"), true)
    assert.equal(shouldFetchRescheduleSlots("review"), false)
    assert.equal(review.confirmEnabled, true)
    assert.equal(review.newStartsAt, "2026-12-03T13:45:00.000Z")
    assert.equal(review.newEndsAt, "2026-12-03T15:15:00.000Z")
    assert.equal(
      customerRescheduleReviewBinding({
        selectedStart: null,
        professionalId,
        durationMinutes: 75,
      }).confirmEnabled,
      false,
    )
  })

  it("wires the authenticated reschedule RPC through the customer action and UI", () => {
    const server = readFileSync(join(root, "src/lib/booking/server.ts"), "utf8")
    const actions = readFileSync(join(root, "src/app/(public)/booking/actions.ts"), "utf8")
    const entry = readFileSync(
      join(root, "src/components/booking/customer-appointment-reschedule.tsx"),
      "utf8",
    )
    const experience = readFileSync(
      join(root, "src/components/booking/customer-reschedule-experience.tsx"),
      "utf8",
    )
    const appointments = readFileSync(
      join(root, "src/app/(public)/booking/appointments/page.tsx"),
      "utf8",
    )
    const confirmed = readFileSync(
      join(root, "src/app/(public)/booking/confirmed/[id]/page.tsx"),
      "utf8",
    )
    const page = readFileSync(
      join(root, "src/app/(public)/booking/appointments/[id]/reschedule/page.tsx"),
      "utf8",
    )

    assert.match(server, /reschedule_my_walk_in_appointment/)
    assert.match(server, /target_appointment: input\.appointmentId/)
    assert.match(server, /requested_professional: input\.professionalId/)
    assert.match(server, /new_starts_at: input\.startsAt/)
    assert.match(server, /idempotency_key:/)
    assert.doesNotMatch(server, /service_role|sb_secret_|createService/)
    assert.match(actions, /rescheduleCustomerWalkIn/)
    assert.match(actions, /rescheduleMyWalkInAppointment/)
    assert.match(actions, /revalidatePath\("\/booking\/appointments"\)/)
    assert.doesNotMatch(actions, /service_role|sb_secret_/)
    assert.match(entry, /Reschedule/)
    assert.match(entry, /estimateCustomerWalkInReschedule/)
    assert.match(experience, /Confirm reschedule/)
    assert.match(experience, /repeatedSubmissionKey/)
    assert.match(experience, /pending/)
    assert.match(experience, /withCurrentOccupancySlot/)
    assert.match(experience, /shouldFetchRescheduleSlots/)
    assert.match(experience, /customerRescheduleReviewBinding/)
    assert.doesNotMatch(experience, /step === "schedule" \|\| step === "review"/)
    assert.doesNotMatch(experience, /setSelectedStart\(null\)\s*\n\s*const result = await loadBookingSlots/)
    assert.match(experience, /Studio unchanged/)
    assert.match(appointments, /CustomerAppointmentReschedule/)
    assert.match(confirmed, /CustomerAppointmentReschedule/)
    assert.match(page, /CustomerRescheduleExperience/)
    assert.match(page, /CustomerAppointmentCancel|does not|Reschedule/)
  })
})
