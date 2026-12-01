import { readFileSync, writeFileSync } from "node:fs"

const path = "src/lib/supabase/concurrency.test.ts"
const text = readFileSync(path, "utf8")
const index = text.indexOf("voidMicrotask")
process.stdout.write(`${JSON.stringify(text.slice(index, index + 200))}\n`)
process.stdout.write(`has _raceId: ${text.includes("_raceId")}\n`)
process.exit(0)
