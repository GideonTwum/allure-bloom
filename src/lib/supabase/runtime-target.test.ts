import assert from "node:assert/strict"
import { describe, it } from "node:test"

import { productionProjectRef } from "@/lib/supabase/isolated"
import {
  assertNonProductionPublicTarget,
  productionAccessAllowed,
} from "@/lib/supabase/runtime-target"

const productionUrl = `https://${productionProjectRef}.supabase.co`
const stagingUrl = "https://grctikutcmstxlqffqgn.supabase.co"

describe("runtime production access guard", () => {
  it("blocks production URLs during ordinary development and tests", () => {
    assert.equal(productionAccessAllowed({ NODE_ENV: "development" }), false)
    assert.equal(productionAccessAllowed({ NODE_ENV: "test" }), false)
    assert.throws(
      () => assertNonProductionPublicTarget(productionUrl, { NODE_ENV: "development" }),
      /refuse the production/,
    )
    assert.doesNotThrow(() => assertNonProductionPublicTarget(stagingUrl, { NODE_ENV: "development" }))
  })

  it("allows an explicit production path and NODE_ENV=production", () => {
    assert.equal(
      productionAccessAllowed({
        NODE_ENV: "development",
        ALLURE_ENV: "production",
        ALLURE_ALLOW_PRODUCTION: "yes",
      }),
      true,
    )
    assert.equal(productionAccessAllowed({ NODE_ENV: "production" }), true)
    assert.doesNotThrow(() =>
      assertNonProductionPublicTarget(productionUrl, {
        NODE_ENV: "production",
      }),
    )
  })
})
