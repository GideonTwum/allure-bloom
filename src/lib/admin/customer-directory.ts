import type { AppointmentStatus } from "@/lib/supabase/rows"
import { toAppointmentStatusLabel } from "@/lib/supabase/rows"

export const studioCustomerPageSize = 20
export const studioCustomerMaxOffset = 10000

const customerIdPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const closedVisit = new Set(["cancelled", "rejected", "expired", "completed", "no_show"])

export type StudioCustomerSummary = {
  id: string
  fullName: string
  phone: string
  appointmentCount: number
  latestStartsAt: string
}

export type StudioCustomerVisit = {
  id: string
  visitType: string
  status: AppointmentStatus
  startsAt: string
  service: string
  professional: string
}

export function isCustomerId(value: string) {
  return customerIdPattern.test(value)
}

export function studioCustomerScope(input: {
  role: string
  assignedBranchIds: readonly string[]
  selectedBranchId: string | null
}): { ok: true; branchId: string } | { ok: false; error: string } {
  if (input.role !== "owner" && input.role !== "manager") {
    return { ok: false, error: "You cannot view customers." }
  }
  if (input.selectedBranchId === null || input.selectedBranchId === "all") {
    return { ok: false, error: "Choose one studio before opening its customers." }
  }
  if (!input.assignedBranchIds.includes(input.selectedBranchId)) {
    return { ok: false, error: "You cannot view customers at another studio." }
  }
  return { ok: true, branchId: input.selectedBranchId }
}

export function customerRecordDecision(input: {
  role: string
  assignedBranchIds: readonly string[]
  selectedBranchId: string | null
  customerId: string
}): { ok: true; branchId: string; customerId: string } | { ok: false; error: string } {
  const scope = studioCustomerScope(input)
  if (!scope.ok) return scope
  if (!isCustomerId(input.customerId)) {
    return { ok: false, error: "This customer is not available at this studio." }
  }
  return { ok: true, branchId: scope.branchId, customerId: input.customerId }
}

export function parseCustomerDirectoryRequest(input: {
  search?: string | string[]
  page?: string | string[]
}): { ok: true; search: string; page: number } | { ok: false; error: string } {
  const search = one(input.search)?.trim().replace(/\s+/g, " ") ?? ""
  if (search.length > 80 || /[\u0000-\u001f\u007f]/.test(search)) {
    return { ok: false, error: "That search is not valid." }
  }
  const rawPage = one(input.page)?.trim() ?? ""
  if (!rawPage) return { ok: true, search, page: 1 }
  if (!/^[1-9][0-9]{0,4}$/.test(rawPage)) return { ok: false, error: "That page is not valid." }
  const page = Number(rawPage)
  if ((page - 1) * studioCustomerPageSize > studioCustomerMaxOffset) {
    return { ok: false, error: "That page is not valid." }
  }
  return { ok: true, search, page }
}

export function studioCustomerQuery(branchId: string, search: string, page: number) {
  return {
    target_branch: branchId,
    search_text: search,
    page_size: studioCustomerPageSize,
    page_offset: (page - 1) * studioCustomerPageSize,
  }
}

export function customerDirectoryHref(branchId: string, search: string, page: number) {
  const params = new URLSearchParams()
  params.set("branch", branchId)
  if (search) params.set("q", search)
  if (page > 1) params.set("page", String(page))
  return `/admin/customers?${params.toString()}`
}

export function customerRecordHref(branchId: string, customerId: string, page = 1) {
  const params = new URLSearchParams()
  params.set("branch", branchId)
  if (page > 1) params.set("page", String(page))
  return `/admin/customers/${customerId}?${params.toString()}`
}

export function directoryView(input: {
  failed: boolean
  search: string
  totalCount: number
}): "error" | "empty" | "no_matches" | "results" {
  if (input.failed) return "error"
  if (input.totalCount === 0) return input.search ? "no_matches" : "empty"
  return "results"
}

export function pageWindow(page: number, totalCount: number) {
  const offset = (page - 1) * studioCustomerPageSize
  return {
    offset,
    pageSize: studioCustomerPageSize,
    hasPrevious: page > 1 && totalCount > 0,
    hasNext: offset + studioCustomerPageSize < totalCount,
  }
}

export function appointmentsAtStudio<T extends { branchId: string }>(
  rows: readonly T[],
  branchId: string,
) {
  return rows.filter((row) => row.branchId === branchId)
}

export function splitStudioVisits(visits: readonly StudioCustomerVisit[], now: Date) {
  const upcoming: StudioCustomerVisit[] = []
  const earlier: StudioCustomerVisit[] = []
  for (const visit of visits) {
    const start = Date.parse(visit.startsAt)
    if (Number.isFinite(start) && start > now.getTime() && !closedVisit.has(visit.status)) {
      upcoming.push(visit)
    } else {
      earlier.push(visit)
    }
  }
  upcoming.sort((left, right) => left.startsAt.localeCompare(right.startsAt))
  return { upcoming, earlier }
}

export function customerDirectoryMessage(databaseMessage: string) {
  const message = databaseMessage.toLowerCase()
  if (message.includes("not authorized")) return "You cannot view customers for that studio."
  if (message.includes("search")) return "That search is not valid."
  if (message.includes("page")) return "That page is not valid."
  return "Customers could not be loaded."
}

export function visitStatusLabel(status: AppointmentStatus) {
  return toAppointmentStatusLabel(status)
}

export function visitTypeLabel(visitType: string) {
  if (visitType === "walk-in") return "Walk-in"
  if (visitType === "home") return "Home service"
  return "Visit"
}

function one(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] : value
}
