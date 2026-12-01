import { isServiceCredential } from "@/lib/supabase/config"

/** Live Allure Bloom project. Test commands must refuse this identifier. */
export const productionProjectRef = "flepawrrvhmmeiwmhkui"

const projectRefPattern = /^[a-z0-9]{8,40}$/

export type ProjectIdentity = {
  ref: string
  local: boolean
}

export function isProductionSupabaseTarget(value: string) {
  return value.toLowerCase().includes(productionProjectRef)
}

/**
 * Read the project reference from the URL that will actually be used.
 * A variable named TEST is not an input to this decision.
 */
export function supabaseProjectIdentity(value: string): ProjectIdentity {
  const trimmed = value.trim()
  if (!trimmed) throw new Error("An isolated Supabase URL is required.")
  if (isProductionSupabaseTarget(trimmed)) {
    throw new Error("Test operations refuse the production Supabase project.")
  }
  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    throw new Error("The test Supabase URL is not valid.")
  }
  const host = url.hostname.toLowerCase()
  if (host === "localhost" || host === "127.0.0.1") {
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      throw new Error("A local test Supabase URL must use http or https.")
    }
    return { ref: "local", local: true }
  }
  if (url.protocol === "postgres:" || url.protocol === "postgresql:") {
    return databaseIdentity(url, host)
  }
  if (host.endsWith(".supabase.co") && url.protocol !== "https:") {
    throw new Error("A remote test project must use its own HTTPS supabase.co address.")
  }
  if (host.endsWith(".supabase.co")) {
    const labels = host.split(".")
    const ref = labels[0] === "db" && labels.length >= 4 ? labels[1] : labels[0]
    if (!projectRefPattern.test(ref)) {
      throw new Error("The Supabase project reference could not be read from the URL.")
    }
    return { ref, local: false }
  }
  throw new Error("A remote test project must use its own HTTPS supabase.co address.")
}

function databaseIdentity(url: URL, host: string): ProjectIdentity {
  if (host.endsWith(".pooler.supabase.com")) {
    const user = decodeURIComponent(url.username)
    const match = user.match(/^postgres\.([a-z0-9]{8,40})$/)
    if (!match || !projectRefPattern.test(match[1])) {
      throw new Error("The Supabase project reference could not be read from the database URL.")
    }
    return { ref: match[1], local: false }
  }
  if (host.endsWith(".supabase.co")) {
    const labels = host.split(".")
    const ref = labels[0] === "db" && labels.length >= 4 ? labels[1] : ""
    if (!projectRefPattern.test(ref)) {
      throw new Error("The Supabase project reference could not be read from the database URL.")
    }
    const user = decodeURIComponent(url.username)
    const userRef = user.match(/^postgres\.([a-z0-9]{8,40})$/)
    if (user && user !== "postgres" && userRef?.[1] !== ref) {
      throw new Error("The Supabase project reference could not be read from the database URL.")
    }
    return { ref, local: false }
  }
  throw new Error("A remote test project must use its own HTTPS supabase.co address.")
}

/**
 * Accept a localhost Auth stack or a different hosted project.
 * Refuse the production project even when it is copied from the app environment.
 */
export function assertIsolatedSupabaseTarget(value: string) {
  supabaseProjectIdentity(value)
  return new URL(value.trim())
}

export type IsolatedTestEnv = {
  ALLURE_TEST_SUPABASE_URL?: string
  ALLURE_TEST_SUPABASE_PUBLISHABLE_KEY?: string
  ALLURE_TEST_SUPABASE_SECRET_KEY?: string
  ALLURE_TEST_DATABASE_URL?: string
  ALLURE_CATALOGUE_APPLY?: string
  NEXT_PUBLIC_SUPABASE_URL?: string
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY?: string
  /** Present so a caller can pass process.env. This value is not proof of isolation. */
  TEST?: string
  NODE_ENV?: string
}

/**
 * Identity of the project a write would reach.
 * TEST and NODE_ENV are ignored. The URL's project reference is the check.
 */
export function assertTestDataTarget(env: IsolatedTestEnv): ProjectIdentity {
  const target = env.ALLURE_TEST_SUPABASE_URL?.trim() ?? ""
  if (!target) throw new Error("Test data writes require the isolated project URL.")
  const identity = supabaseProjectIdentity(target)
  const databaseUrl = env.ALLURE_TEST_DATABASE_URL?.trim() ?? ""
  if (databaseUrl) {
    const database = supabaseProjectIdentity(databaseUrl)
    if (database.ref !== identity.ref) {
      throw new Error("The database URL and the Auth URL are different projects.")
    }
  }
  return identity
}

export function isolatedPublishableConfig(env: IsolatedTestEnv) {
  const url = env.ALLURE_TEST_SUPABASE_URL?.trim() ?? ""
  const publishableKey = env.ALLURE_TEST_SUPABASE_PUBLISHABLE_KEY?.trim() ?? ""
  if (!url || !publishableKey) {
    throw new Error("Isolated test Supabase variables are not set.")
  }
  const target = assertIsolatedSupabaseTarget(url)
  if (isServiceCredential(publishableKey)) {
    throw new Error("The isolated browser key must be a publishable key.")
  }
  const productionUrl = env.NEXT_PUBLIC_SUPABASE_URL?.trim() ?? ""
  const productionKey = env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim() ?? ""
  if (productionUrl && isProductionSupabaseTarget(productionUrl) && publishableKey === productionKey) {
    throw new Error("Test operations refuse the production publishable key.")
  }
  return { url: target.toString(), publishableKey }
}

/** Server-side test credential. Browser code must not call this. */
export function isolatedServiceCredential(env: IsolatedTestEnv) {
  if (typeof window !== "undefined") {
    throw new Error("A service credential cannot be read in the browser.")
  }
  const secret = env.ALLURE_TEST_SUPABASE_SECRET_KEY?.trim() ?? ""
  if (!secret || !isServiceCredential(secret)) {
    throw new Error("An isolated service credential is required for this test operation.")
  }
  if (isProductionSupabaseTarget(secret)) {
    throw new Error("Test operations refuse the production Supabase project.")
  }
  const productionKey = env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim() ?? ""
  if (productionKey && secret === productionKey) {
    throw new Error("Test operations refuse the production publishable key.")
  }
  isolatedPublishableConfig(env)
  return secret
}

export function assertCatalogueWriteAllowed(env: IsolatedTestEnv) {
  if (env.ALLURE_CATALOGUE_APPLY !== "yes") {
    throw new Error("Catalogue import stays a dry run until ALLURE_CATALOGUE_APPLY=yes.")
  }
  assertTestDataTarget(env)
  isolatedPublishableConfig(env)
}
