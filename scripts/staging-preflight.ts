import { spawnSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

import { parseEnvFile, assertStagingConfiguration } from "@/lib/supabase/staging"
import { obsoleteBookingFoundation } from "@/lib/supabase/migration-order"
import {
  inspectionSql,
  ledgerSql,
  loadApprovedMigrations,
  parseInspection,
  planStagingMigrations,
  relationsFromMigrations,
  stagingDatabaseTarget,
  stagingSessionConnection,
  type LedgerRow,
} from "@/lib/supabase/staging-migrations"

const root = fileURLToPath(new URL("..", import.meta.url))
const env = parseEnvFile(readFileSync(fileURLToPath(new URL("../.env.staging.local", import.meta.url)), "utf8"))
const files = loadApprovedMigrations(fileURLToPath(new URL("../supabase/migrations/", import.meta.url)))
console.log("Staging migration preflight. No migration will be applied.")
console.log(`Approved migrations: ${files.length}`)
console.log(`Excluded: ${obsoleteBookingFoundation}`)
for (const [name, value] of Object.entries(env)) {
  console.log(name.endsWith("_URL") ? describeEnvValue(name, value) : `${name} present`)
}
const testUrl = env.ALLURE_TEST_SUPABASE_URL?.trim() ?? ""
if (!env.ALLURE_TEST_DATABASE_URL?.trim() && isDatabaseUrl(testUrl)) {
  console.log("ALLURE_TEST_DATABASE_URL is not set.")
  console.log("ALLURE_TEST_SUPABASE_URL holds a database connection for db.grctikutcmstxlqffqgn.supabase.co. It was not opened.")
  console.log("Restore ALLURE_TEST_SUPABASE_URL to the HTTPS project URL and move the connection string to ALLURE_TEST_DATABASE_URL.")
  console.log("No database was contacted.")
  process.exit(1)
}
try {
  assertStagingConfiguration(env)
} catch (error) {
  console.log(error instanceof Error ? error.message : "Staging configuration was rejected.")
  console.log("No database was contacted.")
  process.exit(1)
}
const databaseUrl = env.ALLURE_TEST_DATABASE_URL?.trim() ?? ""
if (!databaseUrl) {
  console.log("Staging database URL is not set.")
  console.log("No database was contacted.")
  process.exitCode = 1
} else {
  const identity = stagingDatabaseTarget({
    ALLURE_TEST_DATABASE_URL: databaseUrl,
    ALLURE_TEST_SUPABASE_URL: env.ALLURE_TEST_SUPABASE_URL,
  })
  const inspection = parseInspection(JSON.parse(queryDatabase(databaseUrl, inspectionSql(relationsFromMigrations(files)))))
  const ledger = inspection.ledgerPresent ? ledgerRows(queryDatabase(databaseUrl, ledgerSql())) : []
  const plan = planStagingMigrations(files, inspection, ledger)
  console.log(`Database project reference: ${identity.ref}`)
  console.log(`Database role: ${inspection.currentUser || "unknown"}`)
  console.log(`Required roles present: ${["anon", "authenticated", "service_role"].every((role) => inspection.roles.includes(role))}`)
  console.log(`Can create in public: ${inspection.createPublic}`)
  console.log(`btree_gist schema: ${inspection.btreeGistSchema ?? "not installed"}`)
  console.log(`Private schema: ${inspection.privateSchema}`)
  console.log(`Migration ledger: ${inspection.ledgerPresent}`)
  console.log(`Hosted migration rows: ${inspection.supabaseMigrationRows ?? "none"}`)
  console.log(`Existing application relations: ${inspection.relations.length === 0 ? "none" : inspection.relations.join(", ")}`)
  console.log(`Completed: ${plan.completed.length}`)
  console.log(`Pending: ${plan.pending.length}`)
  console.log(plan.ready ? "Staging is ready for initial installation." : `Blocked: ${plan.blocked}`)
  console.log("No database writes were made.")
}

function isDatabaseUrl(value: string) {
  try {
    const protocol = new URL(value).protocol
    return protocol === "postgres:" || protocol === "postgresql:"
  } catch {
    return false
  }
}

function describeEnvValue(name: string, value: string) {
  try {
    const url = new URL(value)
    const user = decodeURIComponent(url.username)
    const userRef = user.startsWith("postgres.") ? user.slice("postgres.".length) : ""
    const labels = url.hostname.toLowerCase().split(".")
    const hostRef = labels[0] === "db" ? labels[1] : labels[0]
    return `${name} protocol=${url.protocol} host=${url.hostname} project=${userRef || hostRef || "unknown"} credential=${url.password ? "present" : "absent"}`
  } catch {
    return `${name} is not a URL`
  }
}

function ledgerRows(text: string): LedgerRow[] {
  if (!text.trim()) return []
  return text.split(/\r?\n/).map((line) => {
    const [filename, checksum, appliedAt] = line.split("|")
    return { filename: filename ?? "", checksum: checksum ?? "", appliedAt: appliedAt ?? "" }
  })
}

function queryDatabase(databaseUrl: string, sql: string) {
  if (!/^\s*select\b/i.test(sql)) throw new Error("The staging preflight can only run a read-only query.")
  const connection = stagingSessionConnection(databaseUrl)
  const password = decodeURIComponent(new URL(databaseUrl).password)
  const result = spawnSync(psqlBin(), ["-v", "ON_ERROR_STOP=1", "-At", "-F", "|", "-c", sql], {
    cwd: root,
    encoding: "utf8",
    windowsHide: true,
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
  if (result.status !== 0) {
    throw new Error(redact(`${result.stderr ?? ""}\n${result.stdout ?? ""}`, password) || "The staging database query failed.")
  }
  return result.stdout.trim()
}

function psqlBin() {
  const installed = "C:\\Program Files\\PostgreSQL\\18\\bin\\psql.exe"
  return existsSync(installed) ? installed : "psql"
}

function redact(text: string, password: string) {
  let safe = text.replace(/postgres(?:ql)?:\/\/\S+/gi, "[connection]")
  if (password) safe = safe.split(password).join("[redacted]")
  return safe.replace(/\s+/g, " ").slice(0, 400)
}
