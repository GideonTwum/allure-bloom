"use server"

import { revalidatePath } from "next/cache"
import { redirect } from "next/navigation"

import { loginPath, visibleBranchIds } from "@/lib/admin/access"
import { readStudioAppointments } from "@/lib/admin/appointments"
import { walkInDeskDecision, type WalkInDeskAction } from "@/lib/admin/booking-operations"
import { readAdminAccess } from "@/lib/admin/session"
import { createServerSupabaseClient } from "@/lib/supabase/server"

export type BookingActionState = {
  error?: string
  message?: string
  saved?: boolean
}

const rpcNames = {
  cancel: "admin_cancel_walk_in",
  complete: "complete_appointment",
  no_show: "mark_walk_in_no_show",
} as const

const successMessages = {
  cancel: "The walk-in was cancelled. The reserved time was released.",
  complete: "The walk-in was marked completed.",
  no_show: "The walk-in was recorded as a no-show. The reserved time was released.",
} as const

export async function cancelWalkIn(
  _state: BookingActionState,
  formData: FormData,
): Promise<BookingActionState> {
  return operate(formData, "cancel")
}

export async function completeWalkIn(
  _state: BookingActionState,
  formData: FormData,
): Promise<BookingActionState> {
  return operate(formData, "complete")
}

export async function recordWalkInNoShow(
  _state: BookingActionState,
  formData: FormData,
): Promise<BookingActionState> {
  return operate(formData, "no_show")
}

async function operate(formData: FormData, action: WalkInDeskAction): Promise<BookingActionState> {
  const access = await readAdminAccess(null)
  if (access.status === "signed_out") redirect(loginPath("/admin/bookings", access.sessionEnded))
  if (access.status !== "ready") return { error: "Appointments could not be loaded." }

  const appointmentId = text(formData, "appointmentId")
  if (!isUuid(appointmentId)) return { error: "That appointment could not be found." }

  const branchIds = visibleBranchIds(access.scope)
  const listed = await readStudioAppointments(branchIds)
  if (!listed.ok) return { error: listed.message }
  const appointment = listed.appointments.find((item) => item.id === appointmentId) ?? null
  const decision = walkInDeskDecision({
    role: access.scope.role,
    assignedBranchIds: branchIds,
    appointment: appointment
      ? {
          branchId: appointment.branchId,
          visitType: appointment.visitType,
          status: appointment.status,
          startsAt: appointment.startsAt,
        }
      : null,
    action,
    now: new Date(),
  })
  if (!decision.ok) return { error: decision.error }

  const supabase = await createServerSupabaseClient()
  const result = await supabase.rpc(rpcNames[action], { target_appointment: appointmentId })
  if (result.error) return { error: friendlyError(result.error) }
  revalidatePath("/admin/bookings")
  return { saved: true, message: successMessages[action] }
}

function text(formData: FormData, key: string) {
  const value = formData.get(key)
  return typeof value === "string" ? value.trim() : ""
}

function isUuid(value: string) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
}

function friendlyError(error: { code?: string; message?: string }) {
  const message = error.message ?? ""
  if (error.code === "PGRST202" || error.code === "42883" || /could not find the function/i.test(message)) {
    return "Booking changes are not available yet."
  }
  if (/not authorized/i.test(message)) return "You cannot change that appointment."
  if (/cannot move to the requested status/i.test(message)) {
    return "That appointment cannot move to the requested status."
  }
  return "The appointment could not be changed."
}
