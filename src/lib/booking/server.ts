import "server-only"

import type { BranchId } from "@/lib/content"
import type { ProfessionalRecord, TimeSlot } from "@/lib/booking/types"
import { parseAvailabilityRows, type BookingAvailability } from "@/lib/booking/availability"
import {
  allowAvailabilityRequest,
  availabilityRequestKey,
} from "@/lib/booking/availability-limit"
import { slotsBeyondLeadTime, visitMoment } from "@/lib/booking/dependencies"
import {
  customerGreeting,
  isBookingBranch,
  isIdempotencyKey,
  isProfessionalId,
  isServiceId,
  normalizeCustomerName,
  normalizeCustomerPhone,
  upcomingAccraDates,
  walkInRefusal,
} from "@/lib/booking/customer"
import { createServerSupabaseClient } from "@/lib/supabase/server"

export type ProfessionalList =
  | { ok: true; professionals: ProfessionalRecord[] }
  | { ok: false; message: string }

export type SlotList =
  | { ok: true; slots: TimeSlot[] }
  | { ok: false; message: string }

export type WalkInResult =
  | { ok: true; appointmentId: string }
  | { ok: false; conflict: boolean; message: string; availability?: BookingAvailability }

type SlotRow = { starts_at?: unknown }

type AppointmentRow = {
  id?: unknown
  visit_type?: unknown
  branch_id?: unknown
  branch_name?: unknown
  status?: unknown
  starts_at?: unknown
  ends_at?: unknown
  duration_minutes?: unknown
  service_name?: unknown
  price_ghs?: unknown
  currency?: unknown
  professional_id?: unknown
  professional_name?: unknown
}

export type CustomerProfile = {
  fullName: string
  phone: string
  greeting: string
}

export async function readCustomerSession() {
  try {
    const supabase = await createServerSupabaseClient()
    const { data, error } = await supabase.auth.getUser()
    if (error || !data.user) return { signedIn: false as const, email: null, profile: null }
    const email = data.user.email
    return {
      signedIn: true as const,
      email: typeof email === "string" && email.length > 0 ? email : null,
      profile: await readProfile(supabase),
    }
  } catch {
    return { signedIn: false as const, email: null, profile: null }
  }
}

export async function readMyCustomerProfile() {
  try {
    const supabase = await createServerSupabaseClient()
    const { data, error } = await supabase.auth.getUser()
    if (error || !data.user) return null
    return readProfile(supabase)
  } catch {
    return null
  }
}

export async function professionalsFor(
  branchId: string,
  serviceId: string,
): Promise<ProfessionalList> {
  if (!isBookingBranch(branchId) || !isServiceId(serviceId)) {
    return { ok: true, professionals: [] }
  }
  try {
    const supabase = await createServerSupabaseClient()
    const { data, error } = await supabase.rpc("list_public_professionals", {
      studio: branchId,
      service_id: serviceId,
    })
    if (error) return { ok: false, message: "Professionals could not be loaded." }
    return { ok: true, professionals: parseProfessionals(data, branchId, serviceId) }
  } catch {
    return { ok: false, message: "Professionals could not be loaded." }
  }
}

export async function slotsFor(
  branchId: string,
  serviceId: string,
  professionalId: string,
): Promise<SlotList> {
  if (!isBookingBranch(branchId) || !isServiceId(serviceId)) {
    return { ok: true, slots: [] }
  }
  const requested = professionalId === "anyone" ? null : professionalId
  if (requested !== null && !isProfessionalId(requested)) return { ok: true, slots: [] }

  let supabase: Awaited<ReturnType<typeof createServerSupabaseClient>>
  try {
    supabase = await createServerSupabaseClient()
  } catch {
    return { ok: false, message: "Appointment times could not be loaded." }
  }

  const dates = upcomingAccraDates()
  const results = await Promise.all(
    dates.map((workDate) =>
      supabase.rpc("list_public_booking_slots", {
        target_branch: branchId,
        target_service: serviceId,
        requested_professional: requested,
        work_date: workDate,
      }),
    ),
  )
  if (results.some((result) => result.error)) {
    return { ok: false, message: "Appointment times could not be loaded." }
  }

  const slots = slotsBeyondLeadTime(
    results.flatMap((result) => parseSlots(result.data, professionalId)),
  )
  slots.sort((left, right) => left.startIso.localeCompare(right.startIso))
  return { ok: true, slots }
}

export async function explainBookingAvailability(input: {
  branchId: string
  serviceId: string
  professionalId: string
  startsAt: string
  clientKey?: string
}): Promise<BookingAvailability | null> {
  if (!isBookingBranch(input.branchId) || !isServiceId(input.serviceId)) return null
  if (!Number.isFinite(Date.parse(input.startsAt))) return null
  const requested = input.professionalId === "anyone" ? null : input.professionalId
  if (requested !== null && !isProfessionalId(requested)) return null
  const limitKey = availabilityRequestKey({
    branchId: input.branchId,
    serviceId: input.serviceId,
    professionalId: input.professionalId,
    startsAt: input.startsAt,
    clientKey: input.clientKey,
  })
  if (!allowAvailabilityRequest(limitKey)) return null
  try {
    const supabase = await createServerSupabaseClient()
    const { data, error } = await supabase.rpc("explain_booking_availability", {
      target_branch: input.branchId,
      target_service: input.serviceId,
      requested_professional: requested,
      requested_start: input.startsAt,
    })
    if (error) return null
    return parseAvailabilityRows(data, input.startsAt)
  } catch {
    return null
  }
}

export async function confirmWalkIn(input: {
  branchId: string
  serviceId: string
  professionalId: string
  startsAt: string
  idempotencyKey: string
}): Promise<WalkInResult> {
  if (
    !isBookingBranch(input.branchId) ||
    !isServiceId(input.serviceId) ||
    !isIdempotencyKey(input.idempotencyKey) ||
    !Number.isFinite(Date.parse(input.startsAt))
  ) {
    return walkInRefusal("that booking submission is not valid")
  }
  const requested = input.professionalId === "anyone" ? null : input.professionalId
  if (requested !== null && !isProfessionalId(requested)) {
    return walkInRefusal("that professional cannot take this appointment")
  }

  try {
    const supabase = await createServerSupabaseClient()
    const { data: userData, error: userError } = await supabase.auth.getUser()
    if (userError || !userData.user) return walkInRefusal("not authorized")

    const { data, error } = await supabase.rpc("confirm_walk_in_booking", {
      target_branch: input.branchId,
      target_service: input.serviceId,
      requested_professional: requested,
      starts_at: input.startsAt,
      idempotency_key: input.idempotencyKey.toLowerCase(),
    })
    if (error) return walkInRefusal(error.message)
    const appointmentId = typeof data === "string" ? data : null
    if (!appointmentId || !isProfessionalId(appointmentId)) {
      return walkInRefusal("the booking could not be confirmed")
    }

    const read = await supabase.rpc("read_customer_appointment", {
      target_appointment: appointmentId,
    })
    if (read.error) return walkInRefusal(read.error.message)
    const row = firstRow(read.data)
    if (!isConfirmedWalkIn(row, appointmentId)) {
      return {
        ok: false,
        conflict: false,
        message: "That submission was already used. Open your appointments to see its status.",
      }
    }
    return { ok: true, appointmentId }
  } catch {
    return walkInRefusal("the booking could not be confirmed")
  }
}

export async function customerAppointment(appointmentId: string) {
  if (!isProfessionalId(appointmentId)) return null
  try {
    const supabase = await createServerSupabaseClient()
    const { data: userData, error: userError } = await supabase.auth.getUser()
    if (userError || !userData.user) return null
    const { data, error } = await supabase.rpc("read_customer_appointment", {
      target_appointment: appointmentId,
    })
    if (error) return null
    return parseAppointment(firstRow(data))
  } catch {
    return null
  }
}

export type CancelMyWalkInResult =
  | { ok: true; appointment: CustomerAppointment }
  | {
      ok: false
      message: string
      appointment: CustomerAppointment | null
      ambiguous: boolean
    }

/**
 * Calls cancel_my_appointment with the signed-in customer session, then re-reads
 * the appointment. Ownership and the 12-hour cutoff stay database-enforced.
 * After a transport failure, re-read status before offering another cancel attempt.
 */
export async function cancelMyWalkInAppointment(appointmentId: string): Promise<CancelMyWalkInResult> {
  if (!isProfessionalId(appointmentId)) {
    return {
      ok: false,
      message: "not authorized",
      appointment: null,
      ambiguous: false,
    }
  }

  let rpcError: string | null = null
  let rpcThrew = false
  try {
    const supabase = await createServerSupabaseClient()
    const { data: userData, error: userError } = await supabase.auth.getUser()
    if (userError || !userData.user) {
      return {
        ok: false,
        message: "not authorized",
        appointment: null,
        ambiguous: false,
      }
    }
    // Application guard only. The database still refuses home-service rows.
    const existing = await customerAppointment(appointmentId)
    if (existing && existing.visitType !== "walk-in") {
      return {
        ok: false,
        message: "home service cancellation is not available",
        appointment: existing,
        ambiguous: false,
      }
    }
    const { error } = await supabase.rpc("cancel_my_appointment", {
      target_appointment: appointmentId,
    })
    if (error) rpcError = error.message
  } catch {
    rpcThrew = true
    rpcError = "network"
  }

  const appointment = await customerAppointment(appointmentId)
  if (appointment?.status === "cancelled") {
    return { ok: true, appointment }
  }

  if (rpcThrew || rpcError === "network") {
    return {
      ok: false,
      message:
        "The cancellation request did not finish clearly. Refresh the appointment before trying again.",
      appointment,
      ambiguous: true,
    }
  }

  if (rpcError) {
    return {
      ok: false,
      message: rpcError,
      appointment,
      ambiguous: false,
    }
  }

  return {
    ok: false,
    message: "The cancellation could not be completed.",
    appointment,
    ambiguous: false,
  }
}

export type RescheduleMyWalkInResult =
  | { ok: true; appointment: CustomerAppointment }
  | {
      ok: false
      message: string
      appointment: CustomerAppointment | null
      ambiguous: boolean
    }

/**
 * Calls reschedule_my_walk_in_appointment with the signed-in customer session.
 * Ownership, cutoffs, occupancy, and idempotency stay database-enforced.
 * After a transport failure, re-read before claiming success or offering a new key.
 */
export async function rescheduleMyWalkInAppointment(input: {
  appointmentId: string
  professionalId: string
  startsAt: string
  idempotencyKey: string
}): Promise<RescheduleMyWalkInResult> {
  if (
    !isProfessionalId(input.appointmentId)
    || !isProfessionalId(input.professionalId)
    || !isIdempotencyKey(input.idempotencyKey)
    || !Number.isFinite(Date.parse(input.startsAt))
  ) {
    return {
      ok: false,
      message: "that booking submission is not valid",
      appointment: null,
      ambiguous: false,
    }
  }

  let rpcError: string | null = null
  let rpcThrew = false
  try {
    const supabase = await createServerSupabaseClient()
    const { data: userData, error: userError } = await supabase.auth.getUser()
    if (userError || !userData.user) {
      return {
        ok: false,
        message: "not authorized",
        appointment: null,
        ambiguous: false,
      }
    }
    const { error } = await supabase.rpc("reschedule_my_walk_in_appointment", {
      target_appointment: input.appointmentId,
      requested_professional: input.professionalId,
      new_starts_at: input.startsAt,
      idempotency_key: input.idempotencyKey.toLowerCase(),
    })
    if (error) rpcError = error.message
  } catch {
    rpcThrew = true
    rpcError = "network"
  }

  const appointment = await customerAppointment(input.appointmentId)
  if (
    appointment
    && appointment.status === "confirmed"
    && appointment.professionalId === input.professionalId
    && appointment.startsAt === input.startsAt
  ) {
    return { ok: true, appointment }
  }

  // Idempotent success may still match after clock/format normalization.
  if (
    appointment
    && appointment.status === "confirmed"
    && appointment.professionalId === input.professionalId
    && Number.isFinite(Date.parse(appointment.startsAt))
    && Date.parse(appointment.startsAt) === Date.parse(input.startsAt)
  ) {
    return { ok: true, appointment }
  }

  if (rpcThrew || rpcError === "network") {
    return {
      ok: false,
      message:
        "The reschedule request did not finish clearly. Refresh the appointment before starting a new attempt.",
      appointment,
      ambiguous: true,
    }
  }

  if (rpcError) {
    return {
      ok: false,
      message: rpcError,
      appointment,
      ambiguous: false,
    }
  }

  return {
    ok: false,
    message: "The reschedule could not be completed.",
    appointment,
    ambiguous: false,
  }
}

export async function customerAppointmentList() {
  try {
    const supabase = await createServerSupabaseClient()
    const { data: userData, error: userError } = await supabase.auth.getUser()
    if (userError || !userData.user) return { signedIn: false as const, appointments: [] }
    const { data, error } = await supabase.rpc("list_customer_appointments")
    if (error) {
      return {
        signedIn: true as const,
        appointments: [],
        message: "Your appointments could not be loaded.",
      }
    }
    const appointments = (Array.isArray(data) ? data : [])
      .map((row) => parseAppointment(row))
      .filter((row): row is CustomerAppointment => row !== null)
    return { signedIn: true as const, appointments }
  } catch {
    return {
      signedIn: true as const,
      appointments: [],
      message: "Your appointments could not be loaded.",
    }
  }
}

export type CustomerAppointment = {
  id: string
  visitType: string
  studio: string
  branchId: string | null
  status: string
  startsAt: string
  endsAt: string | null
  durationMinutes: number | null
  service: string
  priceGhs: number | null
  currency: "GHS" | null
  professionalId: string | null
  professional: string
}

async function readProfile(
  supabase: Awaited<ReturnType<typeof createServerSupabaseClient>>,
): Promise<CustomerProfile | null> {
  const { data, error } = await supabase.rpc("read_my_customer_profile")
  if (error) return null
  const row = firstRow(data)
  if (!isRecord(row)) return null
  const fullName = text(row.full_name)
  const phone = text(row.phone)
  if (!fullName || !phone || !normalizeCustomerName(fullName) || !normalizeCustomerPhone(phone)) {
    return null
  }
  const greeting = customerGreeting(fullName)
  if (!greeting) return null
  return { fullName, phone, greeting }
}

function parseProfessionals(data: unknown, branchId: BranchId, serviceId: string) {
  if (!Array.isArray(data)) return []
  const people: ProfessionalRecord[] = []
  for (const row of data) {
    if (!isRecord(row)) continue
    const id = text(row.id)
    const name = text(row.name)
    const studio = text(row.branch_id)
    const services = Array.isArray(row.service_ids)
      ? row.service_ids.filter((service): service is string => typeof service === "string")
      : []
    if (!id || !name || !isProfessionalId(id) || studio !== branchId) continue
    if (!services.includes(serviceId)) continue
    people.push({ id, name, branchIds: [branchId], serviceIds: [serviceId] })
  }
  return people
}

function parseSlots(data: unknown, professionalId: string) {
  if (!Array.isArray(data)) return []
  const slots: TimeSlot[] = []
  for (const row of data) {
    if (!isRecord(row)) continue
    const startsAt = text((row as SlotRow).starts_at)
    if (!startsAt || !Number.isFinite(Date.parse(startsAt))) continue
    const moment = visitMoment(startsAt)
    if (!moment) continue
    slots.push({
      id: startsAt,
      startIso: startsAt,
      label: moment.time,
      professionalId,
    })
  }
  return slots
}

function parseAppointment(row: unknown): CustomerAppointment | null {
  if (!isRecord(row)) return null
  const value = row as AppointmentRow
  const id = text(value.id)
  const studio = text(value.branch_name)
  const service = text(value.service_name)
  const status = text(value.status)
  const startsAt = text(value.starts_at)
  const visitType = text(value.visit_type)
  if (!id || !studio || !service || !status || !startsAt || !visitType || !isProfessionalId(id)) {
    return null
  }
  const professional = text(value.professional_name)
  const professionalId = text(value.professional_id)
  const branchId = text(value.branch_id)
  const endsAt = text(value.ends_at)
  const price = wholeNumber(value.price_ghs)
  const duration = wholeNumber(value.duration_minutes)
  const currency = value.currency === "GHS" ? "GHS" : null
  return {
    id,
    visitType,
    studio,
    branchId: branchId && isBookingBranch(branchId) ? branchId : branchId,
    status,
    startsAt,
    endsAt,
    durationMinutes: duration,
    service,
    priceGhs: price,
    currency,
    professionalId: professionalId && isProfessionalId(professionalId) ? professionalId : null,
    professional: professional ?? "Assigned by the studio",
  }
}

function isConfirmedWalkIn(row: unknown, appointmentId: string) {
  const appointment = parseAppointment(row)
  const professional = isRecord(row) ? text((row as AppointmentRow).professional_name) : null
  return (
    appointment !== null &&
    professional !== null &&
    appointment.id === appointmentId &&
    appointment.visitType === "walk-in" &&
    appointment.status === "confirmed" &&
    appointment.currency === "GHS" &&
    appointment.priceGhs !== null &&
    appointment.durationMinutes !== null
  )
}

function wholeNumber(value: unknown) {
  if (typeof value === "number" && Number.isInteger(value)) return value
  if (typeof value === "string" && /^\d+$/.test(value)) return Number(value)
  return null
}

function firstRow(data: unknown) {
  return Array.isArray(data) ? data[0] : data
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}

function text(value: unknown) {
  return typeof value === "string" && value.trim().length > 0 ? value : null
}
