import assert from "node:assert/strict"
import { describe, it } from "node:test"

import {
  allowAvailabilityRequest,
  availabilityMaxPerWindow,
  availabilityRequestKey,
  resetAvailabilityLimits,
} from "@/lib/booking/availability-limit"

describe("availability request limits", () => {
  it("collapses sub-minute and client spelling variants into one bucket", () => {
    resetAvailabilityLimits()
    const left = availabilityRequestKey({
      branchId: "Accra",
      serviceId: "svc_mink_lash_extensions",
      professionalId: "Anyone",
      startsAt: "2026-11-25T12:00:10.000Z",
      clientKey: " 203.0.113.10 ",
    })
    const right = availabilityRequestKey({
      branchId: "accra",
      serviceId: "svc_mink_lash_extensions",
      professionalId: "anyone",
      startsAt: "2026-11-25T12:00:55.000Z",
      clientKey: "203.0.113.10",
    })
    assert.equal(left, right)
  })

  it("rejects obvious repeated lookups inside the window", () => {
    resetAvailabilityLimits()
    const key = availabilityRequestKey({
      branchId: "accra",
      serviceId: "svc_mink_lash_extensions",
      professionalId: "anyone",
      startsAt: "2026-11-25T12:00:00.000Z",
      clientKey: "203.0.113.20",
    })
    for (let index = 0; index < availabilityMaxPerWindow; index += 1) {
      assert.equal(allowAvailabilityRequest(key, 1_000), true)
    }
    assert.equal(allowAvailabilityRequest(key, 1_000), false)
    assert.equal(allowAvailabilityRequest(key, 1_000 + 60_000), true)
  })
})
