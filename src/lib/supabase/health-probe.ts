import { publicSupabaseConfig } from "@/lib/supabase/config"

export type SupabaseHealth = {
  configured: boolean
  reachable: boolean
  healthy: boolean
  catalogue: "not_checked" | "missing" | "readable" | "unhealthy"
}

export type CatalogueProbe = {
  status: number
  body: string
}

const missingRelationCodes = new Set(["42P01", "PGRST205"])

const unconfigured: SupabaseHealth = {
  configured: false,
  reachable: false,
  healthy: false,
  catalogue: "not_checked",
}

const unhealthy: SupabaseHealth = {
  configured: true,
  reachable: false,
  healthy: false,
  catalogue: "unhealthy",
}

/**
 * A catalogue is readable only when a GET returns a JSON array.
 * HTTP 204, an empty body, and a HEAD success do not prove the table exists.
 */
export function interpretCatalogueProbe(probe: CatalogueProbe): SupabaseHealth {
  const code = responseCode(probe.body)
  if (missingRelationCodes.has(code)) {
    return { configured: true, reachable: true, healthy: false, catalogue: "missing" }
  }
  if (probe.status !== 200) return unhealthy
  try {
    const payload = JSON.parse(probe.body) as unknown
    if (!Array.isArray(payload)) return unhealthy
  } catch {
    return unhealthy
  }
  return { configured: true, reachable: true, healthy: true, catalogue: "readable" }
}

export async function checkSupabaseConnection(fetchImpl: typeof fetch = fetch): Promise<SupabaseHealth> {
  let config: ReturnType<typeof publicSupabaseConfig>
  try {
    config = publicSupabaseConfig()
  } catch {
    return unconfigured
  }
  if (!config) return unconfigured

  try {
    const endpoint = new URL("/rest/v1/services", config.url)
    endpoint.searchParams.set("select", "id")
    endpoint.searchParams.set("limit", "0")
    const response = await fetchImpl(endpoint, {
      method: "GET",
      cache: "no-store",
      headers: {
        accept: "application/json",
        apikey: config.publishableKey,
        authorization: `Bearer ${config.publishableKey}`,
      },
    })
    return interpretCatalogueProbe({ status: response.status, body: await response.text() })
  } catch {
    return unhealthy
  }
}

function responseCode(body: string) {
  try {
    const payload = JSON.parse(body) as { code?: unknown }
    return typeof payload.code === "string" ? payload.code : ""
  } catch {
    return ""
  }
}
