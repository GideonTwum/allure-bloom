import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { readFileSync, readdirSync } from "node:fs"
import { describe, it } from "node:test"
import { fileURLToPath } from "node:url"

import { localMigrationOrder, obsoleteBookingFoundation } from "@/lib/supabase/migration-order"

const managerEmailTextChecksum = "2e122b7e016aa0cb67999eb083d3d0b5152f10e8c20e4c957c16c72398d252ea"
const bookingAvailabilityChecksum = "b49e6d0bd0c75e4d5499e676471e1c35167d0e8f0350b998b7c207fcec5f7661"
const explainPrivacyBoundsChecksum = "cdfd359e5fdd21fed26cb8903b6c7e582fbe6d91189583740ad0286566ea8cf0"
const walkInCustomerRescheduleChecksum =
  "8066c9d00440bcb0bdd4a6647da2778ea5b0fb1f65d4e17c4521e7b09ec0aa81"
const homeServiceSecurityGuardsChecksum =
  "598b88de4d336aa8213d4848db18bc84473a0f387c24903476af5ba8a0b62c61"

/** Canonical migration integrity digests are LF content (git blob), not Windows CRLF checkout bytes. */
function sha256CanonicalLf(sql: string) {
  return createHash("sha256").update(sql.replace(/\r\n/g, "\n").replace(/\r/g, "\n")).digest("hex")
}

describe("local migration order", () => {
  it("lists every migration except the obsolete booking foundation", () => {
    const directory = fileURLToPath(new URL("../../../supabase/migrations/", import.meta.url))
    const files = readdirSync(directory).filter((name) => name.endsWith(".sql")).sort()
    assert.ok(files.includes(obsoleteBookingFoundation))
    assert.deepEqual(
      files.filter((name) => name !== obsoleteBookingFoundation),
      [...localMigrationOrder],
    )
  })

  it("casts only the manager email and leaves the listing contract in place", () => {
    const directory = fileURLToPath(new URL("../../../supabase/migrations/", import.meta.url))
    const sql = readFileSync(`${directory}20261123120000_admin_list_managers_email_text.sql`, "utf8")
    assert.match(sql, /create or replace function public\.admin_list_managers\(\)/)
    assert.match(sql, /account\.email::text/)
    assert.match(sql, /security definer/)
    assert.match(sql, /set search_path = pg_catalog, public, private/)
    assert.match(sql, /perform private\.require_active_owner\(\)/)
    assert.match(sql, /user_id uuid,\s*email text,\s*is_active boolean,\s*branch_id text,\s*branch_name text/)
    assert.doesNotMatch(sql, /\b(grant|revoke|commit|rollback|alter table|drop)\b/i)
    assert.doesNotMatch(sql, /\b(update|insert into|delete from)\s+auth\.users\b/i)
    assert.equal(sha256CanonicalLf(sql), managerEmailTextChecksum)
    assert.equal(localMigrationOrder.at(-5), "20261123120000_admin_list_managers_email_text.sql")
    assert.equal(localMigrationOrder.at(-4), "20261123230000_booking_availability_contract.sql")
    assert.equal(localMigrationOrder.at(-3), "20261124001500_explain_booking_privacy_bounds.sql")
    assert.equal(localMigrationOrder.at(-2), "20261126120000_walk_in_customer_reschedule.sql")
    assert.equal(localMigrationOrder.at(-1), "20261130123600_home_service_security_guards.sql")
    assert.equal(localMigrationOrder.length, 23)
    assert.equal(localMigrationOrder.includes(obsoleteBookingFoundation), false)
    const availability = readFileSync(`${directory}20261123230000_booking_availability_contract.sql`, "utf8")
    assert.match(availability, /that time is no longer available/)
    assert.match(availability, /that professional cannot take this appointment/)
    assert.match(availability, /explain_booking_availability/)
    assert.doesNotMatch(availability, /create or replace function public\.approve_home_appointment/)
    assert.doesNotMatch(availability, /create or replace function public\.create_home_request/)
    assert.equal(sha256CanonicalLf(availability), bookingAvailabilityChecksum)
    const privacy = readFileSync(`${directory}20261124001500_explain_booking_privacy_bounds.sql`, "utf8")
    assert.match(privacy, /private\.explain_booking_slots/)
    assert.match(privacy, /generate_series\(0, 6\)/)
    assert.match(privacy, /return query select 0, null::uuid, null::text, 'unavailable'/)
    assert.doesNotMatch(privacy, /create or replace function public\.create_home_request/)
    assert.equal(sha256CanonicalLf(privacy), explainPrivacyBoundsChecksum)
    const reschedule = readFileSync(`${directory}20261126120000_walk_in_customer_reschedule.sql`, "utf8")
    assert.match(reschedule, /reschedule_my_walk_in_appointment/)
    assert.match(reschedule, /walk_in_reschedule_keys/)
    assert.match(reschedule, /allure\.schedule_move_appointment/)
    assert.match(reschedule, /walk_in_rescheduled/)
    assert.equal(sha256CanonicalLf(reschedule), walkInCustomerRescheduleChecksum)
    const guards = readFileSync(`${directory}20261130123600_home_service_security_guards.sql`, "utf8")
    assert.match(guards, /home service cancellation is not available/)
    assert.match(guards, /home service requests cannot use the generic reservation path/)
    assert.match(guards, /visit_type is distinct from 'walk-in'/)
    assert.doesNotMatch(guards, /grant execute on function public\.create_home_request/i)
    assert.equal(sha256CanonicalLf(guards), homeServiceSecurityGuardsChecksum)
  })
})
