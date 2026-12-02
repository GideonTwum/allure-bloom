import { bookingPolicy } from "@/lib/booking/flow"

export type CustomerCancelEstimate = {
  offerCancel: boolean
  reason: "eligible" | "not_walk_in" | "not_confirmed" | "cutoff" | "closed"
}

export function estimateCustomerWalkInCancel(input: {
  visitType: string
  status: string
  startsAt: string
  now?: Date
}): CustomerCancelEstimate {
  if (input.visitType !== "walk-in") return { offerCancel: false, reason: "not_walk_in" }
  if (input.status === "cancelled" || input.status === "completed" || input.status === "no_show") {
    return { offerCancel: false, reason: "closed" }
  }
  if (input.status !== "confirmed") return { offerCancel: false, reason: "not_confirmed" }
  if (!customerWalkInCancellationOpen(input.startsAt, input.now ?? new Date())) {
    return { offerCancel: false, reason: "cutoff" }
  }
  return { offerCancel: true, reason: "eligible" }
}

/** UI estimate only. The database enforces the real cutoff. */
export function customerWalkInCancellationOpen(startsAt: string, now = new Date()) {
  const start = Date.parse(startsAt)
  if (!Number.isFinite(start)) return false
  const cutoffMs = bookingPolicy.walkIn.cancellationHours * 60 * 60 * 1000
  return now.getTime() <= start - cutoffMs
}

export function customerCancelCutoffCopy() {
  return `Walk-in cancellations close ${bookingPolicy.walkIn.cancellationHours} hours before the visit.`
}

export function mapCustomerCancelFailure(databaseMessage: string) {
  const message = databaseMessage.toLowerCase()
  if (message.includes("cancellation is no longer available")) {
    return {
      code: "cutoff" as const,
      message: `${customerCancelCutoffCopy()} This visit can no longer be cancelled here. Contact the studio if you still need help.`,
    }
  }
  if (message.includes("not authorized")) {
    return {
      code: "unauthorized" as const,
      message: "That appointment is not available on this account.",
    }
  }
  if (message.includes("cannot move to the requested status")) {
    return {
      code: "closed" as const,
      message: "That appointment can no longer be cancelled.",
    }
  }
  if (message.includes("home service cancellation is not available")) {
    return {
      code: "closed" as const,
      message: "Home-service appointments cannot be cancelled here yet. Contact the studio if you still need help.",
    }
  }
  return {
    code: "failed" as const,
    message: "The cancellation could not be completed. Check the appointment status before trying again.",
  }
}
