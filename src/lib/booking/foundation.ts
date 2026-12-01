import type { AppointmentStatus } from "@/lib/supabase/rows"

export const bookingLeadTimeHours = 24
export const paymentHoldMinutes = 30
export const slotMinutes = 15

export const reservingStatuses = [
  "held",
  "awaiting_payment",
  "confirmed",
  "completed",
] as const satisfies readonly AppointmentStatus[]

export const paymentVerificationBoundary =
  "Phase 3C must confirm a home visit only from a signature-checked payment webhook by calling the private provider function. Customers, managers, and the service role cannot mark a payment verified."

export function reservesProfessionalTime(status: AppointmentStatus) {
  return reservingStatuses.some((reserving) => reserving === status)
}

export const allocationRule =
  "Anyone Available selects the eligible listed professional with the earliest active assignment date, then the lowest professional id. Walk-in selection happens when the hold is created. Home selection happens when the studio approves."
