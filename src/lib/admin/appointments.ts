import "server-only"

import type { BranchId } from "@/lib/content"
import { isBookingBranch } from "@/lib/booking/customer"
import { createServerSupabaseClient } from "@/lib/supabase/server"
import type { AppointmentStatus } from "@/lib/supabase/rows"

export type StudioAppointment = {
  id: string
  branchId: BranchId
  visitType: string
  status: AppointmentStatus
  startsAt: string
  service: string
  professional: string
  customerName: string
  customerPhone: string | null
  /** Present only when list_studio_appointments returns price_ghs. */
  priceGhs: number | null
  currency: "GHS" | null
  /** Present only when list_studio_appointments returns payment_state. */
  paymentState: string | null
}

const statuses: readonly AppointmentStatus[] = [
  "draft",
  "held",
  "pending_approval",
  "awaiting_payment",
  "confirmed",
  "completed",
  "cancelled",
  "rejected",
  "expired",
  "no_show",
]

export async function readStudioAppointments(branchIds: string[]) {
  const studios = branchIds.filter(isBookingBranch)
  try {
    const supabase = await createServerSupabaseClient()
    const listed = await Promise.all(
      studios.map((branchId) =>
        supabase.rpc("list_studio_appointments", { target_branch: branchId }),
      ),
    )
    if (listed.some((result) => result.error)) {
      return { ok: false as const, message: "Appointments could not be loaded." }
    }
    const names = await supabase.rpc("admin_list_professionals", {
      target_branch: studios.length === 1 ? studios[0] : null,
    })
    const professionalNames = new Map<string, string>()
    if (!names.error && Array.isArray(names.data)) {
      for (const row of names.data) {
        if (!isRecord(row)) continue
        const id = text(row.id)
        const display = text(row.display_name) ?? text(row.full_name)
        if (id && display) professionalNames.set(id, display)
      }
    }
    const appointments = listed.flatMap((result, index) =>
      parseAppointments(result.data, studios[index], professionalNames),
    )
    appointments.sort((left, right) => left.startsAt.localeCompare(right.startsAt))
    return { ok: true as const, appointments }
  } catch {
    return { ok: false as const, message: "Appointments could not be loaded." }
  }
}

function parseAppointments(
  data: unknown,
  branchId: BranchId,
  professionalNames: Map<string, string>,
) {
  if (!Array.isArray(data)) return []
  const appointments: StudioAppointment[] = []
  for (const row of data) {
    if (!isRecord(row)) continue
    const id = text(row.id)
    const visitType = text(row.visit_type)
    const status = text(row.status)
    const startsAt = text(row.starts_at)
    const service = text(row.service_name)
    const professionalId = text(row.professional_id)
    if (!id || !visitType || !isStatus(status) || !startsAt || !service) continue
    appointments.push({
      id,
      branchId,
      visitType,
      status,
      startsAt,
      service,
      professional: (professionalId && professionalNames.get(professionalId)) || "Not assigned",
      customerName: text(row.customer_name) ?? "Name not recorded",
      customerPhone: text(row.customer_phone),
      // list_studio_appointments does not currently return these columns.
      priceGhs: null,
      currency: null,
      paymentState: null,
    })
  }
  return appointments
}

function isStatus(value: string | null): value is AppointmentStatus {
  return statuses.some((status) => status === value)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}

function text(value: unknown) {
  return typeof value === "string" && value.trim().length > 0 ? value : null
}
