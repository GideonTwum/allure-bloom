import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

import { formatCatalogueReview, reviewCatalogueImport } from "@/lib/catalogue/import"
import { assertCatalogueWriteAllowed } from "@/lib/supabase/isolated"

const offerings = readFileSync(fileURLToPath(new URL("../catalogue/offerings-template.csv", import.meta.url)), "utf8")
const professionals = readFileSync(fileURLToPath(new URL("../catalogue/professionals-template.csv", import.meta.url)), "utf8")
const review = reviewCatalogueImport({ offeringsCsv: offerings, professionalsCsv: professionals })
console.log(formatCatalogueReview(review))

if (process.argv.includes("--apply")) {
  assertCatalogueWriteAllowed({
    ALLURE_TEST_SUPABASE_URL: process.env.ALLURE_TEST_SUPABASE_URL,
    ALLURE_TEST_SUPABASE_PUBLISHABLE_KEY: process.env.ALLURE_TEST_SUPABASE_PUBLISHABLE_KEY,
    ALLURE_TEST_SUPABASE_SECRET_KEY: process.env.ALLURE_TEST_SUPABASE_SECRET_KEY,
    ALLURE_CATALOGUE_APPLY: process.env.ALLURE_CATALOGUE_APPLY,
    NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
  })
  throw new Error("Catalogue rows were not written. Approve the dry run before connecting a database.")
}

if (!review.ok) process.exitCode = 1
