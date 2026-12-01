import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { describe, it } from "node:test"
import { fileURLToPath } from "node:url"

import { productionProjectRef } from "@/lib/supabase/isolated"
import { localMigrationOrder } from "@/lib/supabase/migration-order"
import { stagingProjectRef } from "@/lib/supabase/staging"
import {
  baselineDrift,
  catalogSql,
  countSql,
  eligibilityProblem,
  excludedSqlFiles,
  executeRollbackFile,
  loadRollbackSuites,
  rollbackOutputAssessment,
  rollbackScript,
  rollbackSuiteOrder,
  runRollbackPlan,
  stagingSqlTarget,
  suiteExecutionDecision,
  topLevelStatements,
  type RollbackFile,
  type SqlBaseline,
  type SqlQuerySession,
} from "@/lib/supabase/sql-harness"

const testsDirectory = fileURLToPath(new URL("../../../supabase/tests/", import.meta.url))
const stagingAuth = `https://${stagingProjectRef}.supabase.co`
const stagingDatabase = `postgresql://postgres.${stagingProjectRef}:secret@aws-0-eu-west-1.pooler.supabase.com:5432/postgres?sslmode=require`

describe("staging SQL rollback harness", () => {
  it("refuses production before a session can start", () => {
    assert.throws(
      () =>
        stagingSqlTarget({
          ALLURE_TEST_DATABASE_URL: `postgresql://postgres.${productionProjectRef}:secret@aws-0.pooler.supabase.com:5432/postgres?sslmode=require`,
          ALLURE_TEST_SUPABASE_URL: stagingAuth,
        }),
      /production Supabase project/,
    )
    assert.equal(
      stagingSqlTarget({
        ALLURE_TEST_DATABASE_URL: stagingDatabase,
        ALLURE_TEST_SUPABASE_URL: stagingAuth,
      }).ref,
      stagingProjectRef,
    )
  })

  it("accepts the nine single-session launch files and excludes the rest", () => {
    const eligible = loadRollbackSuites(testsDirectory)
    assert.deepEqual(eligible.map((file) => file.filename), [...rollbackSuiteOrder])
    const excluded = excludedSqlFiles(testsDirectory)
    for (const filename of [
      "manager_race_holder.sql",
      "manager_race_waiter.sql",
      "booking_race_setup.sql",
      "booking_race_hold.sql",
      "booking_race_check.sql",
      "walk_in_race_a.sql",
      "walk_in_race_check.sql",
      "synthetic_accounts.sql",
      "synthetic_catalogue.sql",
      "deferred/home/home_service_approval.sql",
      "deferred/home/home_payment_holder.sql",
      "deferred/home/pending_home_from_customer_api.sql",
    ]) {
      assert.equal(excluded.includes(filename), true, filename)
      assert.equal(rollbackSuiteOrder.includes(filename as (typeof rollbackSuiteOrder)[number]), false)
    }
    const holder = readFileSync(`${testsDirectory}manager_race_holder.sql`, "utf8")
    assert.match(eligibilityProblem({ filename: "manager_race_holder.sql", sql: holder }) ?? "", /excluded/)
  })

  it("rejects a file that commits, even when its name is allowlisted", () => {
    const file = { filename: rollbackSuiteOrder[0], sql: "select 1;\ncommit;" }
    assert.match(eligibilityProblem(file) ?? "", /commits or rolls back/)
    assert.throws(() => rollbackScript(file.sql), /commits or rolls back/)
    assert.equal(eligibilityProblem({ filename: rollbackSuiteOrder[2], sql: "select 1 \\gset" }), null)
    assert.match(eligibilityProblem({ filename: rollbackSuiteOrder[0], sql: "\\i other.sql" }) ?? "", /psql command/)
  })

  it("reports an unexpected SQL error when psql continues after ON_ERROR_STOP off", () => {
    const decision = suiteExecutionDecision("ERROR: failed: weekly schedule\nROLLBACK", 0)
    assert.equal(decision.stop, true)
    assert.equal(decision.passed, false)
    assert.equal(decision.reason, "unexpected SQL error")
    const psqlError = suiteExecutionDecision(
      "psql:<stdin>:525: ERROR:  direct provision insert got no error\nROLLBACK",
      0,
    )
    assert.equal(psqlError.passed, false)
    assert.equal(psqlError.reason, "unexpected SQL error")
    assert.equal(suiteExecutionDecision("NOTICE: trigger does not exist, skipping\nROLLBACK", 0).passed, true)
  })

  it("stops the plan when rollback itself fails", async () => {
    const session = new FakeSession("", true)
    const approved = approvedFiles()
    let reads = 0
    const report = await runRollbackPlan({
      files: [suite("select first;"), suite("select second;")],
      approved,
      session,
      readBaseline: async () => {
        reads += 1
        return baseline(approved)
      },
    })
    assert.match(report.blocked ?? "", /rollback failed/)
    assert.equal(session.calls.includes("select second;"), false)
    assert.equal(reads, 1)
    assert.equal(suiteExecutionDecision("ERROR: rollback failed", 0).reason, "rollback was not confirmed")
  })

  it("wraps a suite so a failed assertion still reaches rollback", () => {
    const script = rollbackScript("select public._expect(false, 'closed');")
    assert.match(script, /^\\set ON_ERROR_STOP off\nBEGIN;\n/)
    assert.match(script, /ROLLBACK;\s*$/)
    assert.equal(script.toLowerCase().includes("commit"), false)
    assert.match(script, /set_config\('allure.admin_write', null::text, true\)/)
    assert.equal(rollbackOutputAssessment("ERROR: failed: closed\nROLLBACK").failed, true)
    assert.equal(rollbackOutputAssessment("ERROR: failed: closed\nROLLBACK").rolledBack, true)
    assert.equal(rollbackOutputAssessment("NOTICE: schema already exists\nROLLBACK").failed, false)
    assert.equal(rollbackOutputAssessment("BEGIN\nROLLBACK").rolledBack, true)
  })

  it("clears authorization between statements and keeps it inside an operation", () => {
    const sql = `select public._owner('select private.allow_admin_write()');
do $$
begin
  set local role authenticated;
  insert into public.professionals (full_name) values ('api');
  reset role;
end
$$;
create function f() returns void language plpgsql as $body$
begin
  perform private.allow_admin_write();
  insert into public.professionals (full_name) values ('inside');
end
$body$;
select public._owner('select 1') as later_provision \\gset
insert into public.professionals (full_name) values ('after');`
    const statements = topLevelStatements(sql)
    assert.equal(statements.length, 5)
    assert.match(statements[1], /set local role authenticated/)
    assert.match(statements[2], /allow_admin_write[\s\S]*values \('inside'\)/)
    assert.match(statements[3], /\\gset$/)
    assert.equal(statements[2].includes("$allure_harness_reset$"), false)
    const script = rollbackScript(sql)
    const resets = [...script.matchAll(/set_config\('allure\.admin_write'/g)].map((match) => match.index ?? 0)
    assert.equal(resets.length, 5)
    assert.ok((resets[0] ?? 0) > script.indexOf("allow_admin_write()"))
    assert.ok((resets[0] ?? 0) < script.indexOf("values ('api')"))
    assert.ok((resets[2] ?? 0) > script.indexOf("values ('inside')"))
    assert.ok((resets[3] ?? 0) < script.indexOf("values ('after')"))
    assert.equal(script.split("set_config('request.jwt.claim.sub'").length - 1, 5)
    const suites = loadRollbackSuites(testsDirectory)
    for (const file of suites) {
      const wrapped = rollbackScript(file.sql)
      const count = topLevelStatements(file.sql).length
      assert.equal(wrapped.split("$allure_harness_reset$").length - 1, count * 2, file.filename)
      assert.match(wrapped, /^\\set ON_ERROR_STOP off\nBEGIN;\n/)
      assert.match(wrapped, /ROLLBACK;\s*$/)
    }
    const manager = suites.find((file) => file.filename === "manager_management.sql")
    assert.ok(topLevelStatements(manager?.sql ?? "").some((statement) => statement.includes("later_provision") && statement.endsWith("\\gset")))
  })

  it("keeps the direct-write, off-day, and transfer guards that staging must still enforce", () => {
    const manager = readFileSync(`${testsDirectory}manager_management.sql`, "utf8")
    const professionals = readFileSync(`${testsDirectory}professional_management.sql`, "utf8")
    const scheduling = readFileSync(`${testsDirectory}professional_scheduling.sql`, "utf8")
    const transfers = readFileSync(`${testsDirectory}professional_transfers.sql`, "utf8")
    assert.match(manager, /staff access cannot be changed directly/)
    assert.match(manager, /proconfig = array\['search_path=pg_catalog, public, private'\]::text\[\]/)
    assert.doesNotMatch(manager, /search_path=pg_catalog, public, private' in pg_get_functiondef/)
    assert.match(professionals, /direct write was allowed/)
    assert.match(professionals, /set local role authenticated/)
    assert.match(scheduling, /professional records cannot be changed directly/)
    assert.match(scheduling, /the regular off-day has no working hours/)
    const success = transfers.indexOf("activation succeeds when the enforced guard finds no booking conflict")
    const invalidGuard = transfers.indexOf("select null::uuid where false")
    const blocked = transfers.indexOf("transfer activation is blocked until booking conflicts can be checked")
    const conflict = transfers.indexOf("the transfer conflicts with an existing appointment")
    assert.ok(success > 0 && success < invalidGuard && invalidGuard < blocked && blocked < conflict)
    assert.match(transfers, /booking_conflicts_checked/)
    assert.match(transfers, /a verified booking conflict rolls the activation back/)
    assert.match(transfers, /update private\.transfer_booking_readiness/)
    assert.match(transfers, /the enforced readiness row records the conflict guard/)
    assert.doesNotMatch(transfers, /insert into private\.transfer_booking_readiness \(\s*mode, integration_id, approved_definition\s*\)\s*values \(\s*'enforced'/)
  })

  it("rolls back a successful suite and an assertion failure", async () => {
    const session = new FakeSession()
    const file = suite("select 1;")
    const success = await executeRollbackFile(session, file)
    assert.equal(success.ok, true)
    assert.deepEqual(session.calls, ["BEGIN", "select 1;", "ROLLBACK"])

    const failing = new FakeSession("select public._expect")
    const failure = await executeRollbackFile(failing, suite("select public._expect(false, 'closed');"))
    assert.equal(failure.ok, false)
    assert.match(failure.reason ?? "", /failed: customer profile|failed: closed|assertion/)
    assert.deepEqual(failing.calls, ["BEGIN", "select public._expect(false, 'closed');", "ROLLBACK"])
  })

  it("sends only rollback after the transaction is aborted", async () => {
    const session = new FakeSession("select public._expect")
    await executeRollbackFile(session, suite("select public._expect(false, 'denied');"))
    assert.equal(session.rejectedAfterAbort, 0)
    assert.equal(session.calls.at(-1), "ROLLBACK")
    assert.equal(session.aborted, false)
  })

  it("treats a caught permission failure as a completed statement", async () => {
    const session = new FakeSession()
    const sql = `
do $$
begin
  set local role anon;
  begin
    perform public.create_home_request('accra', 'svc', null, now(), 'a', 'b', null, null);
  exception
    when insufficient_privilege then
      null;
  end;
  reset role;
end
$$;`
    const result = await executeRollbackFile(session, suite(sql))
    assert.equal(result.ok, true)
    assert.deepEqual(session.calls, ["BEGIN", sql, "ROLLBACK"])
  })

  it("stops before begin when migration history or helpers do not match", async () => {
    const session = new FakeSession()
    let reads = 0
    const approved = approvedFiles()
    const report = await runRollbackPlan({
      files: [suite("select 1;")],
      approved,
      session,
      readBaseline: async () => {
        reads += 1
        return baseline(approved, { history: ["20261103000000"] })
      },
    })
    assert.equal(report.ready, false)
    assert.match(report.blocked ?? "", new RegExp(`${localMigrationOrder.length} approved files`))
    assert.equal(reads, 1)
    assert.deepEqual(session.calls, [])
  })

  it("stops before begin when test helpers are already present", async () => {
    const session = new FakeSession()
    const approved = approvedFiles()
    const report = await runRollbackPlan({
      files: [suite("select 1;")],
      approved,
      session,
      readBaseline: async () => baseline(approved, { helperFunctions: ["_expect"] }),
    })
    assert.match(report.blocked ?? "", /helper objects/)
    assert.deepEqual(session.calls, [])
  })

  it("stops after the first failed suite and does not start the next file", async () => {
    const session = new FakeSession("select first")
    const approved = approvedFiles()
    const report = await runRollbackPlan({
      files: [suite("select first;"), suite("select second;")],
      approved,
      session,
      readBaseline: async () => baseline(approved),
    })
    assert.equal(report.completed.length, 0)
    assert.equal(report.failed?.filename, rollbackSuiteOrder[0])
    assert.equal(session.calls.includes("select second;"), false)
    assert.equal(session.calls.filter((call) => call === "ROLLBACK").length, 1)
  })

  it("stops when rollback does not restore the baseline", async () => {
    const session = new FakeSession()
    const approved = approvedFiles()
    let reads = 0
    const report = await runRollbackPlan({
      files: [suite("select first;"), suite("select second;")],
      approved,
      session,
      readBaseline: async () => {
        reads += 1
        return baseline(approved, reads > 1 ? { authUserCount: 4 } : {})
      },
    })
    assert.match(report.blocked ?? "", /auth user count changed/)
    assert.equal(session.calls.includes("select second;"), false)
    assert.equal(baselineDrift(baseline(approved), baseline(approved, { authUserCount: 1 })), "auth user count changed")
  })

  it("keeps baseline queries read-only and refuses an unexpected relation", () => {
    assert.match(catalogSql(), /^select\b/i)
    assert.doesNotMatch(catalogSql(), /\b(insert|update|delete|drop|alter|grant|truncate|commit|rollback)\b/i)
    const counts = countSql(["public.services", "private.staging_migration_ledger"])
    assert.match(counts, /from public\.services/)
    assert.doesNotMatch(counts, /\b(insert|update|delete|drop|alter|grant|truncate|commit|rollback)\b/i)
    assert.throws(() => countSql(["public.services; drop table public.services"]), /unexpected relation/)
  })
})

class FakeSession implements SqlQuerySession {
  calls: string[] = []
  aborted = false
  rejectedAfterAbort = 0
  private failSql: string
  private failRollback: boolean

  constructor(failSql = "", failRollback = false) {
    this.failSql = failSql
    this.failRollback = failRollback
  }

  async query(sql: string) {
    if (this.aborted && !/^\s*rollback\b/i.test(sql)) {
      this.rejectedAfterAbort += 1
      throw new Error("current transaction is aborted, commands ignored until end of transaction block")
    }
    this.calls.push(sql)
    if (/^\s*rollback\b/i.test(sql)) {
      if (this.failRollback) throw new Error("rollback failed")
      this.aborted = false
      return []
    }
    if (this.failSql && sql.includes(this.failSql)) {
      this.aborted = true
      throw new Error("failed: assertion")
    }
    return []
  }
}

function suite(sql: string): RollbackFile {
  return { filename: rollbackSuiteOrder[0], sql }
}

function approvedFiles() {
  return localMigrationOrder.map((filename) => ({ filename, checksum: "ab".repeat(32) }))
}

function baseline(approved: { filename: string; checksum: string }[], patch: Partial<SqlBaseline> = {}): SqlBaseline {
  return {
    databaseName: "postgres",
    currentUser: "postgres",
    sessionUser: "postgres",
    history: localMigrationOrder.map((filename) => filename.slice(0, 14)),
    ledger: approved.map((file) => ({ filename: file.filename, checksum: file.checksum })),
    counts: [{ name: "public.services", rows: 10 }],
    authUserCount: 0,
    helperFunctions: [],
    helperRelations: [],
    grants: [{ object: "public.list_public_professionals", grantee: "anon", privilege: "EXECUTE" }],
    ...patch,
  }
}
