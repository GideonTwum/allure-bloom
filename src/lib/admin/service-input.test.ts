import assert from "node:assert/strict"
import { describe, it } from "node:test"

import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

import {
  canEditCatalogue,
  canEditOffering,
  confirmServiceDecision,
  confirmationBlocker,
  filterAdminServices,
  serviceIdForName,
  validateOffering,
  validateServiceDraft,
} from "./service-input.ts"

const services = [
  { id: "svc_mink_lash_extensions", slug: "mink-lash-extensions", name: "Mink lash extensions", category: "lashes", isListed: true },
  { id: "svc_pedicures", slug: "pedicures", name: "Pedicures", category: "nails", isListed: false },
]

describe("service identity", () => {
  it("keeps the existing id and slug shape", () => {
    assert.deepEqual(serviceIdForName("Mink lash extensions"), {
      id: "svc_mink_lash_extensions",
      slug: "mink-lash-extensions",
    })
  })
})

describe("validateServiceDraft", () => {
  it("accepts a new catalogue draft without a price", () => {
    const result = validateServiceDraft({
      name: "Brow lamination",
      description: "A studio treatment.",
      category: "brows",
      serviceType: "treatment",
      imageUrl: "",
      listed: false,
    })
    assert.equal(result.ok, true)
    if (!result.ok) return
    assert.equal(result.value.imageUrl, null)
    assert.equal(result.value.listed, false)
  })

  it("rejects a duplicate-prone blank name and a bad image", () => {
    const result = validateServiceDraft({
      name: " ",
      description: "",
      category: "unknown",
      serviceType: "package",
      imageUrl: "javascript:alert(1)",
      listed: true,
    })
    assert.equal(result.ok, false)
    if (result.ok) return
    assert.equal(result.fieldErrors.name, "Enter a service name.")
    assert.equal(result.fieldErrors.imageUrl, "Enter a site image path or https address.")
  })
})

describe("validateOffering", () => {
  it("keeps unknown prices and durations unset", () => {
    const result = validateOffering({
      price: "",
      duration: " ",
      buffer: "",
      active: false,
      bookable: false,
      verificationStatus: "publicly_advertised",
      listed: false,
    })
    assert.equal(result.ok, true)
    if (!result.ok) return
    assert.equal(result.value.priceGhs, null)
    assert.equal(result.value.durationMinutes, null)
    assert.equal(result.value.bufferMinutes, 0)
  })

  it("rejects zero and incomplete bookable offerings", () => {
    const zero = validateOffering({
      price: "0",
      duration: "45",
      buffer: "0",
      active: true,
      bookable: false,
      verificationStatus: "studio_confirmed",
      listed: true,
    })
    assert.equal(zero.ok, false)

    const incomplete = validateOffering({
      price: "",
      duration: "45",
      buffer: "10",
      active: true,
      bookable: true,
      verificationStatus: "studio_confirmed",
      listed: true,
    })
    assert.equal(incomplete.ok, false)
    if (incomplete.ok) return
    assert.match(incomplete.fieldErrors.active ?? "", /price and duration/)

    const unconfirmed = validateOffering({
      price: "180",
      duration: "90",
      buffer: "0",
      active: true,
      bookable: true,
      verificationStatus: "publicly_advertised",
      listed: true,
    })
    assert.equal(unconfirmed.ok, false)
    if (unconfirmed.ok) return
    assert.match(unconfirmed.fieldErrors.bookable ?? "", /studio confirms/)

    const unlisted = validateOffering({
      price: "180",
      duration: "90",
      buffer: "0",
      active: true,
      bookable: true,
      verificationStatus: "studio_confirmed",
      listed: false,
    })
    assert.equal(unlisted.ok, false)
    if (unlisted.ok) return
    assert.match(unlisted.fieldErrors.bookable ?? "", /unlisted/)
  })

  it("accepts an active priced offering that is not bookable", () => {
    const result = validateOffering({
      price: "180",
      duration: "90",
      buffer: "15",
      active: true,
      bookable: false,
      verificationStatus: "publicly_advertised",
      listed: true,
    })
    assert.equal(result.ok, true)
    if (!result.ok) return
    assert.equal(result.value.priceGhs, 180)
    assert.equal(result.value.isBookable, false)
  })
})

const readyTreatment = {
  name: "Mink lash extensions",
  description: "A publicly advertised lash treatment.",
  category: "lashes",
  serviceType: "treatment",
  verificationStatus: "publicly_advertised" as const,
}

describe("service confirmation", () => {
  it("confirms a complete treatment for an owner", () => {
    const result = confirmServiceDecision({ role: "owner", service: readyTreatment })
    assert.deepEqual(result, { ok: true, verificationStatus: "studio_confirmed", repeated: false })
  })

  it("refuses a manager and any requested studio", () => {
    const result = confirmServiceDecision({ role: "manager", service: readyTreatment })
    assert.equal(result.ok, false)
    if (result.ok) return
    assert.equal(result.error, "You cannot confirm a treatment.")
    assert.equal(confirmServiceDecision({ role: "customer", service: readyTreatment }).ok, false)
  })

  it("refuses a treatment with missing or invalid details", () => {
    const missing = confirmServiceDecision({
      role: "owner",
      service: { ...readyTreatment, description: " " },
    })
    assert.equal(missing.ok, false)
    if (missing.ok) return
    assert.equal(missing.error, "Enter a service description.")

    const invalid = confirmationBlocker({
      ...readyTreatment,
      category: "packages",
      serviceType: "package",
    })
    assert.equal(invalid, "Choose a service category.")
  })

  it("moves an advertised treatment to confirmed and accepts the same request again", () => {
    const first = confirmServiceDecision({ role: "owner", service: readyTreatment })
    assert.equal(first.ok, true)
    if (!first.ok) return
    const second = confirmServiceDecision({
      role: "owner",
      service: { ...readyTreatment, verificationStatus: first.verificationStatus },
    })
    assert.deepEqual(second, { ok: true, verificationStatus: "studio_confirmed", repeated: true })
  })

  it("leaves an incomplete offering unbookable after confirmation", () => {
    const confirmed = confirmServiceDecision({ role: "owner", service: readyTreatment })
    assert.equal(confirmed.ok, true)
    if (!confirmed.ok) return
    const offering = validateOffering({
      price: "",
      duration: "",
      buffer: "",
      active: false,
      bookable: false,
      verificationStatus: confirmed.verificationStatus,
      listed: true,
    })
    assert.equal(offering.ok, true)
    if (!offering.ok) return
    assert.equal(offering.value.isBookable, false)
    assert.equal(offering.value.priceGhs, null)
  })

  it("allows booking only after confirmation and a complete offering", () => {
    const confirmed = confirmServiceDecision({ role: "owner", service: { ...readyTreatment, verificationStatus: "studio_confirmed" } })
    assert.equal(confirmed.ok, true)
    if (!confirmed.ok) return
    const bookable = validateOffering({
      price: "180",
      duration: "90",
      buffer: "15",
      active: true,
      bookable: true,
      verificationStatus: confirmed.verificationStatus,
      listed: true,
    })
    assert.equal(bookable.ok, true)
    if (!bookable.ok) return
    assert.equal(bookable.value.isBookable, true)

    const pricedButUnconfirmed = validateOffering({
      price: "180",
      duration: "90",
      buffer: "15",
      active: true,
      bookable: true,
      verificationStatus: "publicly_advertised",
      listed: true,
    })
    assert.equal(pricedButUnconfirmed.ok, false)
  })

  it("keeps confirmation off studio offerings in the migration", () => {
    const sql = readFileSync(
      fileURLToPath(new URL("../../../supabase/migrations/20261116100000_service_confirmation.sql", import.meta.url)),
      "utf8",
    )
    const body = sql.replace(/--.*$/gm, "")
    assert.match(body, /admin_confirm_service\(target_service text\)/)
    assert.match(body, /private\.require_active_owner\(\)/)
    assert.match(body, /verification_status = 'studio_confirmed'/)
    assert.doesNotMatch(body, /branch_services|is_bookable/)
    assert.match(body, /grant execute on function public\.admin_confirm_service\(text\) to authenticated/)
  })
})

describe("authorization helpers", () => {
  it("lets only an owner edit the catalogue", () => {
    assert.equal(canEditCatalogue("owner"), true)
    assert.equal(canEditCatalogue("manager"), false)
  })

  it("limits a manager to an assigned studio", () => {
    assert.equal(canEditOffering(["accra"], "accra"), true)
    assert.equal(canEditOffering(["accra"], "kumasi"), false)
    assert.equal(canEditOffering(["kumasi"], "kumasi"), true)
  })
})

describe("filterAdminServices", () => {
  it("filters by search, category, and listing", () => {
    assert.equal(filterAdminServices(services, { search: "mink", category: "all", listing: "all" }).length, 1)
    assert.equal(filterAdminServices(services, { search: "", category: "nails", listing: "unlisted" }).length, 1)
    assert.equal(filterAdminServices(services, { search: "", category: "lashes", listing: "unlisted" }).length, 0)
  })
})
