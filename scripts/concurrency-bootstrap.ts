import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

import { bootstrapDirectoryId, runDisposableBootstrap } from "@/lib/supabase/concurrency-bootstrap"
import { loadApprovedMigrations } from "@/lib/supabase/staging-migrations"

const binFlag = process.argv.indexOf("--bin")
const binDirectory = binFlag === -1 ? "" : process.argv[binFlag + 1] ?? ""
if (!binDirectory) {
  process.stderr.write("A PostgreSQL 17.11 bin directory is required.\n")
  process.exit(1)
}

const migrationsDirectory = fileURLToPath(new URL("../supabase/migrations/", import.meta.url))
const authStubSql = readFileSync(fileURLToPath(new URL("../supabase/tests/concurrency/auth-stub.sql", import.meta.url)), "utf8")
const files = loadApprovedMigrations(migrationsDirectory)
const report = await runDisposableBootstrap(binDirectory, bootstrapDirectoryId(), migrationsDirectory, files, authStubSql)
process.stdout.write(`${JSON.stringify(report)}\n`)
process.exit(report.failed || !report.removed || !report.assertions ? 1 : 0)
