import { visitMoment } from "@/lib/booking/dependencies"
import type { ProfessionalChoice, TimeSlot } from "@/lib/booking/types"

export type AvailabilityReason =
  | "available"
  | "occupied"
  | "off_day"
  | "outside_hours"
  | "unavailable"
  | "unqualified"
  | "no_one"
  | "not_bookable"
  | "lead_time"
  | "span"

export type AvailabilitySuggestion = {
  priority: number
  professionalId: string
  displayName: string
  startIso: string
  label: string
}

export type BookingAvailability = {
  reason: AvailabilityReason
  professionalId: string | null
  displayName: string | null
  workingDays: string[]
  hoursLabel: string | null
  message: string
  suggestions: AvailabilitySuggestion[]
}

export type AvailabilityRow = {
  priority?: unknown
  professional_id?: unknown
  display_name?: unknown
  reason?: unknown
  working_days?: unknown
  hours_label?: unknown
  suggestion_at?: unknown
}

const weekdayNames = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const

export function accraClockLabel(iso: string) {
  const parsed = new Date(iso)
  if (Number.isNaN(parsed.getTime())) return null
  return new Intl.DateTimeFormat("en-GH", {
    timeZone: "Africa/Accra",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).format(parsed)
}

export function accraWeekdayLabel(iso: string) {
  const parsed = new Date(iso)
  if (Number.isNaN(parsed.getTime())) return null
  const weekday = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Africa/Accra",
    weekday: "long",
  }).format(parsed)
  return weekdayNames.includes(weekday as (typeof weekdayNames)[number]) ? weekday : null
}

export function formatHoursLabel(raw: string | null) {
  if (!raw) return null
  return raw
    .split(", ")
    .map((window) =>
      window
        .split("–")
        .map((part) => {
          const match = /^(\d{2}):(\d{2})$/.exec(part.trim())
          if (!match) return part.trim()
          const hour = Number(match[1])
          const minute = match[2]
          const period = hour >= 12 ? "PM" : "AM"
          const twelve = hour % 12 === 0 ? 12 : hour % 12
          return `${twelve}:${minute} ${period}`
        })
        .join("–"),
    )
    .join(", ")
}

export function availabilityMessage(input: {
  reason: AvailabilityReason
  displayName: string | null
  requestedStartIso: string
  workingDays: string[]
  hoursLabel: string | null
}) {
  const name = input.displayName?.trim() || null
  const time = accraClockLabel(input.requestedStartIso)
  const weekday = accraWeekdayLabel(input.requestedStartIso)
  const hours = formatHoursLabel(input.hoursLabel)

  if (input.reason === "occupied") {
    if (name && time) {
      return `${name} is already booked at ${time}. Choose another time with ${name} or book with another available professional.`
    }
    if (time) {
      return `No professionals are available for this treatment at ${time}. Here are the next available appointments.`
    }
    return "That time is no longer available. Choose another time."
  }

  if (input.reason === "off_day") {
    if (name && weekday && input.workingDays.length > 0) {
      return `${name} is not available on ${weekday}. ${name}'s working days are ${joinDays(input.workingDays)}.`
    }
    if (name && weekday) {
      return `${name} is not available on ${weekday}. Please select another professional or another date.`
    }
    return "That professional is not available on this day. Please select another professional or another date."
  }

  if (input.reason === "outside_hours") {
    if (name && time && hours) {
      return `${name} is not available at ${time}. ${name}'s working hours on this day are ${hours}.`
    }
    if (name && time) {
      return `${name} is not available at ${time}. Please choose another time.`
    }
    return "That professional is not available at this time. Please choose another time."
  }

  if (input.reason === "unavailable" || input.reason === "unqualified") {
    if (name) return `${name} is currently unavailable for bookings. Please select another professional.`
    return "That professional is currently unavailable for bookings. Please select another professional."
  }

  if (input.reason === "no_one") {
    if (time) {
      return `No professionals are available for this treatment at ${time}. Here are the next available appointments.`
    }
    return "No professionals are available for this treatment. Choose another date or another studio."
  }

  if (input.reason === "lead_time") {
    return "Choose a time at least 24 hours ahead."
  }

  if (input.reason === "not_bookable") {
    return "That treatment is not bookable at this studio."
  }

  if (input.reason === "span") {
    return "Choose a time that finishes on the same Accra day."
  }

  return "That appointment could not be confirmed. Choose another time."
}

export function parseAvailabilityRows(
  rows: unknown,
  requestedStartIso: string,
): BookingAvailability | null {
  if (!Array.isArray(rows) || rows.length === 0) return null
  const explanation = rows.find((row) => Number((row as AvailabilityRow).priority) === 0) as
    | AvailabilityRow
    | undefined
  if (!explanation || typeof explanation.reason !== "string") return null
  const reason = asReason(explanation.reason)
  if (!reason) return null
  const displayName =
    typeof explanation.display_name === "string" && explanation.display_name.trim()
      ? explanation.display_name.trim()
      : null
  const workingDays = Array.isArray(explanation.working_days)
    ? explanation.working_days.filter((day): day is string => typeof day === "string" && day.length > 0)
    : []
  const hoursLabel =
    typeof explanation.hours_label === "string" && explanation.hours_label.trim()
      ? explanation.hours_label.trim()
      : null
  const professionalId =
    typeof explanation.professional_id === "string" && explanation.professional_id.length > 0
      ? explanation.professional_id
      : null

  const suggestions = rows
    .filter((row) => Number((row as AvailabilityRow).priority) > 0)
    .map((row) => suggestionFromRow(row as AvailabilityRow))
    .filter((row): row is AvailabilitySuggestion => row !== null)
    .sort((left, right) => {
      if (left.priority !== right.priority) return left.priority - right.priority
      return left.startIso.localeCompare(right.startIso)
    })

  return {
    reason,
    professionalId,
    displayName,
    workingDays,
    hoursLabel,
    message: availabilityMessage({
      reason,
      displayName,
      requestedStartIso,
      workingDays,
      hoursLabel,
    }),
    suggestions,
  }
}

export function suggestionToSlot(suggestion: AvailabilitySuggestion): TimeSlot | null {
  const moment = visitMoment(suggestion.startIso)
  if (!moment) return null
  return {
    id: suggestion.startIso,
    startIso: suggestion.startIso,
    label: suggestion.label,
    professionalId: suggestion.professionalId as ProfessionalChoice,
  }
}

function suggestionFromRow(row: AvailabilityRow): AvailabilitySuggestion | null {
  const priority = Number(row.priority)
  if (!Number.isInteger(priority) || priority < 1) return null
  if (typeof row.professional_id !== "string" || !row.professional_id) return null
  if (typeof row.display_name !== "string" || !row.display_name.trim()) return null
  if (typeof row.suggestion_at !== "string" || !Number.isFinite(Date.parse(row.suggestion_at))) {
    return null
  }
  const label = accraClockLabel(row.suggestion_at)
  if (!label) return null
  return {
    priority,
    professionalId: row.professional_id,
    displayName: row.display_name.trim(),
    startIso: new Date(row.suggestion_at).toISOString(),
    label,
  }
}

function asReason(value: string): AvailabilityReason | null {
  switch (value) {
    case "available":
    case "occupied":
    case "off_day":
    case "outside_hours":
    case "unavailable":
    case "unqualified":
    case "no_one":
    case "not_bookable":
    case "lead_time":
    case "span":
      return value
    default:
      return null
  }
}

function joinDays(days: string[]) {
  if (days.length === 1) return days[0]
  if (days.length === 2) return `${days[0]} and ${days[1]}`
  return `${days.slice(0, -1).join(", ")} and ${days.at(-1)}`
}
