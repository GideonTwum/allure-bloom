import { randomBytes } from "node:crypto"

import { runDisposableSmoke } from "@/lib/supabase/concurrency-process"

const binFlag = process.argv.indexOf("--bin")
const binDirectory = binFlag === -1 ? "" : process.argv[binFlag + 1] ?? ""
if (!binDirectory) {
  process.stderr.write("A PostgreSQL 17.11 bin directory is required.\n")
  process.exit(1)
}

const directoryId = `phase5c-${randomBytes(4).toString("hex")}`
const result = await runDisposableSmoke(binDirectory, directoryId)
process.stdout.write(`${JSON.stringify(result)}\n`)
process.exit(result.removed ? 0 : 1)
