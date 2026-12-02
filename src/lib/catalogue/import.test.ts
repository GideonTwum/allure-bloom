import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { describe, it } from "node:test"
import { fileURLToPath } from "node:url"

import { offeringTemplateCsv, professionalTemplateCsv, reviewCatalogueImport } from "@/lib/catalogue/import"
import { seededServices } from "@/lib/catalogue/services"

const offeringsPath = fileURLToPath(new URL("../../../catalogue/offerings-template.csv", import.meta.url))
const professionalsPath = fileURLToPath(new URL("../../../catalogue/professionals-template.csv", import.meta.url))

describe("catalogue import", () => {
  it("accepts the blank management template without storing a row", () => {
    const review = reviewCatalogueImport({
      offeringsCsv: readFileSync(offeringsPath, "utf8"),
      professionalsCsv: readFileSync(professionalsPath, "utf8"),
    })
    assert.equal(review.ok, true)
    assert.equal(review.writes.length, 0)
    assert.equal(review.unchanged, seededServices.length * 2)
    assert.equal(review.touchesAppointmentSnapshots, false)
  })

  it("keeps the template aligned with the seeded identifiers", () => {
    const normalizeEol = (value: string) => value.replace(/\r\n/g, "\n").replace(/\r/g, "\n")
    assert.equal(normalizeEol(readFileSync(offeringsPath, "utf8")), offeringTemplateCsv())
    assert.equal(normalizeEol(readFileSync(professionalsPath, "utf8")), professionalTemplateCsv())
  })

  it("stores a confirmed price without making it bookable", () => {
    const review = reviewCatalogueImport({
      offeringsCsv: row({
        price_ghs: "200",
        duration_minutes: "60",
        buffer_minutes: "15",
        offering_active: "yes",
      }),
      professionalsCsv: professionalTemplateCsv(),
      services: confirmed(),
    })
    assert.equal(review.ok, true)
    assert.equal(review.writes.length, 1)
    assert.equal(review.writes[0]?.isBookable, false)
    assert.equal(review.touchesAppointmentSnapshots, false)
  })

  it("rejects a bookable row that the studio has not confirmed", () => {
    const review = reviewCatalogueImport({
      offeringsCsv: row({ offering_bookable: "yes", offering_active: "yes", price_ghs: "200", duration_minutes: "60" }),
      professionalsCsv: professionalTemplateCsv(),
    })
    assert.equal(review.ok, false)
    assert.equal(review.writes.length, 0)
    assert.match(review.errors[0]?.message ?? "", /studio confirms/)
  })

  it("rejects an invalid price, an unknown studio, and a duplicate", () => {
    const review = reviewCatalogueImport({
      offeringsCsv: [
        header(),
        data({ price_ghs: "0" }),
        data({ studio: "tamale", price_ghs: "20", duration_minutes: "30" }),
        data({ price_ghs: "20", duration_minutes: "30" }),
        data({ price_ghs: "21", duration_minutes: "30" }),
      ].join("\n"),
      professionalsCsv: professionalTemplateCsv(),
    })
    assert.equal(review.ok, false)
    assert.equal(review.writes.length, 0)
    assert.ok(review.errors.some((item) => item.field === "price_ghs"))
    assert.ok(review.errors.some((item) => item.field === "studio"))
    assert.ok(review.errors.some((item) => item.message === "Duplicate service and studio row."))
  })

  it("rejects a person assigned to both studios", () => {
    const review = reviewCatalogueImport({
      offeringsCsv: offeringTemplateCsv(),
      professionalsCsv: [
        "professional_id,studio,service_id,qualified,active,listed",
        "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa,accra,svc_mink_lash_extensions,yes,yes,yes",
        "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa,kumasi,svc_pedicures,yes,yes,yes",
      ].join("\n"),
    })
    assert.equal(review.ok, false)
    assert.match(review.errors.map((item) => item.message).join(" "), /one active studio/)
  })
})

function header() {
  return "service_id,service_name,category,service_type,studio,price_ghs,duration_minutes,buffer_minutes,offering_active,offering_bookable,verification_status,listed"
}

function data(overrides: Record<string, string>) {
  const cells: Record<string, string> = {
    service_id: "svc_mink_lash_extensions",
    service_name: "Mink lash extensions",
    category: "lashes",
    service_type: "treatment",
    studio: "accra",
    price_ghs: "",
    duration_minutes: "",
    buffer_minutes: "",
    offering_active: "",
    offering_bookable: "",
    verification_status: "publicly_advertised",
    listed: "yes",
    ...overrides,
  }
  return header().split(",").map((name) => cells[name] ?? "").join(",")
}

function row(overrides: Record<string, string>) {
  return [header(), data(overrides)].join("\n")
}

function confirmed() {
  return seededServices.map((service) =>
    service.id === "svc_mink_lash_extensions"
      ? { ...service, verificationStatus: "studio_confirmed" as const }
      : service,
  )
}
