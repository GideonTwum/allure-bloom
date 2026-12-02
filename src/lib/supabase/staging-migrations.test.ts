import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { fileURLToPath } from "node:url"

import { productionProjectRef } from "@/lib/supabase/isolated"
import { obsoleteBookingFoundation } from "@/lib/supabase/migration-order"
import { stagingProjectRef } from "@/lib/supabase/staging"
import {
  applyStagingMigrations,
  createLedgerSql,
  inspectionSql,
  loadApprovedMigrations,
  planStagingMigrations,
  relationsFromMigrations,
  stagingApplyScript,
  stagingDatabaseTarget,
  stagingSessionConnection,
  type MigrationSession,
  type StagingInspection,
} from "@/lib/supabase/staging-migrations"

const directory = fileURLToPath(new URL("../../../supabase/migrations/", import.meta.url))
const files = loadApprovedMigrations(directory)
const stagingAuth = `https://${stagingProjectRef}.supabase.co`
const sessionHost = "aws-0-eu-west-1.pooler.supabase.com"
const stagingDatabase = `postgresql://postgres.${stagingProjectRef}:secret@${sessionHost}:5432/postgres?sslmode=require`
const directDatabase = `postgresql://postgres:secret@db.${stagingProjectRef}.supabase.co:5432/postgres?sslmode=require`

describe("staging migration runner", () => {
  it("uses the approved sequence and excludes the obsolete booking foundation", () => {
    assert.equal(files.length, 23)
    assert.equal(files.some((file) => file.filename === obsoleteBookingFoundation), false)
    assert.equal(files[0]?.filename, "20261103000000_service_catalogue.sql")
    assert.equal(files.at(-10)?.filename, "20261116100000_service_confirmation.sql")
    assert.equal(files.at(-9)?.filename, "20261116110000_walk_in_desk_operations.sql")
    assert.equal(files.at(-8)?.filename, "20261116120000_walk_in_completion_guard.sql")
    assert.equal(files.at(-7)?.filename, "20261116130000_studio_customer_directory.sql")
    assert.equal(files.at(-6)?.filename, "20261116140000_close_home_request_api.sql")
    assert.equal(files.at(-5)?.filename, "20261123120000_admin_list_managers_email_text.sql")
    assert.equal(files.at(-4)?.filename, "20261123230000_booking_availability_contract.sql")
    assert.equal(files.at(-3)?.filename, "20261124001500_explain_booking_privacy_bounds.sql")
    assert.equal(files.at(-2)?.filename, "20261126120000_walk_in_customer_reschedule.sql")
    assert.equal(files.at(-1)?.filename, "20261130123600_home_service_security_guards.sql")
    const relations = relationsFromMigrations(files)
    assert.equal(relations.includes("public.services"), true)
    assert.equal(relations.includes("public.profiles"), false)
    const sql = inspectionSql(relations)
    assert.match(sql, /^select\b/i)
    assert.doesNotMatch(sql, /\b(insert|update|delete|drop|alter|grant|truncate)\b/i)
  })

  it("refuses production and any database URL other than the staging connection", () => {
    assert.throws(
      () =>
        stagingDatabaseTarget({
          ALLURE_TEST_DATABASE_URL: `postgresql://postgres.${productionProjectRef}:secret@aws-0.pooler.supabase.com:6543/postgres`,
          ALLURE_TEST_SUPABASE_URL: stagingAuth,
        }),
      /production Supabase project/,
    )
    assert.throws(
      () => stagingDatabaseTarget({ ALLURE_TEST_SUPABASE_URL: stagingAuth }),
      /ALLURE_TEST_DATABASE_URL/,
    )
    assert.equal(stagingDatabaseTarget({ ALLURE_TEST_DATABASE_URL: stagingDatabase, ALLURE_TEST_SUPABASE_URL: stagingAuth }).ref, stagingProjectRef)
    assert.equal(stagingDatabaseTarget({ ALLURE_TEST_DATABASE_URL: directDatabase, ALLURE_TEST_SUPABASE_URL: stagingAuth }).ref, stagingProjectRef)
    const session = stagingSessionConnection(stagingDatabase)
    assert.equal(session.host, sessionHost)
    assert.equal(session.port, "5432")
    assert.equal(session.user, `postgres.${stagingProjectRef}`)
    assert.equal(session.sslmode, "require")
    assert.equal(JSON.stringify(session).includes("secret"), false)
    assert.equal(
      stagingSessionConnection(
        `postgresql://postgres.${stagingProjectRef}:secret@aws-1-ap-southeast-1.pooler.supabase.com:5432/postgres?sslmode=verify-full`,
      ).sslmode,
      "verify-full",
    )
  })

  it("accepts only an encrypted staging session connection", () => {
    const target = (databaseUrl: string, authUrl = stagingAuth) =>
      stagingDatabaseTarget({ ALLURE_TEST_DATABASE_URL: databaseUrl, ALLURE_TEST_SUPABASE_URL: authUrl })
    assert.throws(
      () => target(`postgresql://postgres.othertestproject1:secret@${sessionHost}:5432/postgres?sslmode=require`),
      /staging Supabase database/,
    )
    assert.throws(
      () => target(stagingDatabase, "https://othertestproject1.supabase.co"),
      /different projects/,
    )
    assert.throws(
      () => target(`postgresql://postgres.${productionProjectRef}:secret@${sessionHost}:5432/postgres?sslmode=require`),
      /production Supabase project/,
    )
    assert.throws(
      () => target(`postgresql://postgres:secret@db.${productionProjectRef}.supabase.co:5432/postgres?sslmode=require`),
      /production Supabase project/,
    )
    assert.throws(() => target("postgresql://not a url"), /not valid/)
    assert.throws(
      () => target(`postgresql://postgres.${stagingProjectRef}:secret@${sessionHost}:6543/postgres?sslmode=require`),
      /transaction pooler/,
    )
    assert.throws(
      () => target(`postgresql://postgres.${stagingProjectRef}:secret@${sessionHost}:5432/postgres?sslmode=disable`),
      /encrypted database connection/,
    )
    assert.throws(
      () => target(`postgresql://postgres.${stagingProjectRef}:secret@${sessionHost}:5432/postgres`),
      /encrypted database connection/,
    )
    assert.throws(
      () => target(`postgresql://postgres.${stagingProjectRef}:secret@${sessionHost}:5432/postgres?sslmode=prefer`),
      /encrypted database connection/,
    )
    assert.throws(
      () => target(`postgresql://postgres.${stagingProjectRef}:secret@aws-0.pooler.supabase.com:5432/postgres?sslmode=require`),
      /session pooler/,
    )
    assert.throws(
      () => target(`postgresql://postgres:secret@${sessionHost}:5432/postgres?sslmode=require`),
      /could not be read from the database URL/,
    )
    assert.throws(
      () => target(`https://${stagingProjectRef}.supabase.co`),
      /PostgreSQL connection/,
    )
  })

  it("does not treat an existing untracked schema as empty", () => {
    const plan = planStagingMigrations(files, { ...freshInspection(), relations: ["public.services"] }, [])
    assert.equal(plan.ready, false)
    assert.match(plan.blocked ?? "", /not recorded/)
    assert.equal(plan.firstInstall, false)
  })

  it("refuses a checksum mismatch before any later migration", () => {
    const plan = planStagingMigrations(
      files,
      { ...freshInspection(), ledgerPresent: true },
      [{ filename: files[0].filename, checksum: "ab".repeat(32), appliedAt: "2026-11-13T00:00:00Z" }],
    )
    assert.match(plan.blocked ?? "", /checksum/)
    assert.equal(plan.completed.length, 0)
    assert.equal(plan.pending[0]?.filename, files[0].filename)
  })

  it("commits each successful migration and stops on the first failure", async () => {
    const session = new MemorySession()
    session.failOn = files[1].filename
    const report = await applyStagingMigrations(
      { ALLURE_TEST_DATABASE_URL: stagingDatabase, ALLURE_TEST_SUPABASE_URL: stagingAuth },
      files,
      freshInspection(),
      [],
      session,
    )
    assert.match(session.transactions[0] ?? "", /CREATE SCHEMA private/)
    assert.match(session.transactions[0] ?? "", /REVOKE ALL ON SCHEMA private/)
    assert.match(session.transactions[0] ?? "", /supabase_migrations\.schema_migrations/)
    assert.doesNotMatch(session.transactions[0] ?? "", /\bdrop\b/i)
    assert.match(session.transactions[1] ?? "", new RegExp(files[0].filename))
    assert.match(session.transactions[1] ?? "", /supabase_migrations\.schema_migrations/)
    assert.match(session.transactions[2] ?? "", new RegExp(files[1].filename))
    assert.equal(session.transactions.length, 3)
    assert.equal(session.transactions.some((sql) => sql.includes(files[2].filename)), false)
    assert.equal(report.failed?.filename, files[1].filename)
    assert.equal(report.completed.some((row) => row.filename === files[0].filename), true)
    assert.equal(report.completed.some((row) => row.filename === files[1].filename), false)
    assert.equal(report.pending.some((row) => row.filename === files[1].filename), false)
    assert.equal(report.pending[0]?.filename, files[2].filename)
    assert.match(createLedgerSql(), /REVOKE ALL ON SCHEMA private FROM anon, authenticated, service_role/)
  })

  it("builds an allowlisted session script and leaves out the obsolete foundation", () => {
    const script = stagingApplyScript(files, freshInspection(), [])
    const recorded = [...script.matchAll(/VALUES \('([^']+\.sql)'/g)].map((match) => match[1])
    assert.deepEqual(recorded, files.map((file) => file.filename))
    assert.equal(script.match(/^BEGIN;/gm)?.length, files.length + 1)
    assert.match(script, new RegExp(files[0].filename))
    assert.match(script, new RegExp(files.at(-1)?.filename ?? "missing"))
  })

  it("stops when auth infrastructure is missing", () => {
    const plan = planStagingMigrations(files, { ...freshInspection(), authUsers: false }, [])
    assert.match(plan.blocked ?? "", /auth\.users/)
    assert.equal(plan.ready, false)
  })

  it("does not start a second runner while the lock is held", async () => {
    const session = new MemorySession()
    session.locked = false
    const report = await applyStagingMigrations(
      { ALLURE_TEST_DATABASE_URL: stagingDatabase, ALLURE_TEST_SUPABASE_URL: stagingAuth },
      files,
      freshInspection(),
      [],
      session,
    )
    assert.match(report.blocked ?? "", /lock/)
    assert.equal(session.transactions.length, 0)
    assert.equal(report.completed.length, 0)
  })
})

function freshInspection(): StagingInspection {
  return {
    currentUser: "postgres",
    roles: ["anon", "authenticated", "service_role"],
    btreeGistSchema: null,
    createPublic: true,
    privateSchema: false,
    ledgerPresent: false,
    supabaseMigrationRows: null,
    relations: [],
    authUsers: true,
    authUid: true,
    authJwt: true,
    historyColumns: [],
    historyRequired: [],
    sessionUser: "postgres",
    databaseName: "postgres",
    backendUser: "postgres",
    searchPath: "public",
    otherRelations: [],
    extensions: ["pgcrypto"],
    uuidGenerator: true,
    authUserCount: 0,
  }
}

class MemorySession implements MigrationSession {
  queries: string[] = []
  transactions: string[] = []
  failOn = ""
  locked = true

  query(sql: string) {
    this.queries.push(sql)
    if (sql.includes("pg_try_advisory_lock")) return Promise.resolve([{ locked: this.locked }])
    return Promise.resolve([])
  }

  transaction(sql: string) {
    this.transactions.push(sql)
    if (this.failOn && sql.includes(this.failOn)) return Promise.reject(new Error("migration rejected"))
    return Promise.resolve()
  }

  close() {
    return Promise.resolve()
  }
}
