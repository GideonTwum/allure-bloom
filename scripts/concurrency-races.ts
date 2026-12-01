import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { randomBytes } from "node:crypto"

import { executeIsolatedRaces, verdictForRace } from "@/lib/supabase/concurrency-execute"
import { loadApprovedMigrations } from "@/lib/supabase/staging-migrations"

const binFlag = process.argv.indexOf("--bin")
const binDirectory = binFlag === -1 ? "" : process.argv[binFlag + 1] ?? ""
if (!binDirectory) {
  process.stderr.write("A PostgreSQL 17.11 bin directory is required.\n")
  process.exit(1)
}

const migrationsDirectory = fileURLToPath(new URL("../supabase/migrations/", import.meta.url))
const testsDirectory = fileURLToPath(new URL("../supabase/tests/", import.meta.url))
const authStubSql = readFileSync(fileURLToPath(new URL("../supabase/tests/concurrency/auth-stub.sql", import.meta.url)), "utf8")
const files = loadApprovedMigrations(migrationsDirectory)
const report = await executeIsolatedRaces({
  binDirectory,
  directoryId: `phase5d5-${randomBytes(3).toString("hex")}`,
  migrationsDirectory,
  testsDirectory,
  authStubSql,
  files,
})

const races = (report.result?.completed ?? []).flatMap((family) => family.races.map((race) => {
  const proof = report.evidence.find((item) => item.id === race.id)
  return {
    family: family.id,
    id: race.id,
    verdict: verdictForRace(race.ok, race.reason, proof),
    reason: race.reason,
    migrationFailed: family.migration?.failed?.filename ?? null,
    connected: proof?.connected ?? false,
    holderVisible: proof?.holderVisible ?? false,
    waiterWaiting: proof?.waiterWaiting ?? false,
    detail: proof?.detail?.trim() || null,
    peak: proof ? {
      sessions: Math.max(0, ...proof.samples.map((sample) => sample.sessions)),
      advisory: Math.max(0, ...proof.samples.map((sample) => sample.grantedAdvisory)),
      waiting: Math.max(0, ...proof.samples.map((sample) => sample.waiting)),
    } : null,
  }
}))
process.stdout.write(`${JSON.stringify({
  version: report.version,
  port: report.port,
  dataDirectory: report.dataDirectory,
  removed: report.removed,
  stopped: report.result?.stopped ?? true,
  applied: report.result?.completed.map((family) => ({ id: family.id, applied: family.migration?.applied.length ?? 0, failed: family.migration?.failed ?? null, dropped: family.dropped })),
  races,
}, null, 2)}\n`)
process.exit(report.removed && races.length === 10 && races.every((race) => race.verdict === "PASS") ? 0 : 1)
