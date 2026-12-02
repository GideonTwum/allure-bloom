import { createHash } from "node:crypto"
import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"

import { isProductionSupabaseTarget, supabaseProjectIdentity } from "@/lib/supabase/isolated"
import { localMigrationOrder, obsoleteBookingFoundation } from "@/lib/supabase/migration-order"
import { stagingProjectRef } from "@/lib/supabase/staging"

/** Distinct from the professional and admin advisory locks. Held for one session. */
export const stagingMigrationLockKey = 4811206105000

const requiredRoles = ["anon", "authenticated", "service_role"]
const filenamePattern = /^\d{14}_[a-z0-9_]+\.sql$/
const relationPattern = /^(public|private)\.[a-z0-9_]+$/
const sessionPoolerHost = /^aws-[0-9]+-[a-z]{2}(?:-[a-z0-9]+)+-[0-9]+\.pooler\.supabase\.com$/
const encryptedSslModes = new Set(["require", "verify-ca", "verify-full"])

export type StagingSessionConnection = {
  host: string
  port: "5432"
  user: string
  database: string
  sslmode: "require" | "verify-ca" | "verify-full"
}

export type MigrationFile = {
  filename: string
  sql: string
  checksum: string
}

export type LedgerRow = {
  filename: string
  checksum: string
  appliedAt: string
}

export type StagingInspection = {
  currentUser: string
  roles: string[]
  btreeGistSchema: string | null
  createPublic: boolean
  privateSchema: boolean
  ledgerPresent: boolean
  supabaseMigrationRows: number | null
  relations: string[]
  authUsers: boolean
  authUid: boolean
  authJwt: boolean
  historyColumns: string[]
  historyRequired: string[]
  sessionUser: string
  databaseName: string
  backendUser: string
  searchPath: string
  otherRelations: string[]
  extensions: string[]
  uuidGenerator: boolean
  authUserCount: number | null
}

export type MigrationPlan = {
  ready: boolean
  blocked: string | null
  firstInstall: boolean
  completed: LedgerRow[]
  pending: MigrationFile[]
}

export type MigrationReport = {
  targetRef: string
  completed: LedgerRow[]
  pending: { filename: string; checksum: string }[]
  failed: { filename: string; reason: string } | null
  blocked: string | null
}

export type MigrationSession = {
  query(sql: string): Promise<Record<string, unknown>[]>
  transaction(sql: string): Promise<void>
  close(): Promise<void>
}

/**
 * Migration integrity digests are LF-canonical (git blob bytes), not Windows CRLF
 * checkout bytes. Normalization applies only to the digest input; callers keep their
 * original SQL string for execution.
 */
export function checksumSql(sql: string) {
  const canonical = sql.replace(/\r\n/g, "\n").replace(/\r/g, "\n")
  return createHash("sha256").update(canonical).digest("hex")
}

/**
 * Closed list. These eight staging ledger rows were recorded from CRLF files before
 * digests became LF-canonical. Both digests are pinned, never computed from the
 * current file. New migrations must record the LF digest; do not add entries.
 */
export const historicalCrlfLedgerChecksums = [
  {
    filename: "20261103000000_service_catalogue.sql",
    ledgerCrlfSha256: "376479527adf067962f8d4337a0fcabb59ca412563c0610f9f4e246206c324a4",
    approvedLfSha256: "6c23c3ee7a8b80679919aeda5f9d004d0d8c474ab6242e443c2b098ec048f6e7",
  },
  {
    filename: "20261106100000_branch_configuration.sql",
    ledgerCrlfSha256: "e84eff8cbebbb37f0e590a5de945a6d8e9418c4d19f233aedbdeccbdb905c272",
    approvedLfSha256: "169b0d9af1fa2347171c3f2b1e5fc268294c4f566ba8f54ecbbfc397f02364d0",
  },
  {
    filename: "20261106103000_admin_access.sql",
    ledgerCrlfSha256: "2ce095a32192767667f0d951ff8aa8c72ca364d1d835b76489ca53453264d258",
    approvedLfSha256: "9ec79984428bdce228281d4384792f363ed5c6279c9c977625fa2cf26d30bb0c",
  },
  {
    filename: "20261106104500_service_management.sql",
    ledgerCrlfSha256: "d16db6b20dd7a02963714cb913ce00f7cdf846611bfaa8f2f2816c678d5f6ef1",
    approvedLfSha256: "fb7bb038ed61b2b938c728cfe251873d0a46d9ee998407ffa1ad87886f1978fc",
  },
  {
    filename: "20261111090922_professional_transfers.sql",
    ledgerCrlfSha256: "025a45c4947daca5cff8069e6bf4c42f971fed913a8eb097d0c39c71b03de8c5",
    approvedLfSha256: "eb3fa0db624ba68f5db00c4612c2ba43e74e0a8a0eaa3ae8b56344afd49faf10",
  },
  {
    filename: "20261111135940_shared_booking_foundation.sql",
    ledgerCrlfSha256: "9149b0ec7968322183da9665dff336d0e3eadd89913a7e7823f9ad7eda8f663c",
    approvedLfSha256: "aa4c04d51b58042e7e568be9bb902e38260f77260862e2fdb3b049b710a6d00c",
  },
  {
    filename: "20261111144820_home_service_approval_reservation.sql",
    ledgerCrlfSha256: "94883459e04c9e6870f833233cb13a6423555349b7c58bae88be96a73169f1ea",
    approvedLfSha256: "e9488fbe9287c4c5731fcadc7103a28feb1a1b2d0302696ab5aae3d527b22dd8",
  },
  {
    filename: "20261111151305_walk_in_booking_confirmation.sql",
    ledgerCrlfSha256: "8bde54bf72eca0377af2071fba2134a4685476236d5523ee4a8bcbeb6e834b65",
    approvedLfSha256: "d2252b4e4aad7673040fcc16e5a7e126f326832c2c3b14579bcb3c2017ffa24a",
  },
] as const

/**
 * The one rule for comparing a ledger row with its approved file. The LF digest is
 * accepted. A CRLF digest is accepted only for a pinned historical row whose file
 * still has the approved content. Everything else, including missing SQL, is refused.
 */
export function ledgerChecksumAccepted(
  row: Pick<LedgerRow, "filename" | "checksum">,
  file: Pick<MigrationFile, "filename" | "checksum"> & { sql?: string },
) {
  if (row.filename !== file.filename) return false
  if (!(localMigrationOrder as readonly string[]).includes(file.filename)) return false
  if (row.checksum === file.checksum) return true
  const pinned = historicalCrlfLedgerChecksums.find((entry) => entry.filename === file.filename)
  if (!pinned || file.sql === undefined) return false
  const crlfSql = file.sql.replace(/\r\n/g, "\n").replace(/\r/g, "\n").replace(/\n/g, "\r\n")
  return (
    row.checksum === pinned.ledgerCrlfSha256 &&
    file.checksum === pinned.approvedLfSha256 &&
    checksumSql(file.sql) === pinned.approvedLfSha256 &&
    createHash("sha256").update(crlfSql).digest("hex") === pinned.ledgerCrlfSha256
  )
}

/**
 * The database URL that will actually be opened. A session variable is not consulted.
 * DATABASE_URL and other inherited names are not arguments and cannot be substituted.
 */
export function stagingDatabaseTarget(env: {
  ALLURE_TEST_DATABASE_URL?: string
  ALLURE_TEST_SUPABASE_URL?: string
}) {
  const databaseUrl = env.ALLURE_TEST_DATABASE_URL?.trim() ?? ""
  if (!databaseUrl) {
    throw new Error("Staging migrations require ALLURE_TEST_DATABASE_URL. No database was contacted.")
  }
  const database = supabaseProjectIdentity(databaseUrl)
  if (database.local || database.ref !== stagingProjectRef) {
    throw new Error("Staging migrations must use the staging Supabase database.")
  }
  stagingSessionConnection(databaseUrl)
  const authUrl = env.ALLURE_TEST_SUPABASE_URL?.trim() ?? ""
  if (!authUrl) throw new Error("Staging migrations require ALLURE_TEST_SUPABASE_URL.")
  const auth = supabaseProjectIdentity(authUrl)
  if (auth.ref !== database.ref) throw new Error("The database URL and the Auth URL are different projects.")
  return database
}

/**
 * Direct `db.<project>.supabase.co` or the IPv4 session pooler on port 5432.
 * Transaction mode uses port 6543 and cannot hold the migration session lock.
 * The returned fields never include the password or the connection string.
 */
export function stagingSessionConnection(databaseUrl: string): StagingSessionConnection {
  const trimmed = databaseUrl.trim()
  if (!trimmed) {
    throw new Error("Staging migrations require ALLURE_TEST_DATABASE_URL. No database was contacted.")
  }
  if (isProductionSupabaseTarget(trimmed)) {
    throw new Error("Test operations refuse the production Supabase project.")
  }
  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    throw new Error("The test Supabase URL is not valid.")
  }
  if (url.protocol !== "postgres:" && url.protocol !== "postgresql:") {
    throw new Error("Staging migrations require a PostgreSQL connection.")
  }
  const host = url.hostname.toLowerCase()
  const user = decodeURIComponent(url.username)
  const sslmode = url.searchParams.get("sslmode")?.toLowerCase() ?? ""
  if (!encryptedSslModes.has(sslmode)) {
    throw new Error("Staging migrations require an encrypted database connection.")
  }
  if (url.port === "6543") {
    throw new Error("Staging migrations cannot use the transaction pooler.")
  }
  if (url.port !== "5432") {
    throw new Error("Staging migrations require a session connection on port 5432.")
  }
  const directHost = `db.${stagingProjectRef}.supabase.co`
  const sessionUser = `postgres.${stagingProjectRef}`
  if (host.endsWith(".pooler.supabase.com")) {
    if (!sessionPoolerHost.test(host) || user !== sessionUser) {
      throw new Error("Staging migrations require a Supabase session pooler for the staging project.")
    }
  } else if (host !== directHost || (user !== "postgres" && user !== sessionUser)) {
    throw new Error("Staging migrations require the direct database host or the session pooler.")
  }
  const database = url.pathname.replace(/^\//, "")
  if (database !== "postgres") {
    throw new Error("Staging migrations require the postgres database.")
  }
  return {
    host,
    port: "5432",
    user,
    database,
    sslmode: sslmode as StagingSessionConnection["sslmode"],
  }
}

export function loadApprovedMigrations(directory: string): MigrationFile[] {
  const present = readdirSync(directory)
    .filter((name) => name.endsWith(".sql"))
    .sort()
  if (!present.includes(obsoleteBookingFoundation)) {
    throw new Error("The obsolete booking foundation file is missing from the migration directory.")
  }
  const approved = present.filter((name) => name !== obsoleteBookingFoundation)
  if (approved.join("\n") !== localMigrationOrder.join("\n")) {
    throw new Error("The staging migration sequence does not match the approved files.")
  }
  return localMigrationOrder.map((filename) => {
    const sql = readFileSync(join(directory, filename), "utf8")
    return { filename, sql, checksum: checksumSql(sql) }
  })
}

export function relationsFromMigrations(files: MigrationFile[]) {
  const names = new Set<string>()
  for (const file of files) {
    if (file.filename === obsoleteBookingFoundation) {
      throw new Error("The obsolete booking foundation cannot be inspected as an approved migration.")
    }
    for (const match of file.sql.matchAll(/create table(?: if not exists)?\s+((?:public|private)\.[a-z0-9_]+)/gi)) {
      names.add(match[1].toLowerCase())
    }
  }
  return [...names]
}

export function inspectionSql(relations: string[]) {
  const values = relations.map((relation) => {
    if (!relationPattern.test(relation)) throw new Error("Staging inspection refused an unexpected relation name.")
    return `('${relation}')`
  })
  return `
select json_build_object(
  'currentUser', current_user,
  'roles', coalesce((
    select json_agg(rolname order by rolname)
    from pg_roles
    where rolname in ('anon', 'authenticated', 'service_role')
  ), '[]'::json),
  'btreeGistSchema', (
    select n.nspname
    from pg_extension extension
    join pg_namespace n on n.oid = extension.extnamespace
    where extension.extname = 'btree_gist'
  ),
  'createPublic', has_schema_privilege(current_user, 'public', 'CREATE'),
  'privateSchema', exists(select 1 from pg_namespace where nspname = 'private'),
  'ledgerPresent', to_regclass('private.staging_migration_ledger') is not null,
  'supabaseMigrationRows', case
    when to_regclass('supabase_migrations.schema_migrations') is null then null
    else (
      xpath(
        '/table/row/n/text()',
        query_to_xml(
          'select count(*)::bigint as n from supabase_migrations.schema_migrations',
          false,
          false,
          ''
        )
      )
    )[1]::text::bigint
  end,
  'relations', coalesce((
    select json_agg(wanted.name order by wanted.name)
    from (values ${values.join(", ")}) as wanted(name)
    where to_regclass(wanted.name) is not null
  ), '[]'::json),
  'authUsers', to_regclass('auth.users') is not null,
  'authUid', to_regprocedure('auth.uid()') is not null,
  'authJwt', to_regprocedure('auth.jwt()') is not null,
  'historyColumns', coalesce((
    select json_agg(attribute.attname order by attribute.attnum)
    from pg_attribute attribute
    where attribute.attrelid = to_regclass('supabase_migrations.schema_migrations')
      and attribute.attnum > 0
      and not attribute.attisdropped
  ), '[]'::json),
  'historyRequired', coalesce((
    select json_agg(attribute.attname order by attribute.attnum)
    from pg_attribute attribute
    where attribute.attrelid = to_regclass('supabase_migrations.schema_migrations')
      and attribute.attnum > 0
      and not attribute.attisdropped
      and attribute.attnotnull
      and not attribute.atthasdef
  ), '[]'::json),
  'sessionUser', session_user,
  'databaseName', current_database(),
  'backendUser', coalesce((
    select activity.usename::text
    from pg_stat_activity activity
    where activity.pid = pg_backend_pid()
  ), ''),
  'searchPath', current_setting('search_path'),
  'otherRelations', coalesce((
    select json_agg(n.nspname || '.' || relation.relname order by n.nspname, relation.relname)
    from pg_class relation
    join pg_namespace n on n.oid = relation.relnamespace
    where n.nspname in ('public', 'private')
      and relation.relkind in ('r', 'p', 'v', 'm', 'f')
      and (n.nspname || '.' || relation.relname) not in (select wanted.name from (values ${values.join(", ")}) as wanted(name))
  ), '[]'::json),
  'extensions', coalesce((
    select json_agg(extension.extname order by extension.extname)
    from pg_extension extension
    where extension.extname in ('btree_gist', 'pgcrypto', 'uuid-ossp')
  ), '[]'::json),
  'uuidGenerator', to_regprocedure('gen_random_uuid()') is not null,
  'authUserCount', case
    when to_regclass('auth.users') is null then null
    else (
      xpath(
        '/table/row/n/text()',
        query_to_xml('select count(*)::bigint as n from auth.users', false, false, '')
      )
    )[1]::text::bigint
  end
)::text
`.trim()
}

export function parseInspection(payload: unknown): StagingInspection {
  if (!payload || typeof payload !== "object") throw new Error("Staging inspection did not return a database result.")
  const record = payload as Record<string, unknown>
  const rows = record.supabaseMigrationRows
  return {
    currentUser: typeof record.currentUser === "string" ? record.currentUser : "",
    roles: stringList(record.roles),
    btreeGistSchema: typeof record.btreeGistSchema === "string" ? record.btreeGistSchema : null,
    createPublic: record.createPublic === true,
    privateSchema: record.privateSchema === true,
    ledgerPresent: record.ledgerPresent === true,
    supabaseMigrationRows: rows === null || rows === undefined ? null : Number(rows),
    relations: stringList(record.relations),
    authUsers: record.authUsers === true,
    authUid: record.authUid === true,
    authJwt: record.authJwt === true,
    historyColumns: stringList(record.historyColumns),
    historyRequired: stringList(record.historyRequired),
    sessionUser: typeof record.sessionUser === "string" ? record.sessionUser : "",
    databaseName: typeof record.databaseName === "string" ? record.databaseName : "",
    backendUser: typeof record.backendUser === "string" ? record.backendUser : "",
    searchPath: typeof record.searchPath === "string" ? record.searchPath : "",
    otherRelations: stringList(record.otherRelations),
    extensions: stringList(record.extensions),
    uuidGenerator: record.uuidGenerator === true,
    authUserCount: record.authUserCount === null || record.authUserCount === undefined ? null : Number(record.authUserCount),
  }
}

export function ledgerSql() {
  return "select filename, checksum, applied_at from private.staging_migration_ledger order by applied_at, filename"
}

export function planStagingMigrations(
  files: MigrationFile[],
  inspection: StagingInspection,
  ledger: LedgerRow[],
): MigrationPlan {
  assertApprovedFiles(files)
  const blockedByShape = shapeBlocker(inspection, ledger)
  const sequence = sequenceState(files, ledger)
  const privilege = privilegeBlocker(inspection)
  const history = historyBlocker(inspection)
  const installing = sequence.blocked === null && sequence.completed < files.length
  const blocked = blockedByShape ?? sequence.blocked ?? (installing ? privilege ?? history : null)
  return {
    ready: blocked === null,
    blocked,
    firstInstall: blocked === null && !inspection.ledgerPresent,
    completed: ledger.slice(0, sequence.completed),
    pending: files.slice(sequence.completed),
  }
}

export function createLedgerSql(createHistory = false) {
  const history = createHistory
    ? `
CREATE SCHEMA IF NOT EXISTS supabase_migrations;
CREATE TABLE IF NOT EXISTS supabase_migrations.schema_migrations (
  version text PRIMARY KEY,
  name text,
  statements text[]
);
REVOKE ALL ON TABLE supabase_migrations.schema_migrations FROM PUBLIC, anon, authenticated, service_role;
`
    : ""
  return `
CREATE SCHEMA private;
REVOKE ALL ON SCHEMA private FROM PUBLIC;
REVOKE ALL ON SCHEMA private FROM anon, authenticated, service_role;
CREATE TABLE private.staging_migration_ledger (
  filename text PRIMARY KEY,
  checksum text NOT NULL,
  applied_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
REVOKE ALL ON TABLE private.staging_migration_ledger FROM PUBLIC, anon, authenticated, service_role;
${history}`.trim()
}

export function migrationTransaction(file: MigrationFile, historyColumns: readonly string[] = []) {
  assertMigrationFilename(file.filename)
  if (!/^[a-f0-9]{64}$/.test(file.checksum)) throw new Error("A staging migration checksum is invalid.")
  if (hasTransactionControl(file.sql)) {
    throw new Error("A staging migration must not commit or roll back its own transaction.")
  }
  return `
BEGIN;
${file.sql.trim()}
INSERT INTO private.staging_migration_ledger (filename, checksum, applied_at)
VALUES ('${file.filename}', '${file.checksum}', clock_timestamp());
${historyInsert(file, historyColumns)}
COMMIT;
`.trim()
}

export function historyInsert(file: MigrationFile, historyColumns: readonly string[]) {
  const match = /^(\d{14})_(.+)\.sql$/.exec(file.filename)
  if (!match) throw new Error("A staging migration filename is not approved.")
  const columns = historyColumns.length === 0 ? ["version", "name", "statements"] : [...historyColumns]
  const allowed = new Set(["version", "name", "statements"])
  const selected = columns.filter((column) => allowed.has(column))
  if (!selected.includes("version")) throw new Error("Staging migration history has no version column.")
  const tag = `allure_${file.checksum.slice(0, 16)}`
  if (file.sql.includes(`$${tag}$`)) throw new Error("A staging migration cannot be stored in history safely.")
  const values = selected.map((column) => {
    if (column === "version") return `'${match[1]}'`
    if (column === "name") return `'${match[2]}'`
    return `ARRAY[$${tag}$${file.sql.trim()}$${tag}$]::text[]`
  })
  return `INSERT INTO supabase_migrations.schema_migrations (${selected.join(", ")}) VALUES (${values.join(", ")});`
}

/**
 * Applies pending migrations on an already verified staging session.
 * Each file and its ledger row share one transaction. The next file is not started after a failure.
 */
export async function applyStagingMigrations(
  env: { ALLURE_TEST_DATABASE_URL?: string; ALLURE_TEST_SUPABASE_URL?: string },
  files: MigrationFile[],
  inspection: StagingInspection,
  ledger: LedgerRow[],
  session: MigrationSession,
): Promise<MigrationReport> {
  const target = stagingDatabaseTarget(env)
  const plan = planStagingMigrations(files, inspection, ledger)
  const report = emptyReport(target.ref, plan)
  if (!plan.ready || plan.blocked) {
    report.blocked = plan.blocked ?? "Staging is not ready for migrations."
    return report
  }

  const locked = await session.query(`select pg_try_advisory_lock(${stagingMigrationLockKey}) as locked`)
  if (locked[0]?.locked !== true) {
    report.blocked = "Another staging migration runner holds the lock."
    return report
  }

  try {
    if (plan.firstInstall) {
      try {
        await session.transaction(transactionSql(createLedgerSql(inspection.historyColumns.length === 0)))
      } catch (error) {
        report.failed = {
          filename: "private.staging_migration_ledger",
          reason: error instanceof Error ? error.message : "migration failed",
        }
        return report
      }
    }
    for (const file of plan.pending) {
      try {
        await session.transaction(
          migrationTransaction(file, inspection.historyColumns.length === 0 ? [] : inspection.historyColumns),
        )
        report.completed.push({ filename: file.filename, checksum: file.checksum, appliedAt: "committed" })
        report.pending = report.pending.filter((pending) => pending.filename !== file.filename)
      } catch (error) {
        report.failed = { filename: file.filename, reason: error instanceof Error ? error.message : "migration failed" }
        report.pending = report.pending.filter((pending) => pending.filename !== file.filename)
        break
      }
    }
    return report
  } finally {
    await session.query(`select pg_advisory_unlock(${stagingMigrationLockKey})`)
  }
}

/** One session script. Each migration commits before the next file starts. */
export function stagingApplyScript(files: MigrationFile[], inspection: StagingInspection, ledger: LedgerRow[]) {
  const plan = planStagingMigrations(files, inspection, ledger)
  if (!plan.ready || plan.blocked) throw new Error(plan.blocked ?? "Staging is not ready for migrations.")
  const historyColumns = inspection.historyColumns.length === 0 ? [] : inspection.historyColumns
  const parts = [
    `do $$ begin if not pg_try_advisory_lock(${stagingMigrationLockKey}) then raise exception 'Another staging migration runner holds the lock.'; end if; end $$;`,
  ]
  if (plan.firstInstall) parts.push(transactionSql(createLedgerSql(inspection.historyColumns.length === 0)))
  for (const file of plan.pending) parts.push(migrationTransaction(file, historyColumns))
  parts.push(`select pg_advisory_unlock(${stagingMigrationLockKey});`)
  return parts.join("\n\n")
}

export function transactionSql(body: string) {
  if (hasTransactionControl(body)) {
    throw new Error("A staging migration must not commit or roll back its own transaction.")
  }
  return `BEGIN;\n${body.trim()}\nCOMMIT;`
}

function hasTransactionControl(sql: string) {
  const withoutComments = sql.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/--.*$/gm, " ")
  return /\b(commit|rollback)\b/i.test(withoutComments)
}

function stringList(value: unknown) {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is string => typeof item === "string")
}

function assertApprovedFiles(files: MigrationFile[]) {
  const names = files.map((file) => file.filename)
  if (names.includes(obsoleteBookingFoundation)) {
    throw new Error("The obsolete booking foundation is excluded from staging migrations.")
  }
  if (names.join("\n") !== localMigrationOrder.join("\n")) {
    throw new Error("Staging migrations must use the approved sequence.")
  }
}

function assertMigrationFilename(filename: string) {
  if (filename === obsoleteBookingFoundation || !filenamePattern.test(filename)) {
    throw new Error("A staging migration filename is not approved.")
  }
}

function shapeBlocker(inspection: StagingInspection, ledger: LedgerRow[]) {
  const untracked =
    !inspection.ledgerPresent &&
    (inspection.relations.length > 0 ||
      inspection.otherRelations.length > 0 ||
      inspection.privateSchema ||
      (inspection.supabaseMigrationRows ?? 0) > 0)
  if (untracked) return "Existing staging objects are not recorded in the migration ledger."
  if (inspection.ledgerPresent && ledger.length === 0 && inspection.relations.length > 0) {
    return "Existing staging objects are not recorded in the migration ledger."
  }
  return null
}

function privilegeBlocker(inspection: StagingInspection) {
  const roles = new Set(inspection.roles)
  if (requiredRoles.some((role) => !roles.has(role))) return "Staging is missing anon, authenticated, or service_role."
  if (!inspection.authUsers || !inspection.authUid || !inspection.authJwt) {
    return "Staging is missing auth.users, auth.uid(), or auth.jwt()."
  }
  if (!inspection.createPublic) return "The staging database user cannot create objects in public."
  if (!inspection.uuidGenerator) return "Staging cannot resolve gen_random_uuid()."
  return null
}

function historyBlocker(inspection: StagingInspection) {
  if (inspection.historyColumns.length === 0) return null
  const allowed = new Set(["version", "name", "statements"])
  if (!inspection.historyColumns.includes("version")) return "Staging migration history has no version column."
  if (inspection.historyRequired.some((column) => !allowed.has(column))) {
    return "Staging migration history has a required column the runner cannot fill."
  }
  return null
}

function sequenceState(files: MigrationFile[], ledger: LedgerRow[]) {
  const approved = new Map(files.map((file) => [file.filename, file]))
  for (const row of ledger) {
    if (!approved.has(row.filename)) {
      return { blocked: "The staging ledger names a migration outside the approved sequence.", completed: 0 }
    }
  }
  for (let index = 0; index < ledger.length; index += 1) {
    const row = ledger[index]
    const file = files[index]
    if (!file || row.filename !== file.filename) {
      return { blocked: "The staging ledger is not a prefix of the approved sequence.", completed: index }
    }
    if (!ledgerChecksumAccepted(row, file)) {
      return { blocked: `The checksum for ${row.filename} does not match the approved file.`, completed: index }
    }
  }
  return { blocked: null, completed: ledger.length }
}

function emptyReport(targetRef: string, plan: MigrationPlan): MigrationReport {
  return {
    targetRef,
    completed: plan.completed.map((row) => ({ ...row })),
    pending: plan.pending.map((file) => ({ filename: file.filename, checksum: file.checksum })),
    failed: null,
    blocked: plan.blocked,
  }
}
