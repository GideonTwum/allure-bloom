import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { describe, it } from "node:test"
import { fileURLToPath } from "node:url"

import type { CatalogueSnapshot } from "@/lib/catalogue/types"
import { bookableServicesAt } from "@/lib/services/bookable"
import type { ServiceRecord } from "@/lib/services/types"
import {
  bookingReturnLifetimeMs,
  bookingReturnRecord,
  bookingReturnStorageKey,
  loadBookingReturn,
  persistBookingReturn,
  readStoredBookingReturn,
  repeatedSubmissionKey,
  walkInConfirmationGate,
} from "@/lib/booking/customer"
import { slotsBeyondLeadTime } from "@/lib/booking/dependencies"
import {
  blockerFor,
  clampStep,
  qualifiedProfessionals,
  retreat,
  stepsFor,
  type BookingSession,
} from "@/lib/booking/flow"
import type { BookingDraft, ProfessionalRecord, TimeSlot } from "@/lib/booking/types"

const migrations = fileURLToPath(new URL("../../../supabase/migrations/", import.meta.url))
const key = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
const now = new Date("2026-11-16T12:00:00.000Z")

function sql(filename: string) {
  return readFileSync(`${migrations}${filename}`, "utf8").replace(/--.*$/gm, "")
}

function service(overrides: Partial<ServiceRecord> = {}): ServiceRecord {
  return {
    id: "svc_mink_lash_extensions",
    slug: "mink-lash-extensions",
    name: "Mink lash extensions",
    description: "A listed treatment.",
    category: "lashes",
    serviceType: "treatment",
    priceGhs: null,
    durationMinutes: null,
    imageUrl: null,
    branchIds: [],
    isActive: true,
    isBookable: false,
    verificationStatus: "studio_confirmed",
    sourceUrl: "",
    lastVerifiedAt: "2026-11-16",
    ...overrides,
  }
}

const menu: CatalogueSnapshot = {
  studios: [
    { id: "accra", name: "Accra", area: "Accra", phoneDisplay: null, phoneE164: null, mapQuery: null },
    { id: "kumasi", name: "Kumasi", area: "Kumasi", phoneDisplay: null, phoneE164: null, mapQuery: null },
  ],
  services: [
    service(),
    service({
      id: "svc_facials",
      slug: "facials",
      name: "Facials",
      category: "spa",
      verificationStatus: "publicly_advertised",
    }),
    service({ id: "svc_pedicures", slug: "pedicures", name: "Pedicures", category: "nails", isActive: false }),
  ],
  offerings: [
    {
      branchId: "accra",
      serviceId: "svc_mink_lash_extensions",
      priceGhs: 200,
      durationMinutes: 60,
      bufferMinutes: 15,
      isActive: true,
      isBookable: true,
    },
    {
      branchId: "kumasi",
      serviceId: "svc_mink_lash_extensions",
      priceGhs: 180,
      durationMinutes: 75,
      bufferMinutes: 15,
      isActive: true,
      isBookable: false,
    },
    {
      branchId: "accra",
      serviceId: "svc_facials",
      priceGhs: 150,
      durationMinutes: 45,
      bufferMinutes: 0,
      isActive: true,
      isBookable: true,
    },
    {
      branchId: "accra",
      serviceId: "svc_pedicures",
      priceGhs: 80,
      durationMinutes: 45,
      bufferMinutes: 0,
      isActive: false,
      isBookable: true,
    },
  ],
}

const ama: ProfessionalRecord = {
  id: key,
  name: "Ama",
  branchIds: ["accra"],
  serviceIds: ["svc_mink_lash_extensions"],
}
const kofi: ProfessionalRecord = {
  id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  name: "Kofi",
  branchIds: ["kumasi"],
  serviceIds: ["svc_mink_lash_extensions"],
}

function draft(overrides: Partial<BookingDraft> = {}): BookingDraft {
  return {
    visitType: "walk-in",
    branchId: "accra",
    location: { address: "", landmark: "", ghanaPostGps: "", notes: "" },
    serviceId: "svc_mink_lash_extensions",
    professionalId: "anyone",
    date: "2026-11-20",
    time: "10:00",
    startIso: "2026-11-20T10:00:00.000Z",
    ...overrides,
  }
}

function session(overrides: Partial<BookingSession> = {}): BookingSession {
  return {
    signedIn: true,
    profileComplete: true,
    professionals: [ama, kofi],
    slots: [slot("2026-11-20T10:00:00.000Z")],
    schedule: "ready",
    ...overrides,
  }
}

function slot(startIso: string): TimeSlot {
  return { id: startIso, startIso, label: "10:00", professionalId: "anyone" }
}

describe("customer walk-in journey", () => {
  it("keeps the walk-in order and stops an incomplete selection before review", () => {
    assert.deepEqual(stepsFor("walk-in"), [
      "type",
      "branch",
      "service",
      "professional",
      "schedule",
      "account",
      "review",
    ])
    const incomplete = draft({ serviceId: null, professionalId: null, date: null, time: null, startIso: null })
    assert.equal(clampStep("review", incomplete, menu, session()), "service")
    assert.equal(blockerFor("service", incomplete, menu, session()), "Choose a treatment offered at this studio.")
    const ready = draft()
    assert.equal(blockerFor("review", ready, menu, session()), null)
    assert.equal(retreat(ready, "review", menu, session()), "account")
    assert.equal(ready.serviceId, "svc_mink_lash_extensions")
  })

  it("shows only the selected studio's active listed confirmed bookable offering", () => {
    const accra = bookableServicesAt(menu, "accra")
    assert.deepEqual(accra.map((item) => item.id), ["svc_mink_lash_extensions"])
    assert.equal(accra[0]?.priceGhs, 200)
    assert.equal(accra[0]?.durationMinutes, 60)
    assert.deepEqual(bookableServicesAt(menu, "kumasi"), [])
    const withoutStudio = draft({ branchId: null, serviceId: null })
    assert.equal(blockerFor("service", withoutStudio, menu, session()), "Choose a studio first.")
  })

  it("keeps a professional only when that person is qualified at the studio", () => {
    assert.deepEqual(
      qualifiedProfessionals([ama, kofi], "accra", "svc_mink_lash_extensions").map((person) => person.id),
      [key],
    )
    assert.deepEqual(qualifiedProfessionals([ama], "accra", "svc_facials"), [])
    assert.deepEqual(qualifiedProfessionals([kofi], "accra", "svc_mink_lash_extensions"), [])
    const named = draft({ professionalId: key })
    assert.equal(blockerFor("professional", named, menu, session()), null)
    const otherStudio = draft({ professionalId: kofi.id })
    assert.match(
      blockerFor("professional", otherStudio, menu, session()) ?? "",
      /Anyone Available/,
    )
  })

  it("drops a slot inside the 24-hour notice window", () => {
    const open = slot("2026-11-20T10:00:00.000Z")
    const soon = slot("2026-11-16T18:00:00.000Z")
    const kept = slotsBeyondLeadTime([soon, open], now)
    assert.deepEqual(kept.map((item) => item.startIso), [open.startIso])
    const stale = draft({ startIso: soon.startIso })
    assert.equal(
      blockerFor("schedule", stale, menu, session({ slots: [open] })),
      "That time is not available.",
    )
  })

  it("requires a signed-in profile before a confirmation request is accepted", () => {
    const input = {
      signedIn: true,
      profileComplete: true,
      branchId: "accra",
      serviceId: "svc_mink_lash_extensions",
      professionalId: "anyone",
      startsAt: "2026-11-20T10:00:00.000Z",
      idempotencyKey: key,
    }
    assert.equal(walkInConfirmationGate(input).ok, true)
    assert.match(walkInConfirmationGate({ ...input, signedIn: false }).message ?? "", /Sign in/)
    assert.match(walkInConfirmationGate({ ...input, profileComplete: false }).message ?? "", /name and phone/)
    assert.equal(walkInConfirmationGate({ ...input, branchId: "tamale" }).ok, false)
    assert.equal(walkInConfirmationGate({ ...input, professionalId: "not-a-person" }).ok, false)
  })

  it("reuses one submission key and replaces it when the visit changes", () => {
    const first = { fingerprint: "accra|svc|anyone|one", key }
    assert.equal(repeatedSubmissionKey(first, first.fingerprint, "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"), key)
    assert.equal(
      repeatedSubmissionKey(first, "accra|svc|anyone|two", "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"),
      "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    )
    assert.equal(repeatedSubmissionKey({ fingerprint: first.fingerprint, key: "again" }, first.fingerprint, key), key)
  })

  it("restores the public booking path after authentication and drops secrets", () => {
    const savedAt = now.getTime()
    const path = "/booking?step=account&type=walk-in&branch=accra&service=mink-lash-extensions&password=secret"
    const record = bookingReturnRecord(path, savedAt)
    assert.equal(record, null)
    const memory = new Map<string, string>()
    const store = {
      getItem: (name: string) => memory.get(name) ?? null,
      setItem: (name: string, value: string) => memory.set(name, value),
    }
    persistBookingReturn(path, [store], savedAt)
    assert.equal(
      loadBookingReturn([store], savedAt + 1000),
      "/booking",
    )
    const safe = "/booking?step=service&type=walk-in&branch=accra&service=mink-lash-extensions"
    persistBookingReturn(safe, [store], savedAt)
    assert.equal(loadBookingReturn([store], savedAt + 1000), safe)
    assert.equal(loadBookingReturn([store], savedAt + bookingReturnLifetimeMs + 1), "/booking")
    assert.equal(readStoredBookingReturn("https://evil.example/booking", savedAt), "/booking")
    assert.equal(memory.has(bookingReturnStorageKey), true)
  })

  it("limits customer history to the signed-in customer and confirms a walk-in once", () => {
    const history = sql("20261111151305_walk_in_booking_confirmation.sql")
    const listStart = history.indexOf("function public.list_customer_appointments")
    const list = history.slice(listStart, history.indexOf("comment on function public.list_customer_appointments"))
    assert.match(list, /private\.require_booking_customer\(\)/)
    assert.match(list, /appointment\.customer_id = actor/)
    assert.doesNotMatch(list, /target_customer|customer_email/)
    const readStart = history.indexOf("function public.read_customer_appointment")
    const read = history.slice(readStart, listStart)
    assert.match(read, /appointment\.customer_id = actor/)

    const confirmation = sql("20261112081500_customer_profiles.sql")
    const confirmStart = confirmation.indexOf("function public.confirm_walk_in_booking")
    const confirm = confirmation.slice(confirmStart, confirmation.indexOf("comment on function public.confirm_walk_in_booking"))
    assert.match(confirm, /private\.lock_professional_writes\(\)/)
    assert.match(confirm, /private\.require_customer_profile\(actor\)/)
    assert.match(confirm, /idempotency_key/)
    assert.match(confirm, /for update/)
    assert.doesNotMatch(confirm, /paystack|payment provider/i)

    const slots = sql("20261111135940_shared_booking_foundation.sql")
    const slotStart = slots.indexOf("function public.list_public_booking_slots")
    const slotBody = slots.slice(slotStart, slots.indexOf("comment on function public.list_public_booking_slots"))
    assert.match(slotBody, /lead_time_hours/)
    assert.match(slotBody, /appointment_occupancy/)
    assert.match(slotBody, /professional_day_availability/)
    const candidates = slots.slice(slots.indexOf("function private.booking_candidates"), slotStart)
    assert.match(candidates, /person\.is_listed/)
    assert.match(candidates, /professional_service_qualifications/)
  })
})
