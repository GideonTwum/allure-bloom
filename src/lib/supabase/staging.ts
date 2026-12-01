import { isPublishableKey, isServiceCredential } from "@/lib/supabase/config"
import { isProductionSupabaseTarget, supabaseProjectIdentity } from "@/lib/supabase/isolated"

/** Staging project. The dev:staging command must use this reference and no other. */
export const stagingProjectRef = "grctikutcmstxlqffqgn"

export const stagingEnvNames = [
  "NEXT_PUBLIC_SUPABASE_URL",
  "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
  "ALLURE_TEST_SUPABASE_URL",
  "ALLURE_TEST_SUPABASE_PUBLISHABLE_KEY",
] as const

const watchedNames = [
  ...stagingEnvNames,
  "ALLURE_TEST_SUPABASE_SECRET_KEY",
  "ALLURE_TEST_DATABASE_URL",
  "SUPABASE_SECRET_KEY",
  "SUPABASE_SERVICE_ROLE_KEY",
  "DATABASE_URL",
  "POSTGRES_URL",
  "DIRECT_URL",
]

export function parseEnvFile(text: string) {
  const env: Record<string, string> = {}
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith("#")) continue
    const body = trimmed.startsWith("export ") ? trimmed.slice("export ".length).trim() : trimmed
    const separator = body.indexOf("=")
    if (separator <= 0) throw new Error("The staging environment file has an invalid line.")
    const name = body.slice(0, separator).trim()
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
      throw new Error("The staging environment file has an invalid variable name.")
    }
    if (name in env) throw new Error(`The staging environment file repeats ${name}.`)
    let value = body.slice(separator + 1).trim()
    if (
      value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))
    ) {
      value = value.slice(1, -1)
    }
    env[name] = value
  }
  return env
}

/**
 * Fail closed before Next.js starts.
 * File scope inspects every value in the staging file.
 * Process scope inspects the Supabase variables the app can read.
 */
export function assertStagingConfiguration(
  env: Record<string, string | undefined>,
  scope: "file" | "process" = "file",
) {
  const names = scope === "file" ? Object.keys(env) : watchedNames
  for (const name of names) {
    const value = env[name]
    if (value && isProductionSupabaseTarget(value)) {
      throw new Error("Staging configuration refuses the production Supabase project.")
    }
  }

  const publicUrl = required(env, "NEXT_PUBLIC_SUPABASE_URL")
  const testUrl = required(env, "ALLURE_TEST_SUPABASE_URL")
  const publicKey = required(env, "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY")
  const testKey = required(env, "ALLURE_TEST_SUPABASE_PUBLISHABLE_KEY")
  const publicIdentity = supabaseProjectIdentity(publicUrl)
  const testIdentity = supabaseProjectIdentity(testUrl)
  if (
    publicIdentity.local ||
    testIdentity.local ||
    publicIdentity.ref !== stagingProjectRef ||
    testIdentity.ref !== stagingProjectRef
  ) {
    throw new Error("Staging configuration must use the staging Supabase project.")
  }
  if (publicKey !== testKey) throw new Error("Staging publishable keys do not match.")
  if (!isPublishableKey(publicKey) || isServiceCredential(publicKey)) {
    throw new Error("The staging browser key must be a publishable key.")
  }
  return { ref: stagingProjectRef }
}

export function isSupabaseCredentialName(name: string) {
  return (
    name.startsWith("NEXT_PUBLIC_SUPABASE") ||
    name.startsWith("ALLURE_TEST_") ||
    name.startsWith("SUPABASE_") ||
    name === "DATABASE_URL" ||
    name === "POSTGRES_URL" ||
    name === "DIRECT_URL"
  )
}

/**
 * Build the process environment for `next dev`.
 * Values already present win in Next's loader, so staging is assigned here
 * and credential names that the staging file does not provide are blank.
 * A blank value is defined, so `.env.local` cannot fill it afterwards.
 */
export function stagingProcessEnv(
  staging: Record<string, string>,
  inherited: Record<string, string | undefined>,
  localNames: readonly string[],
) {
  assertStagingConfiguration(staging, "file")
  const env: Record<string, string | undefined> = { ...inherited }
  for (const name of Object.keys(env)) {
    if (isSupabaseCredentialName(name)) delete env[name]
  }
  for (const name of localNames) {
    if (!(name in staging) && isSupabaseCredentialName(name)) env[name] = ""
  }
  for (const [name, value] of Object.entries(staging)) env[name] = value
  env.ALLURE_ENV = "staging"
  assertStagingConfiguration(env, "process")

  const ready: Record<string, string> = {}
  for (const [name, value] of Object.entries(env)) {
    if (typeof value === "string") ready[name] = value
  }
  return ready
}

/** Same precedence as Next.js: an existing process value stops the file search. */
export function nextEnvAfterFiles(
  processEnv: Record<string, string | undefined>,
  filesInLoadOrder: Array<Record<string, string>>,
) {
  const result: Record<string, string | undefined> = { ...processEnv }
  for (const file of filesInLoadOrder) {
    for (const [name, value] of Object.entries(file)) {
      if (typeof result[name] === "undefined") result[name] = value
    }
  }
  return result
}

function required(env: Record<string, string | undefined>, name: string) {
  const value = env[name]?.trim() ?? ""
  if (!value) throw new Error(`Staging configuration is missing ${name}.`)
  return value
}
