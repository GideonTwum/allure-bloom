import { readFileSync } from "node:fs"

import { localMigrationOrder, obsoleteBookingFoundation } from "@/lib/supabase/migration-order"
import { checksumSql, type MigrationFile } from "@/lib/supabase/staging-migrations"

export const managerEmailTextChecksum = "2e122b7e016aa0cb67999eb083d3d0b5152f10e8c20e4c957c16c72398d252ea"
export const bookingAvailabilityChecksum = "b49e6d0bd0c75e4d5499e676471e1c35167d0e8f0350b998b7c207fcec5f7661"
export const explainPrivacyBoundsChecksum = "cdfd359e5fdd21fed26cb8903b6c7e582fbe6d91189583740ad0286566ea8cf0"
export const walkInCustomerRescheduleChecksum =
  "8066c9d00440bcb0bdd4a6647da2778ea5b0fb1f65d4e17c4521e7b09ec0aa81"
export const homeServiceSecurityGuardsChecksum =
  "598b88de4d336aa8213d4848db18bc84473a0f387c24903476af5ba8a0b62c61"

const requiredStubParts = [
  "create schema if not exists auth",
  "create table auth.users",
  "email character varying(255)",
  "function auth.uid()",
  "function auth.jwt()",
  "create role anon",
  "create role authenticated",
  "create role service_role",
  "request.jwt.claim.sub",
  "request.jwt.claims",
]

export function authStubContract(sql: string) {
  const text = sql.toLowerCase()
  for (const part of requiredStubParts) {
    if (!text.includes(part)) throw new Error(`The auth stub is missing ${part}.`)
  }
  if (/\bgrant\s+all\s+on\s+table\s+auth\.users\b/i.test(sql)) {
    throw new Error("The auth stub must not grant API roles the users table.")
  }
  if (/\bbypassrls\b/i.test(sql) || /\bsuperuser\b/i.test(sql)) {
    throw new Error("The auth stub must not weaken role privileges.")
  }
  if (text.includes(obsoleteBookingFoundation)) {
    throw new Error("The auth stub must not include the obsolete booking foundation.")
  }
  return sql
}

export function readAuthStub(path: string) {
  return authStubContract(readFileSync(path, "utf8"))
}

export function verifyApprovedMigrations(files: readonly MigrationFile[]) {
  if (files.some((file) => file.filename === obsoleteBookingFoundation)) {
    throw new Error("The obsolete booking foundation cannot be applied.")
  }
  if (files.map((file) => file.filename).join("\n") !== localMigrationOrder.join("\n")) {
    throw new Error("The disposable migration sequence is not the approved files.")
  }
  for (const file of files) {
    if (file.checksum !== checksumSql(file.sql)) {
      throw new Error(`The checksum for ${file.filename} does not match the file bytes.`)
    }
  }
  const correction = files.find((file) => file.filename === "20261123120000_admin_list_managers_email_text.sql")
  if (correction?.checksum !== managerEmailTextChecksum) {
    throw new Error("The corrective manager-email migration checksum does not match.")
  }
  const availability = files.find((file) => file.filename === "20261123230000_booking_availability_contract.sql")
  if (!availability || availability.checksum !== bookingAvailabilityChecksum) {
    throw new Error("The booking availability migration checksum does not match.")
  }
  const privacy = files.find((file) => file.filename === "20261124001500_explain_booking_privacy_bounds.sql")
  if (!privacy || privacy.checksum !== explainPrivacyBoundsChecksum) {
    throw new Error("The explain booking privacy bounds migration checksum does not match.")
  }
  const reschedule = files.find((file) => file.filename === "20261126120000_walk_in_customer_reschedule.sql")
  if (!reschedule || reschedule.checksum !== walkInCustomerRescheduleChecksum) {
    throw new Error("The walk-in customer reschedule migration checksum does not match.")
  }
  const guards = files.at(-1)
  if (
    guards?.filename !== "20261130123600_home_service_security_guards.sql"
    || guards.checksum !== homeServiceSecurityGuardsChecksum
  ) {
    throw new Error("The home-service security guards migration checksum does not match.")
  }
  return files
}

export type MigrationApplyResult = {
  applied: string[]
  failed: { filename: string; reason: string } | null
}

export async function applyApprovedMigrations(
  files: readonly MigrationFile[],
  apply: (file: MigrationFile) => Promise<void>,
) {
  verifyApprovedMigrations(files)
  const applied: string[] = []
  for (const file of files) {
    try {
      await apply(file)
    } catch (error) {
      return {
        applied,
        failed: { filename: file.filename, reason: error instanceof Error ? error.message : "migration failed" },
      } satisfies MigrationApplyResult
    }
    applied.push(file.filename)
  }
  return { applied, failed: null } satisfies MigrationApplyResult
}
