import assert from "node:assert/strict"
import { readFileSync, readdirSync } from "node:fs"
import { describe, it } from "node:test"
import { fileURLToPath } from "node:url"

import { localMigrationOrder, obsoleteBookingFoundation } from "@/lib/supabase/migration-order"
import {
  deferredHomeRuns,
  excludedMigration,
  filesIn,
  migrationInstallOrder,
  walkInLaunchRuns,
} from "@/lib/supabase/sql-suites"

const tests = fileURLToPath(new URL("../../../supabase/tests/", import.meta.url))

function readSuite(relativePath: string) {
  return readFileSync(`${tests}${relativePath}`, "utf8")
}

describe("walk-in SQL integration plan", () => {
  it("installs the approved migrations and leaves out the obsolete booking foundation", () => {
    assert.deepEqual([...migrationInstallOrder], [...localMigrationOrder])
    assert.equal(migrationInstallOrder.length, 23)
    assert.equal(migrationInstallOrder.at(-1), "20261130123600_home_service_security_guards.sql")
    assert.equal(migrationInstallOrder.at(-2), "20261126120000_walk_in_customer_reschedule.sql")
    assert.equal(migrationInstallOrder.at(-3), "20261124001500_explain_booking_privacy_bounds.sql")
    assert.equal(migrationInstallOrder.at(-4), "20261123230000_booking_availability_contract.sql")
    assert.equal(migrationInstallOrder.at(-5), "20261123120000_admin_list_managers_email_text.sql")
    assert.equal(migrationInstallOrder.at(-6), "20261116140000_close_home_request_api.sql")
    assert.equal(excludedMigration(obsoleteBookingFoundation), true)
    assert.equal(migrationInstallOrder.includes(obsoleteBookingFoundation), false)
  })

  it("keeps create_home_request out of the walk-in launch files", () => {
    const launch = filesIn(walkInLaunchRuns)
    assert.equal(launch.includes("home_request_api_closed.sql"), true)
    for (const file of launch) {
      if (file === "home_request_api_closed.sql") continue
      assert.equal(readSuite(file).includes("create_home_request"), false, file)
    }
    const security = readSuite("home_request_api_closed.sql")
    assert.match(security, /has_function_privilege\(\s*'anon'/)
    assert.match(security, /has_function_privilege\(\s*'authenticated'/)
    assert.match(security, /public_grantee oid := 0/)
    assert.match(security, /proacl/)
    assert.match(security, /default PUBLIC execute grant/)
    assert.match(security, /grant inherited from PUBLIC/)
    assert.match(security, /set local role anon/)
    assert.match(security, /set local role authenticated/)
    assert.match(security, /permission denied for function create_home_request/)
    assert.doesNotMatch(security, /grant execute on function public\.create_home_request/i)
  })

  it("preserves the home scenarios in the deferred suite", () => {
    const deferred = filesIn(deferredHomeRuns)
    assert.equal(deferred.includes("deferred/home/home_service_approval.sql"), true)
    assert.match(readSuite("deferred/home/home_service_approval.sql"), /create_home_request/)
    assert.match(readSuite("deferred/home/shared_booking_home_requests.sql"), /create_home_request/)
    assert.match(readSuite("deferred/home/shared_booking_home_requests.sql"), /approve_home_appointment/)
    assert.match(readSuite("deferred/home/shared_booking_home_requests.sql"), /reject_home_appointment/)
    assert.match(readSuite("deferred/home/pending_home_from_customer_api.sql"), /create_home_request/)
    const root = readdirSync(tests).filter((name) => name.endsWith(".sql"))
    assert.deepEqual(
      root.filter((name) => name.startsWith("home_")),
      ["home_request_api_closed.sql"],
    )
    for (const file of deferred) assert.equal(readSuite(file).includes("DEFERRED HOME-SERVICE SUITE"), true)
  })

  it("covers the walk-in launch checks and names every concurrent session", () => {
    const launch = filesIn(walkInLaunchRuns).map((file) => readSuite(file)).join("\n")
    for (const marker of [
      "save_customer_profile",
      "confirm_walk_in_booking",
      "list_public_booking_slots",
      "that professional cannot take this appointment",
      "cancel_my_appointment",
      "cancellation is no longer available",
      "admin_cancel_walk_in",
      "complete_appointment",
      "mark_walk_in_no_show",
      "list_customer_appointments",
      "list_studio_customers",
      "read_studio_customer",
      "list_studio_customer_appointments",
      "not authorized",
      "reschedule_my_walk_in_appointment",
      "walk_in_rescheduled",
      "rescheduling is no longer available",
    ]) {
      assert.equal(launch.includes(marker), true, marker)
    }
    const concurrent = walkInLaunchRuns.flatMap((run) =>
      run.steps.filter((step) => "concurrent" in step),
    )
    assert.equal(concurrent.length >= 8, true)
    for (const step of concurrent) {
      assert.equal(step.concurrent.length, 2)
      for (const file of step.concurrent) assert.equal(readSuite(file).length > 0, true)
    }
  })
})
