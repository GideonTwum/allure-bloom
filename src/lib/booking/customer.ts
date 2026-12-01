import { branchIds, type BranchId } from "@/lib/content"
import { ghanaDate } from "@/lib/admin/ghana-time"

const idempotencyKeyPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const serviceIdPattern = /^[a-z0-9_]{1,64}$/
const professionalIdPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const bookingHorizonDays = 28

export type CustomerCredentials = {
  fullName?: string
  phone?: string
  email?: string
  password?: string
}

export const bookingReturnStorageKey = "allure-booking-return"
export const bookingReturnLifetimeMs = 2 * 60 * 60 * 1000

/**
 * Supabase Authentication must allow {origin}/auth/callback as a redirect URL
 * for both the live HTTPS site and http://localhost:3000.
 * Password recovery also needs the reset-password email template enabled.
 * Local tests must not send that email.
 */
export const passwordRecoveryNotice =
  "If an account exists for that email, a recovery message will be sent. You are not signed in by this request."

const bookingReturnKeys = ["step", "type", "branch", "service"] as const

export function customerCredentialErrors(
  email: string,
  password: string,
  mode: "sign-in" | "create",
): CustomerCredentials {
  const errors: CustomerCredentials = {}
  if (!email) errors.email = "Enter your email address."
  else if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    errors.email = "Enter a valid email address."
  }
  if (!password) errors.password = "Enter your password."
  else if (password.length > 256) errors.password = "Enter your password."
  else if (mode === "create" && password.length < 8) {
    errors.password = "Use at least 8 characters."
  }
  return errors
}

export function normalizeCustomerName(raw: string) {
  const cleaned = raw.trim().replace(/\s+/g, " ")
  const letters = cleaned.match(/\p{L}/gu)
  if (
    cleaned.length < 2 ||
    cleaned.length > 80 ||
    /[\u0000-\u001f\u007f]/.test(cleaned) ||
    !/^\p{L}[\p{L} .'-]*$/u.test(cleaned) ||
    !letters ||
    letters.length < 2
  ) {
    return null
  }
  return cleaned
}

export function normalizeCustomerPhone(raw: string) {
  let phone = raw.trim().replace(/[\s().-]/g, "")
  if (/^00[1-9]\d{7,14}$/.test(phone)) phone = `+${phone.slice(2)}`
  else if (/^0\d{9}$/.test(phone)) phone = `+233${phone.slice(1)}`
  if (!/^\+[1-9]\d{7,14}$/.test(phone)) return null
  return phone
}

export function customerGreeting(fullName: string) {
  const source = normalizeCustomerName(fullName) ?? fullName.trim()
  const first = source.split(/\s+/)[0]
  if (!first || /[\u0000-\u001f\u007f]/.test(first)) return null
  return `Hi ${first}`
}

export function customerAccountErrors(input: {
  fullName?: string
  phone?: string
  email: string
  password: string
  mode: "sign-in" | "create" | "profile"
}): CustomerCredentials {
  const errors = customerCredentialErrors(input.email, input.password, input.mode === "sign-in" ? "sign-in" : "create")
  if (input.mode === "sign-in") {
    delete errors.fullName
    delete errors.phone
    return errors
  }
  if (input.mode === "profile") {
    delete errors.email
    delete errors.password
  }
  if (!normalizeCustomerName(input.fullName ?? "")) errors.fullName = "Enter your full name."
  if (!normalizeCustomerPhone(input.phone ?? "")) {
    errors.phone = "Enter a phone number. Use 0 and 9 digits for Ghana, or start with + and the country code."
  }
  return errors
}

export function customerEmailError(email: string) {
  return customerCredentialErrors(email, "placeholder", "sign-in").email
}

export function passwordRecoveryResult(emailValid: boolean) {
  if (!emailValid) return { ok: false as const, message: "Enter a valid email address." }
  return { ok: true as const, message: passwordRecoveryNotice }
}

export function authCallbackUrl(
  hostHeader: string | null,
  forwardedProto: string | null,
  nextPath: "/auth/recovery" | "/booking",
) {
  const host = hostHeader?.split(",")[0]?.trim() ?? ""
  if (!host || /[\s/\\]/.test(host) || host.includes("@")) return null
  const local = host.startsWith("localhost") || host.startsWith("127.0.0.1")
  const proto = forwardedProto === "http" || forwardedProto === "https" ? forwardedProto : null
  const protocol = proto ?? (local ? "http" : "https")
  if (protocol === "http" && !local) return null
  return `${protocol}://${host}/auth/callback?next=${encodeURIComponent(nextPath)}`
}

export function safeAuthNext(value: string | null) {
  return value === "/booking" ? "/booking" : "/auth/recovery?ready=1"
}

export function safeBookingReturn(value: string | null) {
  if (!value) return "/booking"
  try {
    const url = new URL(value, "https://allure.local")
    if (url.origin !== "https://allure.local" || url.pathname !== "/booking") return "/booking"
    for (const key of url.searchParams.keys()) {
      if (!bookingReturnKeys.some((allowed) => allowed === key)) return "/booking"
    }
    return `${url.pathname}${url.search}`
  } catch {
    return "/booking"
  }
}

export function hasPublicBookingQuery(query: {
  step?: string
  type?: string
  branch?: string
  service?: string
}) {
  return Boolean(query.step || query.type || query.branch || query.service)
}

export function bookingQueryKey(query: {
  step?: string
  type?: string
  branch?: string
  service?: string
}) {
  return [query.step, query.type, query.branch, query.service].map((value) => value ?? "").join("|")
}

/** Public booking choices only. Name, phone, address, and credentials are not stored. */
export function bookingReturnRecord(path: string, savedAt: number) {
  const safe = safeBookingReturn(path)
  if (safe === "/booking" || !Number.isFinite(savedAt)) return null
  return JSON.stringify({ path: safe, savedAt })
}

export function readStoredBookingReturn(raw: string | null, now: number) {
  if (!raw || !Number.isFinite(now)) return "/booking"
  if (raw.startsWith("/")) return safeBookingReturn(raw)
  try {
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== "object" || parsed === null) return "/booking"
    const path = "path" in parsed ? parsed.path : null
    const savedAt = "savedAt" in parsed ? parsed.savedAt : null
    if (typeof path !== "string" || typeof savedAt !== "number" || !Number.isFinite(savedAt)) {
      return "/booking"
    }
    if (savedAt > now || now - savedAt > bookingReturnLifetimeMs) return "/booking"
    return safeBookingReturn(path)
  } catch {
    return "/booking"
  }
}

export function loadBookingReturn(
  stores: ReadonlyArray<{ getItem(key: string): string | null }>,
  now = Date.now(),
) {
  for (const store of stores) {
    const path = readStoredBookingReturn(store.getItem(bookingReturnStorageKey), now)
    if (path !== "/booking") return path
  }
  return "/booking"
}

export function persistBookingReturn(
  path: string,
  stores: ReadonlyArray<{ setItem(key: string, value: string): void }>,
  now = Date.now(),
) {
  const record = bookingReturnRecord(path, now)
  if (!record) return null
  for (const store of stores) store.setItem(bookingReturnStorageKey, record)
  return record
}

export function clearBookingReturn(stores: ReadonlyArray<{ removeItem(key: string): void }>) {
  for (const store of stores) store.removeItem(bookingReturnStorageKey)
}

export function repeatedSubmissionKey(
  previous: { fingerprint: string; key: string } | null,
  fingerprint: string,
  nextKey: string,
) {
  if (previous?.fingerprint === fingerprint && isIdempotencyKey(previous.key)) return previous.key
  return nextKey
}

export function walkInConfirmationGate(input: {
  signedIn: boolean
  profileComplete: boolean
  branchId: string
  serviceId: string
  professionalId: string
  startsAt: string
  idempotencyKey: string
}) {
  if (!input.signedIn) return walkInRefusal("not authorized")
  if (!input.profileComplete) {
    return walkInRefusal("add your name and phone before this visit can be confirmed")
  }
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
  return { ok: true as const }
}

export function isBookingBranch(value: string): value is BranchId {
  return branchIds.some((branchId) => branchId === value)
}

export function isServiceId(value: string) {
  return serviceIdPattern.test(value)
}

export function isProfessionalId(value: string) {
  return professionalIdPattern.test(value)
}

export function isIdempotencyKey(value: string) {
  return idempotencyKeyPattern.test(value)
}

export function upcomingAccraDates(now = new Date(), count = bookingHorizonDays) {
  const first = ghanaDate(now)
  if (!first) return []
  const [year, month, day] = first.split("-").map(Number)
  const dates: string[] = []
  for (let offset = 0; offset < count; offset += 1) {
    const date = ghanaDate(new Date(Date.UTC(year, month - 1, day + offset, 12)))
    if (date) dates.push(date)
  }
  return dates
}

/**
 * Maps a database refusal to the message a customer can act on.
 * Unknown failures stay generic so internal details are not shown.
 */
export function walkInRefusal(databaseMessage: string) {
  const message = databaseMessage.toLowerCase()
  if (message.includes("that time is no longer available")) {
    return {
      ok: false as const,
      conflict: true,
      message: "That time is no longer available. Choose another time.",
    }
  }
  if (message.includes("that professional cannot take this appointment")) {
    return {
      ok: false as const,
      conflict: true,
      message: "That professional cannot take this appointment. Choose another time.",
    }
  }
  if (message.includes("choose a time at least")) {
    return {
      ok: false as const,
      conflict: true,
      message: "Choose a time at least 24 hours ahead.",
    }
  }
  if (message.includes("not bookable")) {
    return {
      ok: false as const,
      conflict: false,
      message: "That treatment is not bookable at this studio.",
    }
  }
  if (message.includes("not authorized")) {
    return {
      ok: false as const,
      conflict: false,
      message: "Sign in before this visit can be confirmed.",
    }
  }
  if (message.includes("add your name and phone")) {
    return {
      ok: false as const,
      conflict: false,
      message: "Add your name and phone before this visit can be confirmed.",
    }
  }
  if (message.includes("does not match the original request")) {
    return {
      ok: false as const,
      conflict: false,
      message: "This page already submitted a different visit. Start again to book another time.",
    }
  }
  return {
    ok: false as const,
    conflict: false,
    message: "The booking could not be confirmed. No appointment was confirmed.",
  }
}
