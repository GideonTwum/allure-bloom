import assert from "node:assert/strict"
import { describe, it } from "node:test"

import {
  assertCatalogueWriteAllowed,
  assertIsolatedSupabaseTarget,
  assertTestDataTarget,
  isolatedPublishableConfig,
  isolatedServiceCredential,
  isProductionSupabaseTarget,
  productionProjectRef,
  supabaseProjectIdentity,
} from "@/lib/supabase/isolated"

const productionUrl = `https://${productionProjectRef}.supabase.co`
const anonKey = "sb_publishable_test_key"
const secretKey = "sb_secret_test_key"

describe("isolated Supabase target", () => {
  it("recognises the production project in a URL or connection string", () => {
    assert.equal(isProductionSupabaseTarget(productionUrl), true)
    assert.equal(isProductionSupabaseTarget(`postgresql://postgres.${productionProjectRef}:secret@aws-0.pooler.supabase.com:6543/postgres`), true)
    assert.throws(() => assertIsolatedSupabaseTarget(productionUrl), /production Supabase project/)
  })

  it("reads the project reference and ignores a TEST flag", () => {
    assert.equal(supabaseProjectIdentity("https://othertestproject1.supabase.co").ref, "othertestproject1")
    assert.equal(supabaseProjectIdentity("https://db.othertestproject1.supabase.co").ref, "othertestproject1")
    assert.equal(
      supabaseProjectIdentity("postgresql://postgres.othertestproject1:secret@aws-0.pooler.supabase.com:6543/postgres").ref,
      "othertestproject1",
    )
    assert.equal(
      supabaseProjectIdentity("postgresql://postgres:secret@db.othertestproject1.supabase.co:5432/postgres").ref,
      "othertestproject1",
    )
    assert.throws(
      () => supabaseProjectIdentity("postgresql://postgres:secret@othertestproject1.supabase.co:5432/postgres"),
      /could not be read from the database URL/,
    )
    assert.throws(
      () => supabaseProjectIdentity(`postgresql://postgres:secret@db.${productionProjectRef}.supabase.co:5432/postgres`),
      /production Supabase project/,
    )
    assert.throws(
      () =>
        assertTestDataTarget({
          ALLURE_TEST_SUPABASE_URL: productionUrl,
          TEST: "true",
          NODE_ENV: "test",
        }),
      /production Supabase project/,
    )
    assert.throws(
      () =>
        assertTestDataTarget({
          ALLURE_TEST_SUPABASE_URL: "https://othertestproject1.supabase.co",
          ALLURE_TEST_DATABASE_URL: "postgresql://postgres.secondtestprojectx:secret@aws-0.pooler.supabase.com:6543/postgres",
        }),
      /different projects/,
    )
  })

  it("accepts localhost and a different hosted project", () => {
    assert.equal(assertIsolatedSupabaseTarget("http://127.0.0.1:54321").hostname, "127.0.0.1")
    assert.equal(assertIsolatedSupabaseTarget("https://exampleproject.supabase.co").hostname, "exampleproject.supabase.co")
  })

  it("refuses the production publishable key and a service key in the browser setting", () => {
    assert.throws(
      () =>
        isolatedPublishableConfig({
          ALLURE_TEST_SUPABASE_URL: "http://127.0.0.1:54321",
          ALLURE_TEST_SUPABASE_PUBLISHABLE_KEY: anonKey,
          NEXT_PUBLIC_SUPABASE_URL: productionUrl,
          NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: anonKey,
        }),
      /production publishable key/,
    )
    assert.throws(
      () =>
        isolatedPublishableConfig({
          ALLURE_TEST_SUPABASE_URL: "http://127.0.0.1:54321",
          ALLURE_TEST_SUPABASE_PUBLISHABLE_KEY: secretKey,
        }),
      /publishable key/,
    )
  })

  it("refuses a catalogue write that falls back to the application project", () => {
    assert.throws(() => assertCatalogueWriteAllowed({}), /dry run/)
    assert.throws(
      () =>
        assertCatalogueWriteAllowed({
          ALLURE_CATALOGUE_APPLY: "yes",
          ALLURE_TEST_SUPABASE_URL: productionUrl,
          ALLURE_TEST_SUPABASE_PUBLISHABLE_KEY: anonKey,
        }),
      /production Supabase project/,
    )
    assert.throws(
      () => isolatedServiceCredential({ ALLURE_TEST_SUPABASE_URL: "http://127.0.0.1:54321", ALLURE_TEST_SUPABASE_PUBLISHABLE_KEY: anonKey, ALLURE_TEST_SUPABASE_SECRET_KEY: anonKey }),
      /service credential/,
    )
  })
})
