import { localMigrationOrder, obsoleteBookingFoundation } from "@/lib/supabase/migration-order"
import { assertTestDataTarget, productionProjectRef } from "@/lib/supabase/isolated"

const lines = [
  "Test project migration plan. No connection is opened.",
  `Excluded: ${obsoleteBookingFoundation}`,
  "Apply in this order on the isolated database only:",
  ...localMigrationOrder.map((file, index) => `${index + 1}. ${file}`),
]

const url = process.env.ALLURE_TEST_SUPABASE_URL?.trim()
if (!url) {
  lines.push("No isolated project URL is set. No database was contacted.")
} else {
  const identity = assertTestDataTarget({
    ALLURE_TEST_SUPABASE_URL: url,
    ALLURE_TEST_DATABASE_URL: process.env.ALLURE_TEST_DATABASE_URL,
    TEST: process.env.TEST,
    NODE_ENV: process.env.NODE_ENV,
  })
  if (identity.ref === productionProjectRef) {
    throw new Error("Test operations refuse the production Supabase project.")
  }
  lines.push(`Target project reference: ${identity.ref}`)
  lines.push("Set allure.target_project_ref to that reference before loading synthetic fixtures.")
}

console.log(lines.join("\n"))
