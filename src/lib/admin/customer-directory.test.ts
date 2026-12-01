import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { describe, it } from "node:test"
import { fileURLToPath } from "node:url"

import { localMigrationOrder } from "@/lib/supabase/migration-order"
import {
  appointmentsAtStudio,
  customerDirectoryHref,
  customerDirectoryMessage,
  customerRecordDecision,
  directoryView,
  pageWindow,
  parseCustomerDirectoryRequest,
  splitStudioVisits,
  studioCustomerQuery,
  studioCustomerScope,
  type StudioCustomerVisit,
} from "./customer-directory.ts"

const accra = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
const kumasi = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
const now = new Date("2026-11-16T12:00:00.000Z")

function visit(overrides: Partial<StudioCustomerVisit> & { branchId?: string } = {}): StudioCustomerVisit & {
  branchId: string
} {
  return {
    id: accra,
    branchId: "accra",
    visitType: "walk-in",
    status: "confirmed",
    startsAt: "2026-11-20T10:00:00.000Z",
    service: "Mink lash extensions",
    professional: "Ama",
    ...overrides,
  }
}

describe("studio customer directory", () => {
  it("lets an owner open one authorized studio and refuses a merged directory", () => {
    const accraOnly = studioCustomerScope({
      role: "owner",
      assignedBranchIds: ["accra", "kumasi"],
      selectedBranchId: "accra",
    })
    assert.equal(accraOnly.ok, true)
    const merged = studioCustomerScope({
      role: "owner",
      assignedBranchIds: ["accra", "kumasi"],
      selectedBranchId: "all",
    })
    assert.equal(merged.ok, false)
    const outsider = studioCustomerScope({
      role: "customer",
      assignedBranchIds: ["accra"],
      selectedBranchId: "accra",
    })
    assert.equal(outsider.ok, false)
  })

  it("keeps a manager inside the assigned studio", () => {
    const own = customerRecordDecision({
      role: "manager",
      assignedBranchIds: ["accra"],
      selectedBranchId: "accra",
      customerId: accra,
    })
    assert.equal(own.ok, true)
    const other = customerRecordDecision({
      role: "manager",
      assignedBranchIds: ["accra"],
      selectedBranchId: "kumasi",
      customerId: accra,
    })
    assert.equal(other.ok, false)
    const unknown = customerRecordDecision({
      role: "owner",
      assignedBranchIds: ["accra", "kumasi"],
      selectedBranchId: "accra",
      customerId: "not-a-customer",
    })
    assert.equal(unknown.ok, false)
  })

  it("drops the other studio's appointments before they can be shown", () => {
    const rows = [
      visit({ id: accra, branchId: "accra", service: "Accra visit" }),
      visit({ id: kumasi, branchId: "kumasi", service: "Kumasi visit" }),
    ]
    const visible = appointmentsAtStudio(rows, "accra")
    assert.deepEqual(visible.map((row) => row.service), ["Accra visit"])
  })

  it("searches by a bounded name or phone and pages on the server", () => {
    const first = parseCustomerDirectoryRequest({ search: "  Ama  Mensah ", page: "2" })
    assert.equal(first.ok, true)
    if (!first.ok) return
    assert.equal(first.search, "Ama Mensah")
    assert.deepEqual(studioCustomerQuery("accra", first.search, first.page), {
      target_branch: "accra",
      search_text: "Ama Mensah",
      page_size: 20,
      page_offset: 20,
    })
    assert.equal(parseCustomerDirectoryRequest({ search: "024 123 4567" }).ok, true)
    assert.equal(parseCustomerDirectoryRequest({ search: "x".repeat(81) }).ok, false)
    assert.equal(parseCustomerDirectoryRequest({ page: "0" }).ok, false)
    assert.equal(pageWindow(2, 45).hasNext, true)
    assert.equal(pageWindow(3, 45).hasNext, false)
    assert.equal(customerDirectoryHref("accra", "Ama", 2).includes("email"), false)
  })

  it("separates upcoming visits from earlier history", () => {
    const split = splitStudioVisits(
      [
        visit({ id: accra, startsAt: "2026-11-20T10:00:00.000Z", status: "confirmed" }),
        visit({ id: kumasi, startsAt: "2026-11-10T10:00:00.000Z", status: "completed" }),
        visit({
          id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
          startsAt: "2026-11-18T10:00:00.000Z",
          status: "cancelled",
        }),
      ],
      now,
    )
    assert.deepEqual(split.upcoming.map((row) => row.id), [accra])
    assert.equal(split.earlier.length, 2)
    assert.equal(directoryView({ failed: true, search: "", totalCount: 0 }), "error")
    assert.equal(directoryView({ failed: false, search: "", totalCount: 0 }), "empty")
    assert.equal(directoryView({ failed: false, search: "Ama", totalCount: 0 }), "no_matches")
    assert.equal(customerDirectoryMessage("not authorized"), "You cannot view customers for that studio.")
    assert.equal(customerDirectoryMessage("relation does not exist"), "Customers could not be loaded.")
  })

  it("scopes the directory functions to the locked studio and omits auth data", () => {
    const directory = "20261116130000_studio_customer_directory.sql"
    assert.equal(localMigrationOrder.includes(directory), true)
    const sql = readFileSync(
      fileURLToPath(new URL(`../../../supabase/migrations/${directory}`, import.meta.url)),
      "utf8",
    ).replace(/--.*$/gm, "")
    assert.match(sql, /private\.require_studio_staff\(target_branch\)/)
    assert.match(sql, /appointment\.branch_id = list_studio_customers\.target_branch/)
    assert.match(sql, /appointment\.branch_id = read_studio_customer\.target_branch/)
    assert.match(sql, /appointment\.customer_id = list_studio_customer_appointments\.target_customer/)
    assert.match(sql, /page_offset/)
    assert.match(sql, /ilike name_pattern/)
    assert.match(sql, /grant execute on function public\.list_studio_customers\(text, text, integer, integer\) to authenticated/)
    assert.match(sql, /from public, anon, authenticated, service_role/)
    assert.doesNotMatch(sql, /auth\.users|\bemail\b|\bpassword\b|\btoken\b/)
    assert.doesNotMatch(sql, /\b(commit|rollback)\b/i)
  })
})
