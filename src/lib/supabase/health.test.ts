import assert from "node:assert/strict"
import { afterEach, describe, it } from "node:test"

import { checkSupabaseConnection, interpretCatalogueProbe } from "@/lib/supabase/health-probe"

const originalUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
const originalKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY

afterEach(() => {
  restore("NEXT_PUBLIC_SUPABASE_URL", originalUrl)
  restore("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", originalKey)
})

describe("catalogue health probe", () => {
  it("reports a missing relation as unhealthy", () => {
    const health = interpretCatalogueProbe({
      status: 404,
      body: JSON.stringify({
        code: "PGRST205",
        message: "Could not find the table 'public.services' in the schema cache",
      }),
    })
    assert.equal(health.healthy, false)
    assert.equal(health.catalogue, "missing")
    assert.equal(health.reachable, true)
    assert.deepEqual(
      interpretCatalogueProbe({ status: 404, body: JSON.stringify({ code: "42P01" }) }).catalogue,
      "missing",
    )
  })

  it("accepts only a JSON array from a GET as a successful read", () => {
    assert.equal(interpretCatalogueProbe({ status: 200, body: "[]" }).catalogue, "readable")
    assert.equal(interpretCatalogueProbe({ status: 200, body: "[]" }).healthy, true)
    assert.equal(
      interpretCatalogueProbe({ status: 200, body: JSON.stringify([{ id: "svc_mink_lash_extensions" }]) }).healthy,
      true,
    )
  })

  it("does not treat a HEAD success or an unexpected response as a readable schema", () => {
    for (const probe of [
      { status: 204, body: "" },
      { status: 200, body: "" },
      { status: 200, body: JSON.stringify({ code: "PGRST204" }) },
      { status: 401, body: JSON.stringify({ message: "Invalid API key" }) },
      { status: 500, body: "upstream failed" },
      { status: 404, body: "not found" },
    ]) {
      const health = interpretCatalogueProbe(probe)
      assert.equal(health.healthy, false)
      assert.equal(health.catalogue, "unhealthy")
      assert.notEqual(health.catalogue, "readable")
    }
  })

  it("reports a failed request as unhealthy", async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://grctikutcmstxlqffqgn.supabase.co"
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = "sb_publishable_test_key"
    const thrown = await checkSupabaseConnection(() => Promise.reject(new Error("socket closed")))
    assert.equal(thrown.healthy, false)
    assert.equal(thrown.catalogue, "unhealthy")

    const missing = await checkSupabaseConnection(async () =>
      Response.json({ code: "PGRST205" }, { status: 404 }),
    )
    assert.equal(missing.catalogue, "missing")
    assert.equal(missing.healthy, false)
  })
})

function restore(name: string, value: string | undefined) {
  if (value === undefined) delete process.env[name]
  else process.env[name] = value
}
