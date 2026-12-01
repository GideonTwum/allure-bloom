import { ghanaLocalToUtc } from "@/lib/admin/ghana-time"
import { visitMoment } from "@/lib/booking/dependencies"
import type { TimeSlot } from "@/lib/booking/types"

/** Fallback inquiry clocks when the horizon has not returned any open slots yet. */
export const fallbackInquiryClocks = buildClocks("09:00", "17:00", 15)

export type DayKind = "open" | "inspectable" | "outside"

export function clockFromIso(startIso: string) {
  return visitMoment(startIso)?.time ?? null
}

export function inquiryClocksFromSlots(slots: TimeSlot[]) {
  const clocks = new Set<string>()
  for (const slot of slots) {
    const time = clockFromIso(slot.startIso)
    if (time) clocks.add(time)
  }
  if (clocks.size === 0) return [...fallbackInquiryClocks]
  const ordered = [...clocks].sort()
  return buildClocks(ordered[0], ordered.at(-1)!, 15)
}

export function startIsoForAccra(date: string, time: string) {
  const instant = ghanaLocalToUtc(date, time)
  return instant ? instant.toISOString() : null
}

export function dayKind(input: {
  dateKey: string
  openDays: Set<string>
  bookableDays: Set<string>
}): DayKind {
  if (input.openDays.has(input.dateKey)) return "open"
  if (input.bookableDays.has(input.dateKey)) return "inspectable"
  return "outside"
}

export function dayAriaLabel(dateKey: string, kind: DayKind) {
  if (kind === "open") return `Accra date ${dateKey}`
  if (kind === "inspectable") return `Accra date ${dateKey}, no open times listed`
  return `Accra date ${dateKey}, outside booking window`
}

function buildClocks(start: string, end: string, stepMinutes: number) {
  const startMinutes = toMinutes(start)
  const endMinutes = toMinutes(end)
  if (startMinutes == null || endMinutes == null || endMinutes < startMinutes) return []
  const clocks: string[] = []
  for (let value = startMinutes; value <= endMinutes; value += stepMinutes) {
    clocks.push(fromMinutes(value))
  }
  return clocks
}

function toMinutes(clock: string) {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(clock)
  if (!match) return null
  return Number(match[1]) * 60 + Number(match[2])
}

function fromMinutes(total: number) {
  const hour = Math.floor(total / 60)
  const minute = total % 60
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`
}
