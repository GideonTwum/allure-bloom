import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, it } from "node:test"

import { productionProjectRef } from "@/lib/supabase/isolated"
import {
  assertStagingConfiguration,
  nextEnvAfterFiles,
  parseEnvFile,
  stagingProcessEnv,
  stagingProjectRef,
} from "@/lib/supabase/staging"

const stagingUrl = `https://${stagingProjectRef}.supabase.co`
const productionUrl = `https://${productionProjectRef}.supabase.co`
const publishable = "sb_publishable_staging_key"

function stagingFile() {
  return {
    NEXT_PUBLIC_SUPABASE_URL: stagingUrl,
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: publishable,
    ALLURE_TEST_SUPABASE_URL: stagingUrl,
    ALLURE_TEST_SUPABASE_PUBLISHABLE_KEY: publishable,
  }
}

function token(role: string) {
  const payload = Buffer.from(JSON.stringify({ role }), "utf8").toString("base64url")
  return `eyJhbGciOiJIUzI1NiJ9.${payload}.signature`
}

describe("staging environment", () => {
  it("accepts the staging project when both publishable keys match", () => {
    const result = assertStagingConfiguration({ ...stagingFile(), TEST: "true" })
    assert.equal(result.ref, stagingProjectRef)
  })

  it("rejects the production project, a different project, and a service key", () => {
    assert.throws(
      () => assertStagingConfiguration({ ...stagingFile(), NEXT_PUBLIC_SUPABASE_URL: productionUrl }),
      /production Supabase project/,
    )
    assert.throws(
      () =>
        assertStagingConfiguration({
          ...stagingFile(),
          NOTES: `backup ${productionProjectRef}`,
        }),
      /production Supabase project/,
    )
    assert.throws(
      () =>
        assertStagingConfiguration({
          ...stagingFile(),
          NEXT_PUBLIC_SUPABASE_URL: "https://othertestproject1.supabase.co",
          ALLURE_TEST_SUPABASE_URL: "https://othertestproject1.supabase.co",
        }),
      /staging Supabase project/,
    )
    assert.throws(
      () =>
        assertStagingConfiguration({
          ...stagingFile(),
          NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_other",
        }),
      /do not match/,
    )
    for (const secret of ["sb_secret_not_for_the_browser", "sb_service_role_not_for_the_browser", token("service_role")]) {
      assert.throws(
        () =>
          assertStagingConfiguration({
            ...stagingFile(),
            NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: secret,
            ALLURE_TEST_SUPABASE_PUBLISHABLE_KEY: secret,
          }),
        /publishable key/,
      )
    }
  })

  it("keeps the staging database URL ahead of an inherited connection", () => {
    const databaseUrl = `postgresql://postgres:secret@db.${stagingProjectRef}.supabase.co:5432/postgres`
    const launched = stagingProcessEnv(
      { ...stagingFile(), ALLURE_TEST_DATABASE_URL: databaseUrl },
      {
        ALLURE_TEST_DATABASE_URL: `postgresql://postgres.${productionProjectRef}:secret@aws-0.pooler.supabase.com:6543/postgres`,
      },
      ["ALLURE_TEST_DATABASE_URL"],
    )
    assert.equal(launched.ALLURE_TEST_DATABASE_URL, databaseUrl)
  })

  it("keeps staging credentials ahead of .env.local", () => {
    const launched = stagingProcessEnv(
      stagingFile(),
      {
        NEXT_PUBLIC_SUPABASE_URL: productionUrl,
        NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_production",
        SUPABASE_SECRET_KEY: "sb_secret_from_the_shell",
        PATH: "C:\\Windows",
      },
      ["NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "SUPABASE_SECRET_KEY"],
    )
    const afterNext = nextEnvAfterFiles(launched, [
      {
        NEXT_PUBLIC_SUPABASE_URL: productionUrl,
        NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_production",
        SUPABASE_SECRET_KEY: "sb_secret_from_local",
      },
    ])
    assert.equal(afterNext.NEXT_PUBLIC_SUPABASE_URL, stagingUrl)
    assert.equal(afterNext.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, publishable)
    assert.equal(afterNext.ALLURE_TEST_SUPABASE_URL, stagingUrl)
    assert.equal(afterNext.SUPABASE_SECRET_KEY, "")
    assert.equal(afterNext.ALLURE_ENV, "staging")
    assert.equal(afterNext.PATH, "C:\\Windows")
    assertStagingConfiguration(afterNext, "process")
  })

  it("parses the staging file without treating comments as values", () => {
    const parsed = parseEnvFile(
      `# ${productionProjectRef}\nNEXT_PUBLIC_SUPABASE_URL="${stagingUrl}"\nNEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY='${publishable}'\nALLURE_TEST_SUPABASE_URL=${stagingUrl}\nALLURE_TEST_SUPABASE_PUBLISHABLE_KEY=${publishable}\n`,
    )
    assert.equal(assertStagingConfiguration(parsed).ref, stagingProjectRef)
    assert.equal("NOTES" in parsed, false)
  })

  it("does not let Next.js replace a variable that is already set", () => {
    const dir = mkdtempSync(join(tmpdir(), "allure-staging-"))
    const child = `
      import { createRequire } from "node:module"
      const { loadEnvConfig } = createRequire(process.cwd() + "/package.json")("@next/env")
      loadEnvConfig(process.env.ALLURE_ENV_DIR, true, { info() {}, error() {} })
      const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? ""
      console.log(url.startsWith("https://${stagingProjectRef}.") ? "URL=staging" : "URL=replaced")
      console.log(process.env.ONLY_FROM_FILE === "from-file" ? "FILE=from-file" : "FILE=missing")
    `
    try {
      writeFileSync(
        join(dir, ".env.local"),
        `NEXT_PUBLIC_SUPABASE_URL=${productionUrl}\nONLY_FROM_FILE=from-file\n`,
        "utf8",
      )
      const result = spawnSync(process.execPath, ["--input-type=module", "-e", child], {
        cwd: process.cwd(),
        encoding: "utf8",
        env: {
          PATH: process.env.PATH,
          SystemRoot: process.env.SystemRoot,
          PATHEXT: process.env.PATHEXT,
          ALLURE_ENV_DIR: dir,
          NEXT_PUBLIC_SUPABASE_URL: stagingUrl,
        },
      })
      const detail = `${result.stderr ?? ""}\n${result.stdout ?? ""}`.replace(/sb_[A-Za-z0-9_]+/g, "[key]").slice(0, 500)
      assert.equal(result.status, 0, detail)
      assert.match(result.stdout, /URL=staging/)
      assert.match(result.stdout, /FILE=from-file/)
      assert.equal(result.stdout.includes(productionProjectRef), false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
