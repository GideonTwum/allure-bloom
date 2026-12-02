import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { describe, it } from "node:test"
import { fileURLToPath } from "node:url"

import { productionProjectRef } from "@/lib/supabase/isolated"
import { localMigrationOrder, obsoleteBookingFoundation } from "@/lib/supabase/migration-order"
import { approvedChecksums, baselineBlocker, type SqlBaseline } from "@/lib/supabase/sql-harness"
import { stagingProjectRef } from "@/lib/supabase/staging"
import {
  applyStagingMigrations,
  checksumSql,
  createLedgerSql,
  historicalCrlfLedgerChecksums,
  inspectionSql,
  ledgerChecksumAccepted,
  loadApprovedMigrations,
  planStagingMigrations,
  relationsFromMigrations,
  stagingApplyScript,
  stagingDatabaseTarget,
  stagingSessionConnection,
  type LedgerRow,
  type MigrationFile,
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

describe("historical ledger checksum compatibility", () => {
  const guards = "20261130123600_home_service_security_guards.sql"
  const guardsLf = "598b88de4d336aa8213d4848db18bc84473a0f387c24903476af5ba8a0b62c61"
  const toLf = (sql: string) => sql.replace(/\r\n/g, "\n")
  const toCrlf = (sql: string) => toLf(sql).replace(/\n/g, "\r\n")
  const rawSha = (sql: string) => createHash("sha256").update(sql).digest("hex")
  const withSql = (convert: (sql: string) => string) =>
    files.map((file) => ({ ...file, sql: convert(file.sql), checksum: checksumSql(convert(file.sql)) }))
  const representations = [
    ["LF", withSql(toLf)],
    ["CRLF", withSql(toCrlf)],
  ] as const
  const pinned = new Set<string>(historicalCrlfLedgerChecksums.map((entry) => entry.filename))
  const ledger = (): LedgerRow[] =>
    recordedStagingLedger.map(([filename, checksum]) => ({ filename, checksum, appliedAt: "2026-11-16T00:00:00Z" }))
  const complete = () => [...ledger(), { filename: guards, checksum: guardsLf, appliedAt: "2026-12-02T00:00:00Z" }]
  const inspection = () => ({ ...freshInspection(), ledgerPresent: true, privateSchema: true })
  const plan = (rows: LedgerRow[], approved: MigrationFile[] = files) => planStagingMigrations(approved, inspection(), rows)
  const harness = (rows: LedgerRow[], approved: MigrationFile[] = files) =>
    baselineBlocker(harnessBaseline(rows), approvedChecksums(approved))
  const replaceRow = (rows: LedgerRow[], filename: string, checksum: string) =>
    rows.map((row) => (row.filename === filename ? { ...row, checksum } : row))
  const refusedByBoth = (rows: LedgerRow[], approved: MigrationFile[] = files) => {
    assert.equal(plan(rows, approved).ready, false)
    assert.match(harness(rows, approved) ?? "", /ledger does not match/)
  }

  it("pins exactly the eight affected files with distinct full digests", () => {
    assert.deepEqual(
      historicalCrlfLedgerChecksums.map((entry) => entry.filename),
      [
        "20261103000000_service_catalogue.sql",
        "20261106100000_branch_configuration.sql",
        "20261106103000_admin_access.sql",
        "20261106104500_service_management.sql",
        "20261111090922_professional_transfers.sql",
        "20261111135940_shared_booking_foundation.sql",
        "20261111144820_home_service_approval_reservation.sql",
        "20261111151305_walk_in_booking_confirmation.sql",
      ],
    )
    const digests = historicalCrlfLedgerChecksums.flatMap((entry) => [entry.ledgerCrlfSha256, entry.approvedLfSha256])
    assert.equal(new Set<string>(digests).size, 16)
    for (const digest of digests) assert.match(digest, /^[a-f0-9]{64}$/)
  })

  it("accepts the recorded staging ledger from LF and CRLF files and leaves only the guards pending", () => {
    for (const [label, approved] of representations) {
      let historical = 0
      let canonical = 0
      for (const [index, row] of ledger().entries()) {
        assert.equal(ledgerChecksumAccepted(row, approved[index]), true, `${label} ${row.filename}`)
        assert.equal(row.checksum === approved[index].checksum, !pinned.has(row.filename), `${label} ${row.filename}`)
        if (pinned.has(row.filename)) historical += 1
        else canonical += 1
      }
      assert.deepEqual([historical, canonical], [8, 14])
      const result = plan(ledger(), approved)
      assert.equal(result.blocked, null, label)
      assert.equal(result.completed.length, 22)
      assert.deepEqual(result.pending.map((file) => [file.filename, file.checksum]), [[guards, guardsLf]])
      const script = stagingApplyScript(approved, inspection(), ledger())
      assert.deepEqual(
        [...script.matchAll(/VALUES \('([^']+\.sql)', '([a-f0-9]{64})'/g)].map((match) => [match[1], match[2]]),
        [[guards, guardsLf]],
      )
      assert.equal(harness(complete(), approved), null, label)
    }
  })

  it("still accepts a ledger recorded entirely with LF digests", () => {
    const rows = files.map((file) => ({ filename: file.filename, checksum: file.checksum, appliedAt: "" }))
    assert.equal(plan(rows).blocked, null)
    assert.equal(harness(rows), null)
  })

  it("refuses a wrong checksum or another pinned file's checksum on each historical row", () => {
    for (const [index, entry] of historicalCrlfLedgerChecksums.entries()) {
      const other = historicalCrlfLedgerChecksums[(index + 1) % historicalCrlfLedgerChecksums.length]
      const wrong = ["ab".repeat(32), other.ledgerCrlfSha256, other.approvedLfSha256, entry.ledgerCrlfSha256.toUpperCase()]
      for (const checksum of wrong) refusedByBoth(replaceRow(complete(), entry.filename, checksum))
    }
  })

  it("refuses changed SQL on each historical row, even with a forged file checksum", () => {
    for (const entry of historicalCrlfLedgerChecksums) {
      const change = (checksum?: string) =>
        files.map((file) => {
          if (file.filename !== entry.filename) return file
          const sql = `${file.sql}\n-- altered\n`
          return { ...file, sql, checksum: checksum ?? checksumSql(sql) }
        })
      refusedByBoth(complete(), change())
      refusedByBoth(complete(), change(entry.approvedLfSha256))
    }
  })

  it("refuses a CRLF digest for every file outside the list, including the new guards migration", () => {
    const unlisted = files.filter((file) => !pinned.has(file.filename))
    assert.equal(unlisted.length, 15)
    for (const file of unlisted) {
      const crlfDigest = rawSha(toCrlf(file.sql))
      assert.notEqual(crlfDigest, file.checksum)
      for (const [, approved] of representations) refusedByBoth(replaceRow(complete(), file.filename, crlfDigest), approved)
    }
  })

  it("refuses a historical digest when the harness has no SQL to verify", () => {
    const approved = files.map((file) => ({ filename: file.filename, checksum: file.checksum }))
    assert.match(baselineBlocker(harnessBaseline(complete()), approved) ?? "", /ledger does not match/)
  })

  it("refuses the obsolete foundation, a missing row, an extra row, and a reordered ledger", () => {
    const sql = "select 1;\n"
    const obsolete = { filename: obsoleteBookingFoundation, checksum: checksumSql(sql), appliedAt: "" }
    assert.equal(ledgerChecksumAccepted(obsolete, { ...obsolete, sql }), false)
    const rows = complete()
    const swapped = [rows[1], rows[0], ...rows.slice(2)]
    const missing = [...rows.slice(0, 3), ...rows.slice(4)]
    const replaced = [...rows.slice(0, 4), obsolete, ...rows.slice(5)]
    for (const bad of [swapped, missing, replaced, [...rows, rows[0]], [...rows, obsolete]]) refusedByBoth(bad)
    assert.match(harness(ledger()) ?? "", /ledger does not match/)
    assert.throws(() => plan(ledger(), files.slice(1)), /approved sequence/)
    assert.throws(() => plan(ledger(), [files[1], files[0], ...files.slice(2)]), /approved sequence/)
  })
})

function harnessBaseline(rows: LedgerRow[]): SqlBaseline {
  return {
    databaseName: "postgres",
    currentUser: "postgres",
    sessionUser: "postgres",
    history: localMigrationOrder.map((filename) => filename.slice(0, 14)),
    ledger: rows.map(({ filename, checksum }) => ({ filename, checksum })),
    counts: [],
    authUserCount: 0,
    helperFunctions: [],
    helperRelations: [],
    grants: [],
  }
}

/** Literal rows read from the staging ledger in the S1R.2 read-only audit. Do not regenerate from files. */
const recordedStagingLedger: readonly (readonly [string, string])[] = [
  ["20261103000000_service_catalogue.sql", "376479527adf067962f8d4337a0fcabb59ca412563c0610f9f4e246206c324a4"],
  ["20261106100000_branch_configuration.sql", "e84eff8cbebbb37f0e590a5de945a6d8e9418c4d19f233aedbdeccbdb905c272"],
  ["20261106103000_admin_access.sql", "2ce095a32192767667f0d951ff8aa8c72ca364d1d835b76489ca53453264d258"],
  ["20261106104500_service_management.sql", "d16db6b20dd7a02963714cb913ce00f7cdf846611bfaa8f2f2816c678d5f6ef1"],
  ["20261109130000_manager_management.sql", "f4257c11f8479baa3bf04fc83483128f8daa61533a3100da3711fbf7b64d0680"],
  ["20261109140000_professional_management.sql", "53fb99c448d2b07523e3977cdda7b3df1f51fe6e5667e0df23e6cac451f88b1a"],
  ["20261109150000_professional_scheduling.sql", "e5e594e3bc989fde1dcdf845ea91875f000a408513b4a6bbb0d95a3f3c542066"],
  ["20261111090922_professional_transfers.sql", "025a45c4947daca5cff8069e6bf4c42f971fed913a8eb097d0c39c71b03de8c5"],
  ["20261111135940_shared_booking_foundation.sql", "9149b0ec7968322183da9665dff336d0e3eadd89913a7e7823f9ad7eda8f663c"],
  ["20261111144820_home_service_approval_reservation.sql", "94883459e04c9e6870f833233cb13a6423555349b7c58bae88be96a73169f1ea"],
  ["20261111151305_walk_in_booking_confirmation.sql", "8bde54bf72eca0377af2071fba2134a4685476236d5523ee4a8bcbeb6e834b65"],
  ["20261112081500_customer_profiles.sql", "50b799490b06d1c4027f14c684a79c08c7479bdfd5ee5d5d0e23be361b06617c"],
  ["20261112083400_walk_in_booking_permissions.sql", "aace0e4810800f7b02e05b5f2bfb4c909b323b627eaae23aa9f4cd656f7fa187"],
  ["20261116100000_service_confirmation.sql", "c0e0967944dda16511b5978a59ba44fa1e25987e679fa2724e6cbfa9fd2d0fed"],
  ["20261116110000_walk_in_desk_operations.sql", "a317bf72378f5ffadd09daf01dd8fc02ef9b71e86140680b70677c2fa48845b9"],
  ["20261116120000_walk_in_completion_guard.sql", "b8bb96d8dc24113ba5e24a1cb3d3343ce003513f406b0e35b4ffa960f8ba44c5"],
  ["20261116130000_studio_customer_directory.sql", "8e06ac174cc74428f689fae51f49e9fa332aa14dd8071ee22de6430a88cc8bc8"],
  ["20261116140000_close_home_request_api.sql", "92be91eccc1bbb7caf420b6770249f368d11d0ea0b62c97ba655faf8a11308b7"],
  ["20261123120000_admin_list_managers_email_text.sql", "2e122b7e016aa0cb67999eb083d3d0b5152f10e8c20e4c957c16c72398d252ea"],
  ["20261123230000_booking_availability_contract.sql", "b49e6d0bd0c75e4d5499e676471e1c35167d0e8f0350b998b7c207fcec5f7661"],
  ["20261124001500_explain_booking_privacy_bounds.sql", "cdfd359e5fdd21fed26cb8903b6c7e582fbe6d91189583740ad0286566ea8cf0"],
  ["20261126120000_walk_in_customer_reschedule.sql", "8066c9d00440bcb0bdd4a6647da2778ea5b0fb1f65d4e17c4521e7b09ec0aa81"],
]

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
