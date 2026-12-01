import { spawn } from "node:child_process"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

import { parseEnvFile } from "@/lib/supabase/staging"
import { isProductionSupabaseTarget, productionProjectRef } from "@/lib/supabase/isolated"
import { productionAccessAllowed } from "@/lib/supabase/runtime-target"

const root = new URL("../", import.meta.url)

function readEnvFile(name: string) {
  try {
    return parseEnvFile(readFileSync(fileURLToPath(new URL(name, root)), "utf8"))
  } catch (error) {
    const code = typeof error === "object" && error && "code" in error ? error.code : undefined
    if (code === "ENOENT") return {}
    throw error
  }
}

const fileOrder = [".env.development.local", ".env.local", ".env.development", ".env"] as const
const merged: Record<string, string> = {}
for (const name of [...fileOrder].reverse()) {
  Object.assign(merged, readEnvFile(name))
}
for (const [name, value] of Object.entries(process.env)) {
  if (typeof value === "string" && value.length > 0) merged[name] = value
}

const url = merged.NEXT_PUBLIC_SUPABASE_URL?.trim() ?? ""
if (url && isProductionSupabaseTarget(url) && !productionAccessAllowed(merged)) {
  console.error(`Refusing to start Next.js against production project ${productionProjectRef}.`)
  console.error("Use npm run dev:staging for the staging project.")
  console.error("For an explicit production path set ALLURE_ENV=production and ALLURE_ALLOW_PRODUCTION=yes.")
  process.exit(1)
}

const nextBin = fileURLToPath(new URL("../node_modules/next/dist/bin/next", import.meta.url))
const child = spawn(process.execPath, [nextBin, "dev", ...process.argv.slice(2)], {
  env: process.env,
  stdio: "inherit",
  windowsHide: true,
})

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => child.kill(signal))
}

child.on("exit", (code) => {
  process.exit(code ?? 1)
})
