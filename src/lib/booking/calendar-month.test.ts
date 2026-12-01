import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { describe, it } from "node:test"
import { fileURLToPath } from "node:url"

import { ghanaMonthKey } from "@/lib/admin/ghana-time"

const experience = readFileSync(
  fileURLToPath(new URL("../../components/booking/booking-experience.tsx", import.meta.url)),
  "utf8",
)

describe("booking calendar month external store", () => {
  it("keeps getSnapshot Object.is-stable within an Accra month", () => {
    const reads = [
      ghanaMonthKey(new Date("2026-11-24T00:00:00.000Z")),
      ghanaMonthKey(new Date("2026-11-24T12:00:00.000Z")),
      ghanaMonthKey(new Date("2026-11-24T23:59:59.999Z")),
    ]
    assert.equal(reads.every((value) => Object.is(value, reads[0])), true)
  })

  it("changes only when the Accra calendar month changes", () => {
    assert.notEqual(
      ghanaMonthKey(new Date("2026-11-30T23:00:00.000Z")),
      ghanaMonthKey(new Date("2026-12-01T00:00:00.000Z")),
    )
  })

  it("does not bake wall-clock ISO instants into the ScheduleStep snapshot", () => {
    assert.match(experience, /useSyncExternalStore\(emptySubscribe, clientCalendarMonth, serverCalendarMonth\)/)
    assert.match(experience, /ghanaMonthKey/)
    assert.doesNotMatch(
      experience,
      /toISOString\(\).*useSyncExternalStore|clientClock|\$\{[^}]*toISOString/,
    )
    assert.doesNotMatch(experience, /function clientClock\b/)
  })
})
