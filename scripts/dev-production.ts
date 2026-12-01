import { spawn } from "node:child_process"
import { fileURLToPath } from "node:url"

import { isProductionSupabaseTarget, productionProjectRef } from "@/lib/supabase/isolated"

/**
 * Explicit local production path. Requires both markers so ordinary
 * development cannot reach production by accident.
 */
if (process.env.ALLURE_ALLOW_PRODUCTION !== "yes") {
  console.error("Set ALLURE_ALLOW_PRODUCTION=yes to start against production.")
  process.exit(1)
}

const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() ?? ""
if (!url || !isProductionSupabaseTarget(url)) {
  console.error(`dev:production expects NEXT_PUBLIC_SUPABASE_URL for ${productionProjectRef}.`)
  process.exit(1)
}

const nextBin = fileURLToPath(new URL("../node_modules/next/dist/bin/next", import.meta.url))
const child = spawn(process.execPath, [nextBin, "dev", ...process.argv.slice(2)], {
  env: {
    ...process.env,
    ALLURE_ENV: "production",
    ALLURE_ALLOW_PRODUCTION: "yes",
    NODE_ENV: "development",
  },
  stdio: "inherit",
  windowsHide: true,
})

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => child.kill(signal))
}

child.on("exit", (code) => {
  process.exit(code ?? 1)
})
