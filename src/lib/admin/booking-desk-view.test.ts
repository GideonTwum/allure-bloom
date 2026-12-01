import assert from "node:assert/strict"
import { describe, it } from "node:test"

import type { StudioAppointment } from "./appointments.ts"
import {
  appointmentAccraDate,
  appointmentStatusLabel,
  emptyBookingDeskFilters,
  filterStudioAppointments,
  filtersAreActive,
  paymentStateLabel,
  priceLabel,
} from "./booking-desk-view.ts"

function row(overrides: Partial<StudioAppointment> = {}): StudioAppointment {
  return {
    id: "53d799d2-6ab1-40e9-9580-17a32bd87379",
    branchId: "accra",
    visitType: "walk-in",
    status: "confirmed",
    startsAt: "2026-11-26T10:00:00.000Z",
    service: "Mink lash extensions",
    professional: "TEST Ava",
    customerName: "TEST Customer One",
    customerPhone: "+233200000001",
    priceGhs: 111,
    currency: "GHS",
    paymentState: "not_required",
    ...overrides,
  }
}

describe("booking desk view helpers", () => {
  it("labels statuses and payments for the desk", () => {
    assert.equal(appointmentStatusLabel("confirmed"), "Confirmed")
    assert.equal(appointmentStatusLabel("cancelled"), "Cancelled")
    assert.equal(appointmentStatusLabel("no_show"), "No-show")
    assert.equal(appointmentStatusLabel("pending_approval"), "Pending approval")
    assert.equal(paymentStateLabel("not_required"), "Not required")
    assert.equal(priceLabel(111, "GHS"), "GHS 111")
    assert.equal(priceLabel(null, "GHS"), null)
  })

  it("filters by studio, status, professional, Accra date, and search", () => {
    const bea = row({
      id: "239a6724-8669-4578-8a47-1a2571b67715",
      status: "cancelled",
      professional: "TEST Bea",
      startsAt: "2026-11-26T09:00:00.000Z",
    })
    const ava = row()
    const rows = [bea, ava]
    assert.equal(appointmentAccraDate(ava.startsAt), "2026-11-26")
    assert.deepEqual(
      filterStudioAppointments(rows, { ...emptyBookingDeskFilters, status: "cancelled" }).map(
        (item) => item.id,
      ),
      [bea.id],
    )
    assert.deepEqual(
      filterStudioAppointments(rows, {
        ...emptyBookingDeskFilters,
        professional: "TEST Ava",
      }).map((item) => item.id),
      [ava.id],
    )
    assert.deepEqual(
      filterStudioAppointments(rows, {
        ...emptyBookingDeskFilters,
        query: "239a6724",
      }).map((item) => item.id),
      [bea.id],
    )
    assert.deepEqual(
      filterStudioAppointments(rows, {
        ...emptyBookingDeskFilters,
        query: "customer one",
      }).map((item) => item.id),
      [bea.id, ava.id],
    )
    assert.equal(filtersAreActive(emptyBookingDeskFilters), false)
    assert.equal(filtersAreActive({ ...emptyBookingDeskFilters, status: "cancelled" }), true)
  })
})
