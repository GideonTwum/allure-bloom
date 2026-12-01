import { seededServices, seededStudios, type SeededService, type SeededStudio } from "@/lib/catalogue/services"

const offeringHeaders = [
  "service_id",
  "service_name",
  "category",
  "service_type",
  "studio",
  "price_ghs",
  "duration_minutes",
  "buffer_minutes",
  "offering_active",
  "offering_bookable",
  "verification_status",
  "listed",
] as const

const professionalHeaders = [
  "professional_id",
  "studio",
  "service_id",
  "qualified",
  "active",
  "listed",
] as const

export type CatalogueIssue = {
  sheet: "offerings" | "professionals"
  row: number
  field: string
  message: string
}

export type CatalogueWrite = {
  serviceId: string
  studio: SeededStudio
  priceGhs: number | null
  durationMinutes: number | null
  bufferMinutes: number
  isActive: boolean
  isBookable: boolean
}

export type CatalogueReview = {
  ok: boolean
  writes: CatalogueWrite[]
  errors: CatalogueIssue[]
  warnings: CatalogueIssue[]
  unchanged: number
  /** Appointment snapshots are historical and are never part of a catalogue import. */
  touchesAppointmentSnapshots: false
}

export function parseCsv(source: string) {
  const rows: string[][] = []
  let row: string[] = []
  let field = ""
  let quoted = false
  const text = source.replace(/^\uFEFF/, "")
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
    if (quoted) {
      if (char === '"') {
        if (text[index + 1] === '"') {
          field += '"'
          index += 1
        } else {
          quoted = false
        }
      } else {
        field += char
      }
      continue
    }
    if (char === '"') {
      quoted = true
    } else if (char === ",") {
      row.push(field)
      field = ""
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && text[index + 1] === "\n") index += 1
      row.push(field)
      field = ""
      if (row.some((cell) => cell.trim() !== "")) rows.push(row)
      row = []
    } else {
      field += char
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field)
    if (row.some((cell) => cell.trim() !== "")) rows.push(row)
  }
  return rows
}

export function offeringTemplateCsv(services: SeededService[] = seededServices) {
  const lines = [
    "# Management template. Leave price, duration, buffer, active, and bookable blank until the studio confirms them. Accra and Kumasi may differ. This file does not make a treatment bookable.",
    offeringHeaders.join(","),
  ]
  for (const service of services) {
    for (const studio of seededStudios) {
      lines.push(
        [
          service.id,
          service.name,
          service.category,
          service.serviceType,
          studio,
          "",
          "",
          "",
          "",
          "",
          service.verificationStatus,
          service.listed ? "yes" : "no",
        ].join(","),
      )
    }
  }
  return `${lines.join("\n")}\n`
}

export function professionalTemplateCsv() {
  return [
    "# Enter an existing professional id only. This sheet does not create staff. One person has one active studio. Leave the rows empty until management has real staff records.",
    professionalHeaders.join(","),
    "",
  ].join("\n")
}

export function reviewCatalogueImport(input: {
  offeringsCsv: string
  professionalsCsv: string
  services?: SeededService[]
}): CatalogueReview {
  const services = input.services ?? seededServices
  const errors: CatalogueIssue[] = []
  const warnings: CatalogueIssue[] = []
  const writes: CatalogueWrite[] = []
  let unchanged = 0

  const offeringRows = sheetRows(input.offeringsCsv, "offerings", offeringHeaders, errors)
  const professionalRows = sheetRows(input.professionalsCsv, "professionals", professionalHeaders, errors)
  const professionals = reviewedProfessionals(professionalRows, services, errors)
  const offeringCounts = new Map<string, number>()
  for (const entry of offeringRows) {
    const key = `${entry.cells.service_id}|${entry.cells.studio}`
    offeringCounts.set(key, (offeringCounts.get(key) ?? 0) + 1)
  }

  for (const entry of offeringRows) {
    const cells = entry.cells
    const service = services.find((item) => item.id === cells.service_id)
    if (!service) {
      errors.push(issue("offerings", entry.row, "service_id", "Unknown service identifier."))
    } else if (cells.service_name && cells.service_name !== service.name) {
      errors.push(issue("offerings", entry.row, "service_name", "The service name does not match the existing identifier."))
    }
    if (cells.category && service && cells.category !== service.category) {
      errors.push(issue("offerings", entry.row, "category", "The category does not match the existing service."))
    }
    if (cells.service_type && service && cells.service_type !== service.serviceType) {
      errors.push(issue("offerings", entry.row, "service_type", "The service type does not match the existing service."))
    }
    const studio = studioOf(cells.studio)
    if (!studio) errors.push(issue("offerings", entry.row, "studio", "Unknown studio identifier."))
    if ((offeringCounts.get(`${cells.service_id}|${cells.studio}`) ?? 0) > 1) {
      errors.push(issue("offerings", entry.row, "service_id", "Duplicate service and studio row."))
    }

    const price = whole(cells.price_ghs, 1, 100000)
    const duration = whole(cells.duration_minutes, 1, 480)
    const buffer = whole(cells.buffer_minutes === "" ? "0" : cells.buffer_minutes, 0, 180)
    const active = yesNo(cells.offering_active, true)
    const bookable = yesNo(cells.offering_bookable, true)
    if (!price.ok) errors.push(issue("offerings", entry.row, "price_ghs", "A price must be a whole number of cedis from 1 to 100000, or blank."))
    if (!duration.ok) errors.push(issue("offerings", entry.row, "duration_minutes", "Duration must be a whole number of minutes from 1 to 480, or blank."))
    if (!buffer.ok) errors.push(issue("offerings", entry.row, "buffer_minutes", "Buffer time must be a whole number of minutes from 0 to 180, or blank."))
    if (!active.ok) errors.push(issue("offerings", entry.row, "offering_active", "Use yes, no, or leave active blank."))
    if (!bookable.ok) errors.push(issue("offerings", entry.row, "offering_bookable", "Use yes, no, or leave bookable blank."))
    if (cells.verification_status && cells.verification_status !== "publicly_advertised" && cells.verification_status !== "studio_confirmed") {
      errors.push(issue("offerings", entry.row, "verification_status", "Verification must be publicly_advertised or studio_confirmed."))
    }
    if (cells.verification_status === "studio_confirmed" && service?.verificationStatus !== "studio_confirmed") {
      errors.push(issue("offerings", entry.row, "verification_status", "This import does not mark a treatment studio confirmed."))
    }
    if (cells.listed && cells.listed !== "yes" && cells.listed !== "no") {
      errors.push(issue("offerings", entry.row, "listed", "Use yes or no for listed."))
    }
    if (service && cells.listed === "no" && service.listed) {
      errors.push(issue("offerings", entry.row, "listed", "This import does not change whether a treatment is listed."))
    }
    if (service && cells.listed === "yes" && !service.listed) {
      errors.push(issue("offerings", entry.row, "listed", "This import does not change whether a treatment is listed."))
    }

    const filled = cells.price_ghs !== "" || cells.duration_minutes !== "" || cells.buffer_minutes !== "" || cells.offering_active !== "" || cells.offering_bookable !== ""
    if (!filled) {
      unchanged += 1
      continue
    }
    const rowErrors = errors.some((item) => item.sheet === "offerings" && item.row === entry.row)
    if (rowErrors || !service || !studio || !price.ok || !duration.ok || !buffer.ok || !active.ok || !bookable.ok) continue

    if (active.value && (price.value === null || duration.value === null)) {
      errors.push(issue("offerings", entry.row, "offering_active", "An offering needs a price and duration before it can be active."))
      continue
    }
    if (bookable.value && !active.value) {
      errors.push(issue("offerings", entry.row, "offering_bookable", "An offering must be active before it can be bookable."))
      continue
    }
    if (bookable.value && (price.value === null || duration.value === null || service.verificationStatus !== "studio_confirmed" || !service.listed)) {
      errors.push(issue("offerings", entry.row, "offering_bookable", "A treatment cannot be bookable until the studio confirms it."))
      continue
    }
    const isBookable = bookable.value === true
    if (!isBookable) {
      warnings.push(issue("offerings", entry.row, "offering_bookable", "This row can be stored and will stay unavailable for booking."))
    } else if (!professionals.some((person) => person.studio === studio && person.serviceId === service.id && person.qualified && person.active && person.listed)) {
      warnings.push(issue("offerings", entry.row, "offering_bookable", "No active listed professional on this sheet is qualified at this studio."))
    }
    writes.push({
      serviceId: service.id,
      studio,
      priceGhs: price.value,
      durationMinutes: duration.value,
      bufferMinutes: buffer.value ?? 0,
      isActive: active.value === true,
      isBookable,
    })
  }

  return {
    ok: errors.length === 0,
    writes,
    errors,
    warnings,
    unchanged,
    touchesAppointmentSnapshots: false,
  }
}

export function formatCatalogueReview(review: CatalogueReview) {
  const lines = [
    review.ok ? "Catalogue dry run accepted." : "Catalogue dry run rejected.",
    `Unchanged rows: ${review.unchanged}`,
    `Offering rows that would be stored: ${review.writes.length}`,
    `Bookable rows: ${review.writes.filter((row) => row.isBookable).length}`,
    "Appointment snapshots: unchanged",
  ]
  for (const item of review.errors) lines.push(`Error ${item.sheet} row ${item.row} ${item.field}: ${item.message}`)
  for (const item of review.warnings) lines.push(`Warning ${item.sheet} row ${item.row} ${item.field}: ${item.message}`)
  return lines.join("\n")
}

type SheetRow = { row: number; cells: Record<string, string> }

function sheetRows(source: string, sheet: CatalogueIssue["sheet"], headers: readonly string[], errors: CatalogueIssue[]) {
  const parsed = parseCsv(source)
  let comments = 0
  let header: string[] | null = null
  const data: string[][] = []
  for (const row of parsed) {
    if (!header) {
      if (row[0]?.trim().startsWith("#")) {
        comments += 1
        continue
      }
      header = row.map((cell) => cell.trim())
      continue
    }
    data.push(row)
  }
  if (!header) {
    errors.push(issue(sheet, 1, "header", "The header row is missing."))
    return []
  }
  const missing = headers.filter((name) => !header.includes(name))
  const unknown = header.filter((name) => !(headers as readonly string[]).includes(name))
  if (missing.length > 0) errors.push(issue(sheet, comments + 1, "header", `Missing column ${missing[0]}.`))
  if (unknown.length > 0) errors.push(issue(sheet, comments + 1, "header", `Unknown column ${unknown[0]}.`))
  if (missing.length > 0 || unknown.length > 0) return []
  return data.map((row, index) => {
    const cells: Record<string, string> = {}
    headers.forEach((name) => {
      cells[name] = (row[header.indexOf(name)] ?? "").trim()
    })
    return { row: comments + index + 2, cells }
  })
}

function reviewedProfessionals(rows: SheetRow[], services: SeededService[], errors: CatalogueIssue[]) {
  const people = new Map<string, SeededStudio>()
  const seen = new Set<string>()
  const accepted: { id: string; studio: SeededStudio; serviceId: string; qualified: boolean; active: boolean; listed: boolean }[] = []
  for (const entry of rows) {
    const cells = entry.cells
    if (!cells.professional_id) {
      errors.push(issue("professionals", entry.row, "professional_id", "A professional identifier is required."))
      continue
    }
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(cells.professional_id)) {
      errors.push(issue("professionals", entry.row, "professional_id", "Unknown professional identifier."))
    }
    const studio = studioOf(cells.studio)
    if (!studio) errors.push(issue("professionals", entry.row, "studio", "Unknown studio identifier."))
    const service = services.find((item) => item.id === cells.service_id)
    if (!service) errors.push(issue("professionals", entry.row, "service_id", "Unknown service identifier."))
    const qualified = yesNo(cells.qualified, false)
    const active = yesNo(cells.active, false)
    const listed = yesNo(cells.listed, false)
    if (!qualified.ok) errors.push(issue("professionals", entry.row, "qualified", "Use yes or no for qualified."))
    if (!active.ok) errors.push(issue("professionals", entry.row, "active", "Use yes or no for active."))
    if (!listed.ok) errors.push(issue("professionals", entry.row, "listed", "Use yes or no for listed."))
    const pair = `${cells.professional_id}|${cells.service_id}`
    if (seen.has(pair)) errors.push(issue("professionals", entry.row, "professional_id", "Duplicate professional and service row."))
    seen.add(pair)
    if (studio) {
      const assigned = people.get(cells.professional_id)
      if (assigned && assigned !== studio) {
        errors.push(issue("professionals", entry.row, "studio", "A professional has one active studio."))
      } else {
        people.set(cells.professional_id, studio)
      }
    }
    if (listed.ok && listed.value && active.ok && !active.value) {
      errors.push(issue("professionals", entry.row, "listed", "A listed professional must be active."))
    }
    const rowErrors = errors.some((item) => item.sheet === "professionals" && item.row === entry.row)
    if (rowErrors || !studio || !service || !qualified.ok || !active.ok || !listed.ok) continue
    accepted.push({
      id: cells.professional_id,
      studio,
      serviceId: service.id,
      qualified: qualified.value === true,
      active: active.value === true,
      listed: listed.value === true,
    })
  }
  return accepted
}

function studioOf(value: string): SeededStudio | null {
  return seededStudios.find((studio) => studio === value) ?? null
}

function whole(value: string, minimum: number, maximum: number): { ok: true; value: number | null } | { ok: false } {
  if (!value) return { ok: true, value: null }
  if (!/^(0|[1-9]\d*)$/.test(value)) return { ok: false }
  const parsed = Number(value)
  if (parsed < minimum || parsed > maximum) return { ok: false }
  return { ok: true, value: parsed }
}

function yesNo(value: string, allowBlank: boolean): { ok: true; value: boolean | null } | { ok: false } {
  if (!value) return allowBlank ? { ok: true, value: null } : { ok: false }
  if (value === "yes") return { ok: true, value: true }
  if (value === "no") return { ok: true, value: false }
  return { ok: false }
}

function issue(sheet: CatalogueIssue["sheet"], row: number, field: string, message: string): CatalogueIssue {
  return { sheet, row, field, message }
}
