import assert from "node:assert/strict"
import { describe, it } from "node:test"

import {
  availabilityMessage,
  formatHoursLabel,
  parseAvailabilityRows,
} from "@/lib/booking/availability"

describe("booking availability presentation", () => {
  it("keeps stable database contracts separate from personalized copy", () => {
    const occupied = availabilityMessage({
      reason: "occupied",
      displayName: "Ama",
      requestedStartIso: "2026-12-02T10:00:00.000Z",
      workingDays: [],
      hoursLabel: null,
    })
    assert.match(occupied, /Ama is already booked/)
    assert.match(occupied, /another available professional/)

    const offDay = availabilityMessage({
      reason: "off_day",
      displayName: "Ama",
      requestedStartIso: "2026-12-02T10:00:00.000Z",
      workingDays: ["Monday", "Tuesday", "Thursday", "Saturday"],
      hoursLabel: null,
    })
    assert.match(offDay, /working days are Monday, Tuesday, Thursday and Saturday/)

    const outside = availabilityMessage({
      reason: "outside_hours",
      displayName: "Ama",
      requestedStartIso: "2026-12-01T18:00:00.000Z",
      workingDays: [],
      hoursLabel: "09:00–17:00",
    })
    assert.match(outside, /working hours on this day are 9:00 AM–5:00 PM/)
    assert.equal(formatHoursLabel("09:00–17:00"), "9:00 AM–5:00 PM")

    const inactive = availabilityMessage({
      reason: "unavailable",
      displayName: "Ama",
      requestedStartIso: "2026-12-01T10:00:00.000Z",
      workingDays: [],
      hoursLabel: null,
    })
    assert.match(inactive, /currently unavailable for bookings/)

    const anyone = availabilityMessage({
      reason: "no_one",
      displayName: null,
      requestedStartIso: "2026-12-01T10:00:00.000Z",
      workingDays: [],
      hoursLabel: null,
    })
    assert.match(anyone, /No professionals are available for this treatment/)
  })

  it("ranks suggestions by priority then start time and ignores empty names", () => {
    const parsed = parseAvailabilityRows(
      [
        {
          priority: 0,
          professional_id: "11111111-1111-4111-8111-111111111111",
          display_name: "Ama",
          reason: "occupied",
          working_days: [],
          hours_label: null,
          suggestion_at: null,
        },
        {
          priority: 2,
          professional_id: "22222222-2222-4222-8222-222222222222",
          display_name: "Kofi",
          reason: "available",
          working_days: [],
          hours_label: null,
          suggestion_at: "2026-12-01T12:00:00.000Z",
        },
        {
          priority: 1,
          professional_id: "33333333-3333-4333-8333-333333333333",
          display_name: "Nia",
          reason: "available",
          working_days: [],
          hours_label: null,
          suggestion_at: "2026-12-01T10:00:00.000Z",
        },
        {
          priority: 1,
          professional_id: "44444444-4444-4444-8444-444444444444",
          display_name: "",
          reason: "available",
          working_days: [],
          hours_label: null,
          suggestion_at: "2026-12-01T10:00:00.000Z",
        },
      ],
      "2026-12-01T10:00:00.000Z",
    )
    assert.equal(parsed?.reason, "occupied")
    assert.equal(parsed?.suggestions.length, 2)
    assert.equal(parsed?.suggestions[0]?.displayName, "Nia")
    assert.equal(parsed?.suggestions[0]?.priority, 1)
    assert.equal(parsed?.suggestions[1]?.displayName, "Kofi")
    assert.equal(parsed?.suggestions[1]?.priority, 2)
  })
})
