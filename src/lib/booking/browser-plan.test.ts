import assert from "node:assert/strict"
import { describe, it } from "node:test"

import { browserTestCases, requiredAuthRedirects } from "./browser-plan.ts"
import { productionProjectRef } from "../supabase/isolated.ts"

const required = [
  "registration",
  "email-confirmation",
  "profile",
  "sign-in",
  "walk-in",
  "anyone",
  "confirmation",
  "history",
  "privacy",
  "manager",
  "recovery",
]

describe("browser test plan", () => {
  it("covers the isolated customer journey and keeps redirects off production", () => {
    assert.deepEqual(browserTestCases.map((item) => item.id), required)
    for (const redirect of requiredAuthRedirects) {
      assert.equal(redirect.startsWith("http://localhost:3000/auth/callback"), true)
      assert.equal(redirect.includes(productionProjectRef), false)
    }
  })
})
