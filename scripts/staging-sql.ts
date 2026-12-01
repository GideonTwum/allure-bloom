import { spawnSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

import { parseEnvFile, stagingProjectRef } from "@/lib/supabase/staging"
import { loadApprovedMigrations, stagingSessionConnection } from "@/lib/supabase/staging-migrations"
import {
  approvedChecksums,
  baselineBlocker,
  baselineDrift,
  catalogSql,
  combineBaseline,
  countSql,
  excludedSqlFiles,
  loadRollbackSuites,
  parseCatalog,
  parseCounts,
  rollbackScript,
  suiteExecutionDecision,
  stagingSqlTarget,
  topLevelStatements,
  type SqlBaseline,
} from "@/lib/supabase/sql-harness"

const root = fileURLToPath(new URL("..", import.meta.url))
const testsDirectory = fileURLToPath(new URL("../supabase/tests/", import.meta.url))
const migrationsDirectory = fileURLToPath(new URL("../supabase/migrations/", import.meta.url))
const execute = process.argv.includes("--execute")
const files = loadRollbackSuites(testsDirectory)
const excluded = excludedSqlFiles(testsDirectory)

console.log(execute ? "Staging SQL rollback run." : "Staging SQL rollback plan. No database will be contacted.")
console.log(`Destination reference: ${stagingProjectRef}`)
console.log("Eligible rollback suites:")
for (const [index, file] of files.entries()) console.log(`${index + 1}. ${file.filename}`)
console.log(`Excluded suites: ${excluded.length}`)
for (const filename of excluded) console.log(`- ${filename}`)
const statementCount = files.reduce((total, file) => total + topLevelStatements(file.sql).length, 0)
for (const file of files) rollbackScript(file.sql)
console.log(
  `Transaction-state isolation: reset allure.admin_write, request JWT claims, and SET LOCAL ROLE after each of ${statementCount} top-level statements.`,
)
if (!execute) {
  console.log("Pass --execute only after a separate approval to run these suites on staging.")
  process.exit(0)
}

const env = parseEnvFile(readFileSync(fileURLToPath(new URL("../.env.staging.local", import.meta.url)), "utf8"))
const databaseUrl = env.ALLURE_TEST_DATABASE_URL?.trim() ?? ""
stagingSqlTarget({
  ALLURE_TEST_DATABASE_URL: databaseUrl,
  ALLURE_TEST_SUPABASE_URL: env.ALLURE_TEST_SUPABASE_URL,
})
const approved = approvedChecksums(loadApprovedMigrations(migrationsDirectory))
const baseline = readBaseline(databaseUrl)
const blocked = baselineBlocker(baseline, approved)
if (blocked) {
  console.log(`Blocked: ${blocked}`)
  console.log("No SQL suite was started.")
  process.exit(1)
}

for (const file of files) {
  const applied = runPsql(databaseUrl, rollbackScript(file.sql), false)
  const output = `${applied.stderr ?? ""}\n${applied.stdout ?? ""}`
  const decision = suiteExecutionDecision(output, applied.status)
  if (!decision.passed && decision.reason === "rollback was not confirmed") {
    console.log(`Blocked: ${file.filename} rollback failed. Later suites were not started.`)
    process.exit(1)
  }
  const after = readBaseline(databaseUrl)
  const drift = baselineDrift(baseline, after)
  if (drift) {
    console.log(`Blocked: ${file.filename} changed staging after rollback: ${drift}`)
    process.exit(1)
  }
  if (!decision.passed) {
    console.log(`Stopped: ${file.filename} failed and was rolled back.`)
    process.exit(1)
  }
  console.log(`Rolled back ${file.filename}`)
}
console.log("Eligible staging SQL suites matched the baseline after rollback.")

function readBaseline(databaseUrl: string): SqlBaseline {
  const catalog = parseCatalog(JSON.parse(queryDatabase(databaseUrl, catalogSql())))
  const counts = parseCounts(JSON.parse(queryDatabase(databaseUrl, countSql(catalog.relations))))
  return combineBaseline(catalog, counts)
}

function queryDatabase(databaseUrl: string, sql: string) {
  if (!/^\s*select\b/i.test(sql)) throw new Error("The staging SQL harness can only inspect with a read-only query.")
  const result = runPsql(databaseUrl, sql, true)
  if (result.status !== 0) process.exit(result.status ?? 1)
  return result.stdout.trim()
}

function runPsql(databaseUrl: string, sql: string, tuplesOnly: boolean) {
  const connection = stagingSessionConnection(databaseUrl)
  const password = decodeURIComponent(new URL(databaseUrl).password)
  const args = tuplesOnly
    ? ["-v", "ON_ERROR_STOP=1", "-At", "-f", "-"]
    : ["-v", "ON_ERROR_STOP=0", "-f", "-"]
  const result = spawnSync(psqlBin(), args, {
    cwd: root,
    encoding: "utf8",
    windowsHide: true,
    input: sql,
    env: {
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
      NODE_ENV: process.env.NODE_ENV ?? "production",
      PGHOST: connection.host,
      PGPORT: connection.port,
      PGUSER: connection.user,
      PGPASSWORD: password,
      PGDATABASE: connection.database,
      PGSSLMODE: connection.sslmode,
    },
  })
  const output = redact(`${result.stderr ?? ""}\n${result.stdout ?? ""}`, password, connection.host).trim()
  if (!tuplesOnly && output) console.log(output)
  if (tuplesOnly && result.status !== 0 && output) console.log(output)
  return result
}

function psqlBin() {
  const installed = "C:\\Program Files\\PostgreSQL\\18\\bin\\psql.exe"
  return existsSync(installed) ? installed : "psql"
}

function redact(text: string, password: string, host: string) {
  let safe = text.replace(/postgres(?:ql)?:\/\/\S+/gi, "[connection]")
  if (password) safe = safe.split(password).join("[redacted]")
  if (host) safe = safe.split(host).join("[staging-host]")
  return safe.replace(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g, "[address]")
}
