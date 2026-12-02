import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"

import { productionProjectRef } from "@/lib/supabase/isolated"
import { localMigrationOrder } from "@/lib/supabase/migration-order"
import { stagingProjectRef } from "@/lib/supabase/staging"
import { deferredHomeRuns, walkInLaunchRuns, type SqlDatabaseRun } from "@/lib/supabase/sql-suites"
import {
  checksumSql,
  ledgerChecksumAccepted,
  stagingDatabaseTarget,
  type MigrationFile,
} from "@/lib/supabase/staging-migrations"

/** Single-session launch files. Each one runs in its own transaction and is rolled back. */
export const rollbackSuiteOrder = [
  "home_request_api_closed.sql",
  "customer_profiles.sql",
  "manager_management.sql",
  "professional_management.sql",
  "professional_scheduling.sql",
  "professional_transfers.sql",
  "professional_booking.sql",
  "walk_in_booking.sql",
  "walk_in_launch_operations.sql",
] as const

const relationPattern = /^(public|private)\.[a-z_][a-z0-9_]*$/

export type RollbackFile = {
  filename: string
  sql: string
}

export type SqlQuerySession = {
  query(sql: string): Promise<unknown>
}

export type GrantGrant = {
  object: string
  grantee: string
  privilege: string
}

export type SqlBaseline = {
  databaseName: string
  currentUser: string
  sessionUser: string
  history: string[]
  ledger: { filename: string; checksum: string }[]
  counts: { name: string; rows: number }[]
  authUserCount: number
  helperFunctions: string[]
  helperRelations: string[]
  grants: GrantGrant[]
}

/** SQL is needed to accept a pinned historical CRLF ledger row. Without it only the LF digest passes. */
export type ApprovedMigration = Pick<MigrationFile, "filename" | "checksum"> & { sql?: string }

export type HarnessReport = {
  ready: boolean
  blocked: string | null
  completed: string[]
  failed: { filename: string; reason: string } | null
}

export function stagingSqlTarget(env: {
  ALLURE_TEST_DATABASE_URL?: string
  ALLURE_TEST_SUPABASE_URL?: string
}) {
  const target = stagingDatabaseTarget(env)
  if (target.ref !== stagingProjectRef) {
    throw new Error("SQL integration tests must use the staging Supabase database.")
  }
  return target
}

export function transactionControlProblem(sql: string) {
  const text = stripExecutableSql(sql)
  const withoutGset = sql.replace(/\\gset\b/g, " ")
  if (/\\[a-z@]/i.test(withoutGset)) return "The file contains a psql command."
  if (/\b(commit|rollback)\b/i.test(text)) return "The file commits or rolls back its own transaction."
  if (/^\s*begin\s*;/im.test(text)) return "The file opens its own transaction."
  const withoutLocalRole = text.replace(/\bset\s+local\s+role\b/gi, " ")
  if (/\bset\s+role\b/i.test(withoutLocalRole)) {
    return "The file changes the session role outside the transaction."
  }
  return null
}

export function eligibilityProblem(file: RollbackFile) {
  if (!rollbackSuiteOrder.includes(file.filename as (typeof rollbackSuiteOrder)[number])) {
    return `${file.filename} is excluded from the staging rollback harness.`
  }
  return transactionControlProblem(file.sql)
}

export function loadRollbackSuites(testsDirectory: string): RollbackFile[] {
  const byName = new Map(readSqlFiles(testsDirectory).map((file) => [file.filename, file]))
  return rollbackSuiteOrder.map((filename) => {
    const file = byName.get(filename)
    if (!file) throw new Error(`The rollback suite ${filename} is missing.`)
    const problem = eligibilityProblem(file)
    if (problem) throw new Error(problem)
    return file
  })
}

export function excludedSqlFiles(testsDirectory: string) {
  const excluded = new Set<string>(concurrentAndDeferredFiles())
  excluded.add("synthetic_accounts.sql")
  excluded.add("synthetic_catalogue.sql")
  excluded.add("booking_race_setup.sql")
  excluded.add("booking_race_check.sql")
  excluded.add("walk_in_race_check.sql")
  for (const file of readSqlFiles(testsDirectory)) {
    if (!rollbackSuiteOrder.includes(file.filename as (typeof rollbackSuiteOrder)[number])) excluded.add(file.filename)
  }
  return [...excluded].sort()
}

/**
 * Transaction-local settings that autocommit used to discard at each statement.
 * `set_config(..., true)` and `SET LOCAL ROLE` survive for the whole outer
 * transaction. Releasing a savepoint merges those settings upward, and rolling
 * the savepoint back would discard the fixture rows later statements need.
 * The reset runs only after a finished top-level statement, so a function body
 * that calls `private.allow_admin_write()` still sees the setting.
 */
const transactionStateReset = `do $allure_harness_reset$
begin
  perform pg_catalog.set_config('allure.admin_write', null::text, true);
  perform pg_catalog.set_config('request.jwt.claims', null::text, true);
  perform pg_catalog.set_config('request.jwt.claim.sub', null::text, true);
  perform pg_catalog.set_config('request.jwt.claim.role', null::text, true);
  reset role;
end
$allure_harness_reset$;`

/**
 * Top-level statement boundaries, matching psql autocommit.
 * Semicolons inside quotes, comments, and dollar-quoted bodies stay put.
 * `\\gset` ends a statement because psql consumes it in place of a semicolon.
 */
export function topLevelStatements(sql: string) {
  const statements: string[] = []
  const quotes: string[] = []
  let start = 0
  let index = 0
  while (index < sql.length) {
    if (quotes.length > 0) {
      const tag = dollarTagAt(sql, index)
      if (tag) {
        if (tag === quotes[quotes.length - 1]) quotes.pop()
        else quotes.push(tag)
        index += tag.length
        continue
      }
      index += 1
      continue
    }
    if (sql.startsWith("--", index)) {
      const newline = sql.indexOf("\n", index)
      index = newline < 0 ? sql.length : newline + 1
      continue
    }
    if (sql.startsWith("/*", index)) {
      const end = sql.indexOf("*/", index + 2)
      if (end < 0) throw new Error("The file has an unclosed comment.")
      index = end + 2
      continue
    }
    if (sql[index] === "'") {
      index = endQuoted(sql, index, "'")
      continue
    }
    if (sql[index] === '"') {
      index = endQuoted(sql, index, '"')
      continue
    }
    const tag = dollarTagAt(sql, index)
    if (tag) {
      quotes.push(tag)
      index += tag.length
      continue
    }
    if (sql[index] === ";") {
      pushStatement(statements, sql.slice(start, index + 1))
      index += 1
      start = index
      continue
    }
    if (sql[index] === "\\" && /^\\gset\b/.test(sql.slice(index))) {
      const command = /^\\gset\b[^\n]*/.exec(sql.slice(index))
      index += command?.[0].length ?? 5
      pushStatement(statements, sql.slice(start, index))
      start = index
      continue
    }
    index += 1
  }
  if (quotes.length > 0) throw new Error("The file has an unclosed dollar quote.")
  if (executableText(sql.slice(start))) throw new Error("The file has an unterminated SQL statement.")
  return statements
}

/**
 * One psql script. ON_ERROR_STOP stays off so a failed assertion still reaches ROLLBACK.
 * An aborted transaction accepts ROLLBACK and nothing else.
 * Authorization state is cleared between top-level statements and kept inside them.
 */
export function rollbackScript(sql: string) {
  const problem = transactionControlProblem(sql)
  if (problem) throw new Error(problem)
  const body = topLevelStatements(sql).flatMap((statement) => [statement, transactionStateReset])
  return ["\\set ON_ERROR_STOP off", "BEGIN;", ...body, "ROLLBACK;"].join("\n")
}

export function rollbackOutputAssessment(output: string) {
  const lines = output.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
  return {
    failed: lines.some((line) => /^(?:psql:[^:]*:\d+:\s*)?ERROR:/i.test(line)),
    rolledBack: lines.some((line) => line === "ROLLBACK"),
  }
}

/**
 * ON_ERROR_STOP off still leaves ERROR lines in the psql transcript.
 * A missing ROLLBACK stops the run even when psql exits 0.
 */
export function suiteExecutionDecision(output: string, status: number | null) {
  const assessment = rollbackOutputAssessment(output)
  if (!assessment.rolledBack) {
    return { stop: true, passed: false, reason: "rollback was not confirmed" }
  }
  if (assessment.failed || status !== 0) {
    return { stop: true, passed: false, reason: "unexpected SQL error" }
  }
  return { stop: false, passed: true, reason: null }
}

export async function executeRollbackFile(session: SqlQuerySession, file: RollbackFile) {
  const problem = eligibilityProblem(file)
  if (problem) throw new Error(problem)
  await session.query("BEGIN")
  let failure: string | null = null
  try {
    await session.query(file.sql)
  } catch (error) {
    failure = error instanceof Error ? error.message : "SQL suite failed"
  }
  try {
    await session.query("ROLLBACK")
  } catch (error) {
    return {
      ok: false,
      rollbackFailed: true,
      reason: error instanceof Error ? error.message : "rollback failed",
    }
  }
  return { ok: failure === null, rollbackFailed: false, reason: failure }
}

export async function runRollbackPlan(input: {
  files: RollbackFile[]
  approved: ApprovedMigration[]
  readBaseline: () => Promise<SqlBaseline>
  session: SqlQuerySession
}): Promise<HarnessReport> {
  for (const file of input.files) {
    const problem = eligibilityProblem(file)
    if (problem) {
      return { ready: false, blocked: problem, completed: [], failed: null }
    }
  }
  const baseline = await input.readBaseline()
  const blocked = baselineBlocker(baseline, input.approved)
  if (blocked) return { ready: false, blocked, completed: [], failed: null }

  const completed: string[] = []
  for (const file of input.files) {
    const result = await executeRollbackFile(input.session, file)
    if (result.rollbackFailed) {
      return {
        ready: false,
        blocked: `${file.filename} rollback failed. Later suites were not started.`,
        completed,
        failed: { filename: file.filename, reason: result.reason ?? "rollback failed" },
      }
    }
    let after: SqlBaseline
    try {
      after = await input.readBaseline()
    } catch (error) {
      return {
        ready: false,
        blocked: error instanceof Error ? error.message : "Baseline verification failed.",
        completed,
        failed: { filename: file.filename, reason: "Baseline verification failed." },
      }
    }
    const drift = baselineDrift(baseline, after)
    if (drift) {
      return {
        ready: false,
        blocked: `${file.filename} changed staging after rollback: ${drift}`,
        completed,
        failed: { filename: file.filename, reason: drift },
      }
    }
    if (!result.ok) {
      return {
        ready: false,
        blocked: `${file.filename} failed and was rolled back.`,
        completed,
        failed: { filename: file.filename, reason: result.reason ?? "SQL suite failed" },
      }
    }
    completed.push(file.filename)
  }
  return { ready: true, blocked: null, completed, failed: null }
}

export function baselineBlocker(
  baseline: SqlBaseline,
  approved: ApprovedMigration[],
) {
  if (baseline.databaseName !== "postgres") return "Staging SQL tests require the postgres database."
  const identity = `${baseline.currentUser} ${baseline.sessionUser} ${baseline.databaseName}`
  if (identity.includes(productionProjectRef)) return "The connected database session names the production project."
  if (baseline.helperFunctions.length > 0 || baseline.helperRelations.length > 0) {
    return "Staging already has SQL test helper objects."
  }
  const expectedVersions = localMigrationOrder.map((filename) => filename.slice(0, 14))
  if (baseline.history.join("\n") !== expectedVersions.join("\n")) {
    return `Staging migration history is not the ${expectedVersions.length} approved files.`
  }
  if (approved.map((file) => file.filename).join("\n") !== localMigrationOrder.join("\n")) {
    return "The approved migration list is not the staging sequence."
  }
  if (
    baseline.ledger.length !== approved.length ||
    !approved.every((file, index) => ledgerChecksumAccepted(baseline.ledger[index], file))
  ) {
    return `Staging migration ledger does not match the ${expectedVersions.length} approved files.`
  }
  return null
}

export function baselineDrift(before: SqlBaseline, after: SqlBaseline) {
  if (before.history.join("\n") !== after.history.join("\n")) return "migration history changed"
  if (before.ledger.map((row) => `${row.filename}:${row.checksum}`).join("\n") !== after.ledger.map((row) => `${row.filename}:${row.checksum}`).join("\n")) {
    return "migration ledger changed"
  }
  if (before.authUserCount !== after.authUserCount) return "auth user count changed"
  if (fingerprint(before.counts) !== fingerprint(after.counts)) return "application table counts changed"
  if (fingerprint(before.grants) !== fingerprint(after.grants)) return "grants changed"
  if (before.helperFunctions.join("\n") !== after.helperFunctions.join("\n")) return "helper functions changed"
  if (before.helperRelations.join("\n") !== after.helperRelations.join("\n")) return "helper relations changed"
  return null
}

export function approvedChecksums(files: MigrationFile[]): ApprovedMigration[] {
  return files.map((file) => ({
    filename: file.filename,
    checksum: file.checksum || checksumSql(file.sql),
    sql: file.sql,
  }))
}

export function catalogSql() {
  return `
select json_build_object(
  'databaseName', current_database(),
  'currentUser', current_user,
  'sessionUser', session_user,
  'history', coalesce((
    select json_agg(version order by version)
    from supabase_migrations.schema_migrations
  ), '[]'::json),
  'ledger', coalesce((
    select json_agg(json_build_object('filename', filename, 'checksum', checksum) order by applied_at, filename)
    from private.staging_migration_ledger
  ), '[]'::json),
  'authUserCount', (
    xpath('/table/row/n/text()', query_to_xml('select count(*)::bigint as n from auth.users', false, false, ''))
  )[1]::text::bigint,
  'relations', coalesce((
    select json_agg(n.nspname || '.' || relation.relname order by n.nspname, relation.relname)
    from pg_class relation
    join pg_namespace n on n.oid = relation.relnamespace
    where n.nspname in ('public', 'private')
      and relation.relkind in ('r', 'p')
  ), '[]'::json),
  'helperFunctions', coalesce((
    select json_agg(procedure.proname order by procedure.proname)
    from pg_proc procedure
    where procedure.pronamespace = 'public'::regnamespace
      and procedure.proname ~ '^_'
  ), '[]'::json),
  'helperRelations', coalesce((
    select json_agg(relation.relname order by relation.relname)
    from pg_class relation
    where relation.relnamespace = 'public'::regnamespace
      and relation.relname in (
        'race_gate', 'race_ids', 'walk_in_race', 'booking_ids', 'launch_ids',
        'person_ids', 'home_ids', 'home_race', 'home_race_gate'
      )
  ), '[]'::json),
  'grants', coalesce((
    select json_agg(json_build_object(
      'object', namespace.nspname || '.' || procedure.proname,
      'grantee', case when entry.grantee = 0 then 'public' else role.rolname end,
      'privilege', entry.privilege_type
    ) order by namespace.nspname, procedure.proname, entry.grantee, entry.privilege_type)
    from pg_proc procedure
    join pg_namespace namespace on namespace.oid = procedure.pronamespace
    cross join lateral aclexplode(procedure.proacl) entry
    left join pg_roles role on role.oid = entry.grantee
    where namespace.nspname = 'public'
      and procedure.proacl is not null
      and entry.privilege_type = 'EXECUTE'
      and (entry.grantee = 0 or role.rolname in ('anon', 'authenticated', 'service_role'))
  ), '[]'::json)
)::text
`.trim()
}

export function countSql(relations: string[]) {
  if (relations.length === 0) {
    return "select json_build_object('counts', '[]'::json)::text"
  }
  const rows = relations.map((relation) => {
    if (!relationPattern.test(relation)) throw new Error("Staging baseline refused an unexpected relation name.")
    const [schema, name] = relation.split(".")
    return `select '${relation}' as name, count(*)::bigint as rows from ${schema}.${name}`
  })
  return `
select json_build_object(
  'counts', coalesce(json_agg(json_build_object('name', counted.name, 'rows', counted.rows) order by counted.name), '[]'::json)
)::text
from (
${rows.join("\nunion all\n")}
) counted
`.trim()
}

export function parseCatalog(payload: unknown) {
  const record = objectRecord(payload)
  return {
    databaseName: textValue(record.databaseName),
    currentUser: textValue(record.currentUser),
    sessionUser: textValue(record.sessionUser),
    history: stringList(record.history),
    ledger: ledgerList(record.ledger),
    authUserCount: numberValue(record.authUserCount),
    relations: stringList(record.relations),
    helperFunctions: stringList(record.helperFunctions),
    helperRelations: stringList(record.helperRelations),
    grants: grantList(record.grants),
  }
}

export function parseCounts(payload: unknown) {
  const record = objectRecord(payload)
  const counts = Array.isArray(record.counts) ? record.counts : []
  return counts.map((item) => {
    const row = objectRecord(item)
    return { name: textValue(row.name), rows: numberValue(row.rows) }
  })
}

export function combineBaseline(
  catalog: ReturnType<typeof parseCatalog>,
  counts: { name: string; rows: number }[],
): SqlBaseline {
  return {
    databaseName: catalog.databaseName,
    currentUser: catalog.currentUser,
    sessionUser: catalog.sessionUser,
    history: catalog.history,
    ledger: catalog.ledger,
    counts,
    authUserCount: catalog.authUserCount,
    helperFunctions: catalog.helperFunctions,
    helperRelations: catalog.helperRelations,
    grants: catalog.grants,
  }
}

function concurrentAndDeferredFiles() {
  const names: string[] = []
  for (const run of [...walkInLaunchRuns, ...deferredHomeRuns] as SqlDatabaseRun[]) {
    for (const step of run.steps) {
      if ("concurrent" in step) names.push(...step.concurrent)
      else if (step.file.startsWith("deferred/")) names.push(step.file)
    }
  }
  for (const run of deferredHomeRuns) {
    for (const step of run.steps) {
      if ("file" in step) names.push(step.file)
    }
  }
  return names
}

function readSqlFiles(testsDirectory: string): RollbackFile[] {
  const files: RollbackFile[] = []
  const visit = (directory: string, prefix: string) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name
      if (entry.isDirectory()) visit(join(directory, entry.name), relative)
      else if (entry.name.endsWith(".sql")) {
        files.push({ filename: relative.replaceAll("\\", "/"), sql: readFileSync(join(directory, entry.name), "utf8") })
      }
    }
  }
  visit(testsDirectory, "")
  return files
}

function pushStatement(statements: string[], raw: string) {
  if (executableText(raw)) statements.push(raw.trim())
}

function executableText(sql: string) {
  return stripExecutableSql(sql).trim().length > 0
}

function dollarTagAt(sql: string, index: number) {
  if (sql[index] !== "$") return null
  let end = index + 1
  while (end < sql.length && /[A-Za-z0-9_]/.test(sql[end])) end += 1
  if (sql[end] !== "$") return null
  return sql.slice(index, end + 1)
}

function endQuoted(sql: string, index: number, quote: "'" | '"') {
  let cursor = index + 1
  while (cursor < sql.length) {
    if (sql[cursor] === quote && sql[cursor + 1] === quote) {
      cursor += 2
      continue
    }
    if (sql[cursor] === quote) return cursor + 1
    cursor += 1
  }
  throw new Error(quote === "'" ? "The file has an unclosed string." : "The file has an unclosed identifier.")
}

function stripExecutableSql(sql: string) {
  const withoutComments = sql.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/--.*$/gm, " ")
  const withoutDollar = withoutComments.replace(/\$([A-Za-z0-9_]*)\$[\s\S]*?\$\1\$/g, " ")
  return withoutDollar.replace(/'(?:''|[^'])*'/g, " ")
}

function fingerprint(value: unknown) {
  return JSON.stringify(value)
}

function objectRecord(value: unknown) {
  if (!value || typeof value !== "object") throw new Error("Staging baseline did not return a database result.")
  return value as Record<string, unknown>
}

function textValue(value: unknown) {
  return typeof value === "string" ? value : ""
}

function numberValue(value: unknown) {
  return typeof value === "number" ? value : Number(value ?? 0)
}

function stringList(value: unknown) {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is string => typeof item === "string")
}

function ledgerList(value: unknown) {
  if (!Array.isArray(value)) return []
  return value.map((item) => {
    const row = objectRecord(item)
    return { filename: textValue(row.filename), checksum: textValue(row.checksum) }
  })
}

function grantList(value: unknown): GrantGrant[] {
  if (!Array.isArray(value)) return []
  return value.map((item) => {
    const row = objectRecord(item)
    return {
      object: textValue(row.object),
      grantee: textValue(row.grantee),
      privilege: textValue(row.privilege),
    }
  })
}
