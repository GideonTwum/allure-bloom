export const availabilityWindowMs = 60_000
export const availabilityMaxPerWindow = 20

type Bucket = { resetAt: number; count: number }

const buckets = new Map<string, Bucket>()

/** Test seam. Production code should not clear the map casually. */
export function resetAvailabilityLimits() {
  buckets.clear()
}

export function availabilityRequestKey(input: {
  branchId: string
  serviceId: string
  professionalId: string
  startsAt: string
  clientKey?: string
}) {
  const start = Date.parse(input.startsAt)
  const minute = Number.isFinite(start) ? Math.floor(start / 60_000) : "invalid"
  const professional = input.professionalId.trim().toLowerCase() || "anyone"
  const client = (input.clientKey ?? "anonymous").trim().toLowerCase() || "anonymous"
  return [
    client,
    input.branchId.trim().toLowerCase(),
    input.serviceId.trim().toLowerCase(),
    professional,
    String(minute),
  ].join("|")
}

/**
 * Bounds repeated availability lookups. Keys that differ only by sub-minute
 * timestamps or trivial client spelling still share a bucket.
 */
export function allowAvailabilityRequest(key: string, now = Date.now()) {
  const normalized = key.trim().toLowerCase()
  if (!normalized) return false
  const current = buckets.get(normalized)
  if (!current || current.resetAt <= now) {
    buckets.set(normalized, { resetAt: now + availabilityWindowMs, count: 1 })
    return true
  }
  if (current.count >= availabilityMaxPerWindow) return false
  current.count += 1
  return true
}
