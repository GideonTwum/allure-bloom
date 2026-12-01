import type { AppointmentStatus } from "@/lib/supabase/rows"
import type { StudioAppointment } from "@/lib/admin/appointments"

export type BookingDeskFilters = {
  studio: string
  status: string
  professional: string
  date: string
  query: string
}

export const emptyBookingDeskFilters: BookingDeskFilters = {
  studio: "all",
  status: "all",
  professional: "all",
  date: "",
  query: "",
}

export function appointmentStatusLabel(status: string) {
  if (status === "no_show") return "No-show"
  if (status === "pending_approval") return "Pending approval"
  if (status === "awaiting_payment") return "Awaiting payment"
  if (!status) return "Unknown"
  return status
    .split("_")
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ")
}

export function paymentStateLabel(state: string | null | undefined) {
  if (!state) return null
  if (state === "not_required") return "Not required"
  if (state === "awaiting") return "Awaiting payment"
  if (state === "verified") return "Verified"
  return appointmentStatusLabel(state)
}

export function priceLabel(priceGhs: number | null | undefined, currency: string | null | undefined) {
  if (priceGhs === null || priceGhs === undefined) return null
  const code = currency === "GHS" || !currency ? "GHS" : currency
  return `${code} ${priceGhs}`
}

/** Accra calendar date `YYYY-MM-DD` for filter controls. */
export function appointmentAccraDate(startsAt: string) {
  const parsed = new Date(startsAt)
  if (Number.isNaN(parsed.getTime())) return ""
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Accra",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(parsed)
}

export function filterStudioAppointments(
  appointments: readonly StudioAppointment[],
  filters: BookingDeskFilters,
) {
  const needle = filters.query.trim().toLowerCase()
  return appointments.filter((appointment) => {
    if (filters.studio !== "all" && appointment.branchId !== filters.studio) return false
    if (filters.status !== "all" && appointment.status !== filters.status) return false
    if (filters.professional !== "all" && appointment.professional !== filters.professional) {
      return false
    }
    if (filters.date && appointmentAccraDate(appointment.startsAt) !== filters.date) return false
    if (!needle) return true
    const haystack = `${appointment.id} ${appointment.customerName}`.toLowerCase()
    return haystack.includes(needle)
  })
}

export function bookingDeskFilterOptions(appointments: readonly StudioAppointment[]) {
  const studios = [...new Set(appointments.map((row) => row.branchId))].sort()
  const professionals = [...new Set(appointments.map((row) => row.professional))]
    .filter((name) => name.length > 0)
    .sort((left, right) => left.localeCompare(right))
  const statuses = [...new Set(appointments.map((row) => row.status))].sort() as AppointmentStatus[]
  const dates = [...new Set(appointments.map((row) => appointmentAccraDate(row.startsAt)))]
    .filter(Boolean)
    .sort()
  return { studios, professionals, statuses, dates }
}

export function filtersAreActive(filters: BookingDeskFilters) {
  return (
    filters.studio !== "all" ||
    filters.status !== "all" ||
    filters.professional !== "all" ||
    filters.date !== "" ||
    filters.query.trim() !== ""
  )
}
