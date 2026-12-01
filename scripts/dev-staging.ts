import { spawn } from "node:child_process"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

import {
  assertStagingConfiguration,
  nextEnvAfterFiles,
  parseEnvFile,
  stagingProcessEnv,
} from "@/lib/supabase/staging"

const root = new URL("../", import.meta.url)
const nextFiles = [".env.development.local", ".env.local", ".env.development", ".env"]

function readEnvFile(name: string) {
  try {
    return parseEnvFile(readFileSync(fileURLToPath(new URL(name, root)), "utf8"))
  } catch (error) {
    const code = typeof error === "object" && error && "code" in error ? error.code : undefined
    if (code === "ENOENT") return null
    throw error
  }
}

const staging = readEnvFile(".env.staging.local")
if (!staging) throw new Error("Staging environment file .env.staging.local is missing.")

const loaded = nextFiles.map((name) => readEnvFile(name)).filter((file) => file !== null)
const childEnv = stagingProcessEnv(staging, process.env, loaded.flatMap((file) => Object.keys(file)))
const merged = nextEnvAfterFiles(childEnv, loaded)
assertStagingConfiguration(merged, "process")
for (const name of ["NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "ALLURE_TEST_SUPABASE_URL", "ALLURE_TEST_SUPABASE_PUBLISHABLE_KEY"] as const) {
  if (merged[name] !== childEnv[name]) {
    throw new Error("A Next.js environment file would replace a staging Supabase credential.")
  }
}

console.log("Staging checks passed.")
console.log("Project reference: grctikutcmstxlqffqgn")
console.log(".env.local cannot replace the staging Supabase credentials.")

if (process.argv.includes("--check")) {
  console.log("No server was started.")
  process.exit(0)
}

console.log("Starting Next.js.")
const nextBin = fileURLToPath(new URL("../node_modules/next/dist/bin/next", import.meta.url))
const child = spawn(process.execPath, [nextBin, "dev"], {
  env: { ...childEnv, NODE_ENV: "development" },
  stdio: "inherit",
  windowsHide: true,
})

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => child.kill(signal))
}

child.on("exit", (code) => {
  process.exit(code ?? 1)
})
