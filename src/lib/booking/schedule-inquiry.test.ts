import assert from "node:assert/strict"
import { describe, it } from "node:test"

import {
  dayAriaLabel,
  dayKind,
  fallbackInquiryClocks,
  inquiryClocksFromSlots,
  startIsoForAccra,
} from "@/lib/booking/schedule-inquiry"

describe("schedule inquiry helpers", () => {
  it("fills fifteen-minute clocks between the earliest and latest offered slots", () => {
    const clocks = inquiryClocksFromSlots([
      {
        id: "a",
        startIso: "2026-11-26T11:30:00.000Z",
        label: "11:30",
        professionalId: "anyone",
      },
      {
        id: "b",
        startIso: "2026-11-27T09:00:00.000Z",
        label: "09:00",
        professionalId: "anyone",
      },
      {
        id: "c",
        startIso: "2026-11-27T15:30:00.000Z",
        label: "15:30",
        professionalId: "anyone",
      },
    ])
    assert.equal(clocks[0], "09:00")
    assert.equal(clocks.at(-1), "15:30")
    assert.equal(clocks.includes("10:00"), true)
    assert.equal(clocks.includes("11:15"), true)
  })

  it("falls back to the studio inquiry window when no slots exist", () => {
    assert.equal(inquiryClocksFromSlots([])[0], fallbackInquiryClocks[0])
    assert.equal(inquiryClocksFromSlots([]).at(-1), fallbackInquiryClocks.at(-1))
  })

  it("builds Accra wall-clock instants for explain lookups", () => {
    assert.equal(startIsoForAccra("2026-11-26", "10:00"), "2026-11-26T10:00:00.000Z")
  })

  it("classifies open, inspectable, and outside days", () => {
    const openDays = new Set(["2026-11-26"])
    const bookableDays = new Set(["2026-11-26", "2026-11-27"])
    assert.equal(dayKind({ dateKey: "2026-11-26", openDays, bookableDays }), "open")
    assert.equal(dayKind({ dateKey: "2026-11-27", openDays, bookableDays }), "inspectable")
    assert.equal(dayKind({ dateKey: "2026-11-01", openDays, bookableDays }), "outside")
    assert.match(dayAriaLabel("2026-11-27", "inspectable"), /no open times listed/)
    assert.match(dayAriaLabel("2026-11-01", "outside"), /outside booking window/)
  })
})
