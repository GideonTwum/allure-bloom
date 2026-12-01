"use server"

import { revalidatePath } from "next/cache"
import { headers } from "next/headers"
import { redirect } from "next/navigation"

import type { BookingAvailability } from "@/lib/booking/availability"
import { mapCustomerCancelFailure } from "@/lib/booking/cancellation"
import {
  authCallbackUrl,
  customerAccountErrors,
  customerCredentialErrors,
  customerEmailError,
  isProfessionalId,
  passwordRecoveryNotice,
  walkInConfirmationGate,
  type CustomerCredentials,
} from "@/lib/booking/customer"
import {
  mapCustomerRescheduleFailure,
  validateRescheduleSubmission,
} from "@/lib/booking/reschedule"
import {
  cancelMyWalkInAppointment,
  confirmWalkIn,
  explainBookingAvailability,
  professionalsFor,
  readCustomerSession,
  rescheduleMyWalkInAppointment,
  slotsFor,
} from "@/lib/booking/server"
import { createServerSupabaseClient } from "@/lib/supabase/server"

type AccountFormResult = {
  error?: string
  message?: string
  fieldErrors?: CustomerCredentials
  pendingConfirmation?: boolean
  profileIncomplete?: boolean
}

export async function loadBookingProfessionals(branchId: string, serviceId: string) {
  return professionalsFor(branchId, serviceId)
}

export async function loadBookingSlots(
  branchId: string,
  serviceId: string,
  professionalId: string,
) {
  return slotsFor(branchId, serviceId, professionalId)
}

export async function loadBookingAvailability(input: {
  branchId: string
  serviceId: string
  professionalId: string
  startsAt: string
}) {
  const headerStore = await headers()
  const clientKey =
    headerStore.get("x-forwarded-for")?.split(",")[0]?.trim()
    || headerStore.get("x-real-ip")?.trim()
    || "anonymous"
  return explainBookingAvailability({ ...input, clientKey })
}

export async function submitWalkIn(input: {
  branchId: string
  serviceId: string
  professionalId: string
  startsAt: string
  idempotencyKey: string
}): Promise<
  | { ok: true; appointmentId: string }
  | { ok: false; conflict: boolean; message: string; availability?: BookingAvailability }
> {
  const session = await readCustomerSession()
  const gate = walkInConfirmationGate({
    signedIn: session.signedIn,
    profileComplete: session.profile !== null,
    branchId: input.branchId,
    serviceId: input.serviceId,
    professionalId: input.professionalId,
    startsAt: input.startsAt,
    idempotencyKey: input.idempotencyKey,
  })
  if (!gate.ok) return gate
  const result = await confirmWalkIn(input)
  if (result.ok || !result.conflict) return result
  const headerStore = await headers()
  const clientKey =
    headerStore.get("x-forwarded-for")?.split(",")[0]?.trim()
    || headerStore.get("x-real-ip")?.trim()
    || "anonymous"
  const availability = await explainBookingAvailability({ ...input, clientKey })
  if (!availability) return result
  return {
    ok: false,
    conflict: true,
    message: availability.message,
    availability,
  }
}

export async function signInCustomer(formData: FormData): Promise<AccountFormResult> {
  const email = String(formData.get("email") ?? "").trim()
  const password = String(formData.get("password") ?? "")
  const fieldErrors = customerCredentialErrors(email, password, "sign-in")
  if (fieldErrors.email || fieldErrors.password) return { fieldErrors }

  try {
    const supabase = await createServerSupabaseClient()
    const { error } = await supabase.auth.signInWithPassword({ email, password })
    if (error) return { error: "The email or password is incorrect." }
    const { data } = await supabase.auth.getUser()
    if (!data.user) return { error: "Sign-in did not start a session." }
  } catch {
    return { error: "Sign-in is not available right now." }
  }
  return {}
}

export async function createCustomerAccount(formData: FormData): Promise<AccountFormResult> {
  const fullName = String(formData.get("fullName") ?? "")
  const phone = String(formData.get("phone") ?? "")
  const email = String(formData.get("email") ?? "").trim()
  const password = String(formData.get("password") ?? "")
  const fieldErrors = customerAccountErrors({ fullName, phone, email, password, mode: "create" })
  if (fieldErrors.fullName || fieldErrors.phone || fieldErrors.email || fieldErrors.password) {
    return { fieldErrors }
  }

  try {
    const supabase = await createServerSupabaseClient()
    const redirectTo = await authCallback("/booking")
    const { data, error } = await supabase.auth.signUp({
      email,
      password,
      options: redirectTo ? { emailRedirectTo: redirectTo } : undefined,
    })
    if (error || !data.user) {
      return { error: "The account could not be created. Try signing in." }
    }
    if (!data.session) {
      return {
        pendingConfirmation: true,
        message:
          "Check your email and verify this address before continuing. You are not signed in yet.",
      }
    }
    const saved = await supabase.rpc("save_customer_profile", {
      given_name: fullName,
      given_phone: phone,
    })
    if (saved.error) return { profileIncomplete: true }
  } catch {
    return { error: "Account creation is not available right now." }
  }
  return {}
}

export async function saveCustomerProfile(formData: FormData): Promise<AccountFormResult> {
  const fullName = String(formData.get("fullName") ?? "")
  const phone = String(formData.get("phone") ?? "")
  const fieldErrors = customerAccountErrors({
    fullName,
    phone,
    email: "person@example.com",
    password: "long-enough",
    mode: "profile",
  })
  if (fieldErrors.fullName || fieldErrors.phone) return { fieldErrors }

  try {
    const supabase = await createServerSupabaseClient()
    const { data, error } = await supabase.auth.getUser()
    if (error || !data.user) return { error: "Sign in before your name and phone can be saved." }
    const saved = await supabase.rpc("save_customer_profile", {
      given_name: fullName,
      given_phone: phone,
    })
    if (saved.error) return { error: profileSaveMessage(saved.error.message) }
  } catch {
    return { error: "Your name and phone could not be saved." }
  }
  return {}
}

export async function requestPasswordReset(formData: FormData): Promise<{ error?: string; message?: string }> {
  const email = String(formData.get("email") ?? "").trim()
  if (customerEmailError(email)) return { error: "Enter a valid email address." }
  const redirectTo = await authCallback("/auth/recovery")
  if (!redirectTo) return { error: "Password recovery is not available right now." }

  try {
    const supabase = await createServerSupabaseClient()
    await supabase.auth.resetPasswordForEmail(email, { redirectTo })
  } catch {
    // The same notice is returned when the provider cannot be reached.
  }
  return { message: passwordRecoveryNotice }
}

export async function updateRecoveredPassword(
  formData: FormData,
): Promise<{ error?: string; fieldErrors?: CustomerCredentials; updated?: boolean }> {
  const password = String(formData.get("password") ?? "")
  const passwordError = customerCredentialErrors("person@example.com", password, "create").password
  if (passwordError) return { fieldErrors: { password: passwordError } }

  try {
    const supabase = await createServerSupabaseClient()
    const { data, error } = await supabase.auth.getUser()
    if (error || !data.user) {
      return { error: "This recovery link is invalid or has expired. Request a new one." }
    }
    const updated = await supabase.auth.updateUser({ password })
    if (updated.error) {
      return { error: "This recovery link is invalid or has expired. Request a new one." }
    }
  } catch {
    return { error: "Password recovery is not available right now." }
  }
  return { updated: true }
}

export async function signOutCustomer() {
  try {
    const supabase = await createServerSupabaseClient()
    await supabase.auth.signOut({ scope: "global" })
  } catch {
    // The booking page remains reachable when the session cannot be cleared.
  }
  redirect("/booking")
}

export type CancelCustomerWalkInResult = {
  ok: boolean
  message: string
  status: string | null
  canRetry: boolean
}

export type RescheduleCustomerWalkInResult =
  | {
      ok: true
      message: string
      appointmentId: string
      startsAt: string
      professionalId: string | null
      professional: string
    }
  | {
      ok: false
      message: string
      status: string | null
      canRetry: boolean
      ambiguous: boolean
    }

export async function rescheduleCustomerWalkIn(input: {
  appointmentId: string
  professionalId: string
  startsAt: string
  idempotencyKey: string
}): Promise<RescheduleCustomerWalkInResult> {
  const gate = validateRescheduleSubmission(input)
  if (!gate.ok) {
    return {
      ok: false,
      message: gate.message,
      status: null,
      canRetry: gate.code === "failed" || gate.code === "professional",
      ambiguous: false,
    }
  }

  try {
    const session = await readCustomerSession()
    if (!session.signedIn) {
      return {
        ok: false,
        message: "Sign in again before rescheduling this visit.",
        status: null,
        canRetry: false,
        ambiguous: false,
      }
    }

    const result = await rescheduleMyWalkInAppointment(input)
    if (result.ok) {
      revalidatePath("/booking/appointments")
      revalidatePath(`/booking/confirmed/${input.appointmentId}`)
      revalidatePath(`/booking/appointments/${input.appointmentId}/reschedule`)
      return {
        ok: true,
        message: "Your walk-in has been moved to the new time. The appointment reference is unchanged.",
        appointmentId: result.appointment.id,
        startsAt: result.appointment.startsAt,
        professionalId: result.appointment.professionalId,
        professional: result.appointment.professional,
      }
    }

    if (result.ambiguous) {
      return {
        ok: false,
        message: result.message,
        status: result.appointment?.status ?? null,
        canRetry: false,
        ambiguous: true,
      }
    }

    const mapped = mapCustomerRescheduleFailure(result.message)
    return {
      ok: false,
      message: mapped.message,
      status: result.appointment?.status ?? null,
      canRetry: mapped.canRetry,
      ambiguous: false,
    }
  } catch {
    return {
      ok: false,
      message:
        "The reschedule request did not finish clearly. Refresh the appointment before starting a new attempt.",
      status: null,
      canRetry: false,
      ambiguous: true,
    }
  }
}

export async function cancelCustomerWalkIn(appointmentId: string): Promise<CancelCustomerWalkInResult> {
  if (!isProfessionalId(appointmentId)) {
    return {
      ok: false,
      message: "That appointment is not available on this account.",
      status: null,
      canRetry: false,
    }
  }

  try {
    const result = await cancelMyWalkInAppointment(appointmentId)
    if (result.ok) {
      revalidatePath("/booking/appointments")
      revalidatePath(`/booking/confirmed/${appointmentId}`)
      return {
        ok: true,
        message: "This appointment is cancelled and is no longer reserved.",
        status: result.appointment.status,
        canRetry: false,
      }
    }

    const status = result.appointment?.status ?? null
    if (status === "cancelled") {
      revalidatePath("/booking/appointments")
      revalidatePath(`/booking/confirmed/${appointmentId}`)
      return {
        ok: true,
        message: "This appointment is cancelled and is no longer reserved.",
        status,
        canRetry: false,
      }
    }

    if (result.ambiguous) {
      return {
        ok: false,
        message: result.message,
        status,
        canRetry: false,
      }
    }

    const mapped = mapCustomerCancelFailure(result.message)
    return {
      ok: false,
      message: mapped.message,
      status,
      canRetry: mapped.code === "failed",
    }
  } catch {
    return {
      ok: false,
      message:
        "The cancellation request did not finish clearly. Refresh the appointment before trying again.",
      status: null,
      canRetry: false,
    }
  }
}

async function authCallback(nextPath: "/auth/recovery" | "/booking") {
  const headerStore = await headers()
  return authCallbackUrl(headerStore.get("host"), headerStore.get("x-forwarded-proto"), nextPath)
}

function profileSaveMessage(databaseMessage: string) {
  const message = databaseMessage.toLowerCase()
  if (message.includes("full name")) return "Enter your full name."
  if (message.includes("phone")) return "Enter a phone number. Use 0 and 9 digits for Ghana, or start with + and the country code."
  return "Your name and phone could not be saved."
}
