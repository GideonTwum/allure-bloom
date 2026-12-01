import { bookingPolicy } from "@/lib/booking/flow"

export const walkInDeskActions = ["cancel", "complete", "no_show"] as const

export type WalkInDeskAction = (typeof walkInDeskActions)[number]

export type WalkInSubject = {
  branchId: string
  visitType: string
  status: string
  startsAt: string
}

/**
 * Staff operations on a confirmed walk-in.
 * The customer 12-hour cutoff is not applied: no staff cutoff is stored.
 * Completion and no-show wait until the scheduled instant. Lead time stays
 * a booking rule and is not consulted here.
 */
export function walkInDeskDecision(input: {
  role: string
  assignedBranchIds: readonly string[]
  appointment: WalkInSubject | null
  action: WalkInDeskAction
  now: Date
}): { ok: true } | { ok: false; error: string } {
  if (input.role !== "owner" && input.role !== "manager") {
    return { ok: false, error: "You cannot change that appointment." }
  }
  if (!input.appointment || !input.assignedBranchIds.includes(input.appointment.branchId)) {
    return { ok: false, error: "You cannot change an appointment at another studio." }
  }
  if (input.appointment.visitType !== "walk-in") {
    return { ok: false, error: "Home-service appointments are not changed from this desk." }
  }
  if (input.appointment.status !== "confirmed") {
    return { ok: false, error: "That appointment cannot move to the requested status." }
  }
  if (
    (input.action === "complete" || input.action === "no_show") &&
    !visitHasStarted(input.appointment.startsAt, input.now)
  ) {
    return { ok: false, error: "Completion and no-show are available after the scheduled time." }
  }
  return { ok: true }
}

export function visitHasStarted(startsAt: string, now: Date) {
  const start = Date.parse(startsAt)
  return Number.isFinite(start) && start <= now.getTime()
}

/** Customer rule from booking_policies. Staff cancellation does not call this. */
export function customerCancellationStillOpen(startsAt: string, now: Date) {
  const start = Date.parse(startsAt)
  if (!Number.isFinite(start)) return false
  const cutoff = bookingPolicy.walkIn.cancellationHours * 60 * 60 * 1000
  return now.getTime() <= start - cutoff
}

export function nextWalkInStatus(action: WalkInDeskAction) {
  if (action === "cancel") return "cancelled" as const
  if (action === "complete") return "completed" as const
  return "no_show" as const
}

export function statusAllowsAnotherConfirmation(status: string) {
  return status !== "completed" && status !== "no_show" && status !== "cancelled" && status !== "confirmed"
}

export function visibleAppointments<T extends { branchId: string }>(
  rows: readonly T[],
  branchIds: readonly string[],
) {
  const allowed = new Set(branchIds)
  return rows.filter((row) => allowed.has(row.branchId))
}
