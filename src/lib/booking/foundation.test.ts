import assert from "node:assert/strict"
import { describe, it } from "node:test"

import {
  allocationRule,
  paymentHoldMinutes,
  paymentVerificationBoundary,
  reservesProfessionalTime,
} from "./foundation.ts"

describe("shared booking foundation", () => {
  it("reserves time only for open holds and kept visits", () => {
    assert.equal(reservesProfessionalTime("held"), true)
    assert.equal(reservesProfessionalTime("pending_approval"), false)
    assert.equal(reservesProfessionalTime("awaiting_payment"), true)
    assert.equal(reservesProfessionalTime("confirmed"), true)
    assert.equal(reservesProfessionalTime("completed"), true)
    assert.equal(reservesProfessionalTime("draft"), false)
    assert.equal(reservesProfessionalTime("cancelled"), false)
    assert.equal(reservesProfessionalTime("rejected"), false)
    assert.equal(reservesProfessionalTime("expired"), false)
    assert.equal(reservesProfessionalTime("no_show"), false)
  })

  it("keeps home approval separate from confirmation and documents allocation", () => {
    assert.equal(paymentHoldMinutes, 30)
    assert.match(allocationRule, /earliest active assignment date/)
    assert.match(paymentVerificationBoundary, /Phase 3C/)
    assert.equal(reservesProfessionalTime("awaiting_payment"), true)
  })
})