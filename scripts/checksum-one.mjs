import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"

const file = process.argv[2]
const sql = readFileSync(file)
const hash = createHash("sha256").update(sql).digest("hex")
process.stdout.write(`${hash}\n`)
process.exit(0)
