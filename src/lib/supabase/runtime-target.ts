import { isProductionSupabaseTarget, productionProjectRef } from "@/lib/supabase/isolated"

/**
 * Ordinary local development and automated tests must not reach production.
 * Production deploys set NODE_ENV=production. An explicit override remains for
 * rare supervised local production debugging.
 */
export function productionAccessAllowed(env: {
  NODE_ENV?: string
  ALLURE_ENV?: string
  ALLURE_ALLOW_PRODUCTION?: string
} = process.env) {
  if (env.ALLURE_ALLOW_PRODUCTION === "yes" && env.ALLURE_ENV === "production") return true
  if (env.NODE_ENV === "production" && env.ALLURE_ENV !== "staging" && env.ALLURE_ENV !== "test") {
    return true
  }
  return false
}

export function assertNonProductionPublicTarget(
  url: string,
  env: {
    NODE_ENV?: string
    ALLURE_ENV?: string
    ALLURE_ALLOW_PRODUCTION?: string
  } = process.env,
) {
  if (!isProductionSupabaseTarget(url)) return
  if (productionAccessAllowed(env)) return
  throw new Error(
    `Local development and tests refuse the production Supabase project (${productionProjectRef}). Use npm run dev:staging, or set ALLURE_ALLOW_PRODUCTION=yes with ALLURE_ENV=production for an explicit production path.`,
  )
}
