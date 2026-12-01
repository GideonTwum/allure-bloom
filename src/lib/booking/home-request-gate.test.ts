import assert from "node:assert/strict"
import { readFileSync, readdirSync, statSync } from "node:fs"
import { describe, it } from "node:test"
import { fileURLToPath } from "node:url"

import { localMigrationOrder, obsoleteBookingFoundation } from "@/lib/supabase/migration-order"

const migrations = fileURLToPath(new URL("../../../supabase/migrations/", import.meta.url))
const source = fileURLToPath(new URL("../../../src/", import.meta.url))
const signature =
  "public.create_home_request(text, text, uuid, timestamptz, text, text, text, text)"
const apiRoles = ["public", "anon", "authenticated", "service_role"] as const

function sql(filename: string) {
  return readFileSync(`${migrations}${filename}`, "utf8").replace(/--.*$/gm, " ")
}

function statements(body: string) {
  return body
    .split(";")
    .map((statement) => statement.replace(/\s+/g, " ").trim())
    .filter((statement) => statement.length > 0)
}

/**
 * PostgreSQL grants execute to PUBLIC when a function is created.
 * CREATE OR REPLACE keeps the existing grants. REVOKE FROM PUBLIC does
 * not remove a direct grant to authenticated.
 */
function executeGrants(filenames: readonly string[]) {
  const granted = new Set<string>()
  let defined = false
  for (const filename of filenames) {
    for (const statement of statements(sql(filename))) {
      const creates = /create(?:\s+or\s+replace)?\s+function\s+public\.create_home_request\s*\(/i.test(
        statement,
      )
      if (creates && !defined) {
        granted.add("public")
        defined = true
      }
      if (!statement.toLowerCase().includes(signature)) continue
      const revoke = statement.toLowerCase().startsWith("revoke all on function")
      const grant = statement.toLowerCase().startsWith("grant execute on function")
      if (revoke) {
        const roles = statement.toLowerCase().split(" from ")[1] ?? ""
        for (const role of apiRoles) {
          if (roles.includes(role)) granted.delete(role)
        }
      }
      if (grant) {
        const roles = statement.toLowerCase().split(" to ")[1] ?? ""
        for (const role of apiRoles) {
          if (roles.includes(role)) granted.add(role)
        }
      }
    }
  }
  return granted
}

function filesUnder(directory: string): string[] {
  const found: string[] = []
  for (const entry of readdirSync(directory)) {
    const path = `${directory}/${entry}`
    if (statSync(path).isDirectory()) found.push(...filesUnder(path))
    else if (entry.endsWith(".ts") || entry.endsWith(".tsx") || entry.endsWith(".sql")) found.push(path)
  }
  return found
}

describe("home request API gate", () => {
  it("places the revoke immediately after the customer directory", () => {
    const gate = localMigrationOrder.indexOf("20261116140000_close_home_request_api.sql")
    const directory = localMigrationOrder.indexOf("20261116130000_studio_customer_directory.sql")
    assert.equal(gate, directory + 1)
    assert.equal(localMigrationOrder[gate + 1], "20261123120000_admin_list_managers_email_text.sql")
    assert.equal(localMigrationOrder.at(-1), "20261123120000_admin_list_managers_email_text.sql")
    assert.equal(sql("20261123120000_admin_list_managers_email_text.sql").includes("create_home_request"), false)
    assert.equal(localMigrationOrder.includes(obsoleteBookingFoundation), false)
  })
    assert.equal(localMigrationOrder.at(-4), "20261123120000_admin_list_managers_email_text.sql")
    assert.equal(localMigrationOrder.at(-3), "20261123230000_booking_availability_contract.sql")
    assert.equal(localMigrationOrder.at(-2), "20261124001500_explain_booking_privacy_bounds.sql")
    assert.equal(localMigrationOrder.at(-1), "20261126120000_walk_in_customer_reschedule.sql")
    assert.equal(sql("20261123120000_admin_list_managers_email_text.sql").includes("create_home_request"), false)
    assert.equal(sql("20261123230000_booking_availability_contract.sql").includes("create_home_request"), false)
    assert.equal(sql("20261124001500_explain_booking_privacy_bounds.sql").includes("create_home_request"), false)
    assert.equal(sql("20261126120000_walk_in_customer_reschedule.sql").includes("create_home_request"), false)
    const before = executeGrants(localMigrationOrder.slice(0, gateIndex()))
    assert.equal(before.has("public"), false)
    assert.equal(before.has("anon"), false)
    assert.equal(before.has("service_role"), false)
    assert.equal(before.has("authenticated"), true)

    const after = executeGrants(localMigrationOrder)
    for (const role of apiRoles) assert.equal(after.has(role), false)

    const opened = executeGrants(["20261111135940_shared_booking_foundation.sql"])
    assert.equal(opened.has("public"), false)
    assert.equal(opened.has("authenticated"), true)
  })

  it("keeps the function and has no customer-callable wrapper", () => {
    const gate = sql("20261116140000_close_home_request_api.sql")
    assert.match(gate, /revoke all on function public\.create_home_request/)
    assert.match(gate, /from public, anon, authenticated, service_role/)
    assert.doesNotMatch(gate, /\bdrop\s+(function|table)\b/i)
    assert.doesNotMatch(gate, /\b(commit|rollback)\b/i)

    const callers: string[] = []
    for (const filename of localMigrationOrder) {
      for (const statement of statements(sql(filename))) {
        const lower = statement.toLowerCase()
        if (!lower.includes("create_home_request(")) continue
        if (lower.includes("function public.create_home_request")) continue
        if (lower.startsWith("revoke ") || lower.startsWith("grant ") || lower.startsWith("comment ")) continue
        callers.push(filename)
      }
    }
    assert.deepEqual(callers, [])

    const application = filesUnder(source).filter(
      (file) => !file.endsWith(".test.ts") && readFileSync(file, "utf8").includes("create_home_request"),
    )
    assert.deepEqual(application, [])

    const booking = sql("20261112081500_customer_profiles.sql")
    const confirm = booking.slice(
      booking.indexOf("function public.confirm_walk_in_booking"),
      booking.indexOf("comment on function public.confirm_walk_in_booking"),
    )
    assert.match(confirm, /'walk-in'/)
    assert.doesNotMatch(confirm, /create_home_request/)

    const reserve = sql("20261111135940_shared_booking_foundation.sql")
    assert.match(
      reserve,
      /revoke all on function[\s\S]*private\.reserve_booking\(uuid, text, text, uuid, timestamptz, text, text, text, text, text\)[\s\S]*from public, anon, authenticated, service_role/,
    )
  })

  it("leaves staff home controls and the customer appointment list in place", () => {
    const gate = sql("20261116140000_close_home_request_api.sql")
    assert.doesNotMatch(gate, /approve_home_appointment|reject_home_appointment|admin_set_booking_holds|list_my_appointments/)
    const home = sql("20261111144820_home_service_approval_reservation.sql")
    assert.match(home, /function public\.approve_home_appointment/)
    assert.match(home, /private\.require_studio_staff\(current_row\.branch_id\)/)
    const foundation = sql("20261111135940_shared_booking_foundation.sql")
    assert.match(foundation, /function public\.reject_home_appointment/)
    assert.match(foundation, /private\.require_active_owner\(\)/)
    assert.match(foundation, /grant execute on function public\.list_my_appointments\(\) to authenticated/)
  })
})
