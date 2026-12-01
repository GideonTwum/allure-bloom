import { bookingPolicy } from "@/lib/booking/flow"
import { isIdempotencyKey, isProfessionalId } from "@/lib/booking/customer"

export type CustomerRescheduleEstimate = {
  offerReschedule: boolean
  reason:
    | "eligible"
    | "not_walk_in"
    | "not_confirmed"
    | "cutoff"
    | "closed"
    | "missing_schedule"
}

export type RescheduleFailureCode =
  | "cutoff"
  | "lead_time"
  | "unavailable"
  | "professional"
  | "unauthorized"
  | "closed"
  | "idempotency"
  | "session"
  | "failed"

/** UI estimate only. The database enforces the real 12-hour cutoff. */
export function estimateCustomerWalkInReschedule(input: {
  visitType: string
  status: string
  startsAt: string
  professionalId?: string | null
  branchId?: string | null
  now?: Date
}): CustomerRescheduleEstimate {
  if (input.visitType !== "walk-in") return { offerReschedule: false, reason: "not_walk_in" }
  if (input.status === "cancelled" || input.status === "completed" || input.status === "no_show") {
    return { offerReschedule: false, reason: "closed" }
  }
  if (input.status !== "confirmed") return { offerReschedule: false, reason: "not_confirmed" }
  if (!input.professionalId || !isProfessionalId(input.professionalId) || !input.branchId) {
    return { offerReschedule: false, reason: "missing_schedule" }
  }
  if (!customerWalkInRescheduleOpen(input.startsAt, input.now ?? new Date())) {
    return { offerReschedule: false, reason: "cutoff" }
  }
  return { offerReschedule: true, reason: "eligible" }
}

export function customerWalkInRescheduleOpen(startsAt: string, now = new Date()) {
  const start = Date.parse(startsAt)
  if (!Number.isFinite(start)) return false
  const cutoffMs = bookingPolicy.walkIn.cancellationHours * 60 * 60 * 1000
  return now.getTime() <= start - cutoffMs
}

export function customerRescheduleCutoffCopy() {
  return `Walk-in rescheduling closes ${bookingPolicy.walkIn.cancellationHours} hours before the visit.`
}

export function customerRescheduleLeadCopy() {
  return `Choose a replacement time at least ${bookingPolicy.leadTimeHours} hours ahead.`
}

export function rescheduleFingerprint(input: {
  appointmentId: string
  professionalId: string
  startsAt: string
}) {
  return [input.appointmentId, input.professionalId, input.startsAt].join("|")
}

/** Slot lists load on the schedule step only. Reloading on review would drop the chosen start. */
export function shouldFetchRescheduleSlots(step: string) {
  return step === "schedule"
}

export function customerRescheduleReviewBinding(input: {
  selectedStart: string | null
  professionalId: string | null
  durationMinutes: number
  currentStartsAt?: string | null
  currentEndsAt?: string | null
}) {
  const confirmEnabled = Boolean(input.selectedStart && input.professionalId)
  const parsed = input.selectedStart ? Date.parse(input.selectedStart) : Number.NaN
  const currentStart = input.currentStartsAt ? Date.parse(input.currentStartsAt) : Number.NaN
  const currentEnd = input.currentEndsAt ? Date.parse(input.currentEndsAt) : Number.NaN
  const spanMs =
    Number.isFinite(currentStart) && Number.isFinite(currentEnd) && currentEnd > currentStart
      ? currentEnd - currentStart
      : input.durationMinutes > 0
        ? input.durationMinutes * 60_000
        : Number.NaN
  const newEndsAt =
    confirmEnabled && Number.isFinite(parsed) && Number.isFinite(spanMs)
      ? new Date(parsed + spanMs).toISOString()
      : null
  return {
    confirmEnabled,
    newStartsAt: input.selectedStart,
    newEndsAt,
  }
}

export function validateRescheduleSubmission(input: {
  appointmentId: string
  professionalId: string
  startsAt: string
  idempotencyKey: string
}) {
  if (!isProfessionalId(input.appointmentId)) {
    return { ok: false as const, code: "unauthorized" as const, message: "That appointment is not available on this account." }
  }
  if (!isProfessionalId(input.professionalId)) {
    return {
      ok: false as const,
      code: "professional" as const,
      message: "Choose a listed professional at this studio.",
    }
  }
  if (!Number.isFinite(Date.parse(input.startsAt))) {
    return {
      ok: false as const,
      code: "failed" as const,
      message: "Choose a valid replacement time.",
    }
  }
  if (!isIdempotencyKey(input.idempotencyKey)) {
    return {
      ok: false as const,
      code: "failed" as const,
      message: "That booking submission is not valid. Refresh and try again.",
    }
  }
  return { ok: true as const }
}

/**
 * Maps a database refusal to a customer-facing message.
 * Unknown failures stay generic so SQL details are not shown.
 */
export function mapCustomerRescheduleFailure(databaseMessage: string): {
  code: RescheduleFailureCode
  message: string
  canRetry: boolean
} {
  const message = databaseMessage.toLowerCase()
  if (message.includes("rescheduling is no longer available")) {
    return {
      code: "cutoff",
      message: `${customerRescheduleCutoffCopy()} This visit can no longer be rescheduled here. Contact the studio if you still need help.`,
      canRetry: false,
    }
  }
  if (message.includes("choose a time at least")) {
    return {
      code: "lead_time",
      message: customerRescheduleLeadCopy(),
      canRetry: true,
    }
  }
  if (message.includes("that time is no longer available")) {
    return {
      code: "unavailable",
      message: "That time is no longer available. Choose another time.",
      canRetry: true,
    }
  }
  if (message.includes("that professional cannot take this appointment")) {
    return {
      code: "professional",
      message: "That professional cannot take this appointment. Choose another professional or time.",
      canRetry: true,
    }
  }
  if (message.includes("not authorized")) {
    return {
      code: "unauthorized",
      message: "That appointment is not available on this account. Sign in again if your session expired.",
      canRetry: false,
    }
  }
  if (
    message.includes("cannot move to the requested status")
    || message.includes("only a confirmed walk-in")
  ) {
    return {
      code: "closed",
      message: "That appointment can no longer be rescheduled.",
      canRetry: false,
    }
  }
  if (message.includes("does not match the original request")) {
    return {
      code: "idempotency",
      message: "This request does not match the original submission. Start a new reschedule instead of changing the previous one.",
      canRetry: false,
    }
  }
  if (message.includes("sign in") || message.includes("session")) {
    return {
      code: "session",
      message: "Sign in again before rescheduling this visit.",
      canRetry: false,
    }
  }
  return {
    code: "failed",
    message: "The reschedule could not be completed. Check the appointment and try again.",
    canRetry: true,
  }
}

/**
 * Public slot lists still include this appointment's occupancy.
 * Safe alternative: when the same professional is selected, treat the current
 * start as available so a same-time keep (or exact current slot) remains choosable.
 * Overlapping nearby windows stay hidden until the database frees occupancy.
 */
export function withCurrentOccupancySlot<T extends { id: string; startIso: string; label: string; professionalId: string }>(
  slots: T[],
  input: {
    professionalId: string
    currentProfessionalId: string
    currentStartsAt: string
    currentLabel: string
    now?: Date
  },
): T[] {
  if (input.professionalId !== input.currentProfessionalId) return slots
  if (!Number.isFinite(Date.parse(input.currentStartsAt))) return slots
  const earliest = (input.now ?? new Date()).getTime() + bookingPolicy.leadTimeHours * 60 * 60 * 1000
  if (Date.parse(input.currentStartsAt) < earliest) return slots
  if (slots.some((slot) => slot.startIso === input.currentStartsAt)) return slots
  return [
    {
      id: input.currentStartsAt,
      startIso: input.currentStartsAt,
      label: input.currentLabel,
      professionalId: input.professionalId,
    } as T,
    ...slots,
  ]
}

export function rescheduleIneligibilityCopy(reason: CustomerRescheduleEstimate["reason"]) {
  switch (reason) {
    case "cutoff":
      return `${customerRescheduleCutoffCopy()} This visit can no longer be rescheduled here.`
    case "closed":
      return "This appointment can no longer be rescheduled."
    case "not_walk_in":
      return "Only confirmed studio walk-ins can be rescheduled here."
    case "not_confirmed":
      return "Only a confirmed walk-in can be rescheduled."
    case "missing_schedule":
      return "This appointment is missing schedule details needed for rescheduling. Contact the studio."
    default:
      return ""
  }
}
