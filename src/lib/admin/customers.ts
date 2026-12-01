import "server-only"

import { isBookingBranch } from "@/lib/booking/customer"
import {
  customerDirectoryMessage,
  isCustomerId,
  studioCustomerQuery,
  type StudioCustomerSummary,
  type StudioCustomerVisit,
} from "@/lib/admin/customer-directory"
import { createServerSupabaseClient } from "@/lib/supabase/server"
import type { AppointmentStatus } from "@/lib/supabase/rows"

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

export async function readStudioCustomerDirectory(branchId: string, search: string, page: number) {
  if (!isBookingBranch(branchId)) {
    return { ok: false as const, message: "You cannot view customers for that studio." }
  }
  try {
    const supabase = await createServerSupabaseClient()
    const { data, error } = await supabase.rpc("list_studio_customers", studioCustomerQuery(branchId, search, page))
    if (error) return { ok: false as const, message: customerDirectoryMessage(error.message) }
    return { ok: true as const, ...parseDirectory(data) }
  } catch {
    return { ok: false as const, message: "Customers could not be loaded." }
  }
}

export async function readStudioCustomer(branchId: string, customerId: string) {
  if (!isBookingBranch(branchId) || !isCustomerId(customerId)) {
    return { ok: true as const, customer: null }
  }
  try {
    const supabase = await createServerSupabaseClient()
    const { data, error } = await supabase.rpc("read_studio_customer", {
      target_branch: branchId,
      target_customer: customerId,
    })
    if (error) return { ok: false as const, message: customerDirectoryMessage(error.message) }
    return { ok: true as const, customer: parseCustomer(data) }
  } catch {
    return { ok: false as const, message: "This customer could not be loaded." }
  }
}

export async function readStudioCustomerAppointments(
  branchId: string,
  customerId: string,
  page: number,
) {
  if (!isBookingBranch(branchId) || !isCustomerId(customerId)) {
    return { ok: true as const, visits: [], totalCount: 0 }
  }
  try {
    const supabase = await createServerSupabaseClient()
    const query = studioCustomerQuery(branchId, "", page)
    const { data, error } = await supabase.rpc("list_studio_customer_appointments", {
      target_branch: query.target_branch,
      target_customer: customerId,
      page_size: query.page_size,
      page_offset: query.page_offset,
    })
    if (error) return { ok: false as const, message: customerDirectoryMessage(error.message) }
    return { ok: true as const, ...parseVisits(data) }
  } catch {
    return { ok: false as const, message: "Appointments could not be loaded." }
  }
}

function parseDirectory(data: unknown) {
  if (!Array.isArray(data)) return { customers: [], totalCount: 0 }
  let totalCount = 0
  const customers: StudioCustomerSummary[] = []
  for (const row of data) {
    if (!isRecord(row)) continue
    const total = whole(row.total_count)
    if (total !== null) totalCount = total
    const id = text(row.customer_id)
    const fullName = text(row.full_name)
    const phone = text(row.phone)
    const appointmentCount = whole(row.appointment_count)
    const latestStartsAt = text(row.latest_starts_at)
    if (!id || !isCustomerId(id) || !fullName || !phone || appointmentCount === null || !latestStartsAt) continue
    customers.push({ id, fullName, phone, appointmentCount, latestStartsAt })
  }
  return { customers, totalCount }
}

function parseCustomer(data: unknown) {
  const row = Array.isArray(data) ? data[0] : data
  if (!isRecord(row)) return null
  const id = text(row.customer_id)
  const fullName = text(row.full_name)
  const phone = text(row.phone)
  if (!id || !isCustomerId(id) || !fullName || !phone) return null
  return { id, fullName, phone }
}

function parseVisits(data: unknown) {
  if (!Array.isArray(data)) return { visits: [], totalCount: 0 }
  let totalCount = 0
  const visits: StudioCustomerVisit[] = []
  for (const row of data) {
    if (!isRecord(row)) continue
    const total = whole(row.total_count)
    if (total !== null) totalCount = total
    const id = text(row.id)
    const status = text(row.status)
    const startsAt = text(row.starts_at)
    const visitType = text(row.visit_type)
    if (!id || !isCustomerId(id) || !isStatus(status) || !startsAt || !visitType) continue
    visits.push({
      id,
      visitType,
      status,
      startsAt,
      service: text(row.service_name) ?? "Treatment not recorded",
      professional: text(row.professional_name) ?? "Not assigned",
    })
  }
  return { visits, totalCount }
}

function isStatus(value: string | null): value is AppointmentStatus {
  return statuses.some((status) => status === value)
}

function whole(value: unknown) {
  if (typeof value === "number" && Number.isInteger(value) && value >= 0) return value
  if (typeof value === "string" && /^\d+$/.test(value)) return Number(value)
  return null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}

function text(value: unknown) {
  return typeof value === "string" && value.trim().length > 0 ? value : null
}
