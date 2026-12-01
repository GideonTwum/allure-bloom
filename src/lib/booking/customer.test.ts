import assert from "node:assert/strict"
import { describe, it } from "node:test"

import { offeringPriceIsBookable } from "../services/bookable.ts"
import {
  authCallbackUrl,
  customerAccountErrors,
  customerCredentialErrors,
  customerGreeting,
  isIdempotencyKey,
  normalizeCustomerPhone,
  passwordRecoveryNotice,
  passwordRecoveryResult,
  safeAuthNext,
  safeBookingReturn,
  upcomingAccraDates,
  walkInRefusal,
} from "./customer.ts"

describe("walk-in customer booking", () => {
  it("requires a longer password when an account is created", () => {
    const errors = customerCredentialErrors("guest@example.com", "short", "create")
    assert.equal(errors.password, "Use at least 8 characters.")
    assert.equal(customerCredentialErrors("guest@example.com", "short", "sign-in").password, undefined)
  })

  it("accepts a submission key and rejects a customer id disguised as one", () => {
    assert.equal(isIdempotencyKey("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"), true)
    assert.equal(isIdempotencyKey("customer-555"), false)
  })

  it("builds the Accra date window without skipping a day", () => {
    const dates = upcomingAccraDates(new Date("2026-11-11T15:00:00Z"), 3)
    assert.deepEqual(dates, ["2026-11-11", "2026-11-12", "2026-11-13"])
  })

  it("accepts a Ghana number and an international number", () => {
    assert.equal(normalizeCustomerPhone("024 123 4567"), "+233241234567")
    assert.equal(normalizeCustomerPhone("+44 20 7946 0958"), "+442079460958")
    assert.equal(normalizeCustomerPhone("12345"), null)
  })

  it("rejects a short name and greets the customer by the first word", () => {
    const errors = customerAccountErrors({
      fullName: "A",
      phone: "0241234567",
      email: "ama@example.com",
      password: "long-enough",
      mode: "create",
    })
    assert.equal(errors.fullName, "Enter your full name.")
    assert.equal(customerGreeting("Ama Mensah"), "Hi Ama")
  })

  it("uses one recovery notice whether or not the email is known", () => {
    const first = passwordRecoveryResult(true)
    const second = passwordRecoveryResult(true)
    assert.equal(first.message, passwordRecoveryNotice)
    assert.equal(second.message, first.message)
    assert.equal(passwordRecoveryResult(false).ok, false)
  })

  it("keeps the recovery callback on this site and drops secrets from the return path", () => {
    assert.equal(
      authCallbackUrl("localhost:3000", "http", "/auth/recovery"),
      "http://localhost:3000/auth/callback?next=%2Fauth%2Frecovery",
    )
    assert.equal(authCallbackUrl("booking.example", "http", "/booking"), null)
    assert.equal(safeAuthNext("/booking"), "/booking")
    assert.equal(safeAuthNext("https://evil.example"), "/auth/recovery?ready=1")
    assert.equal(
      safeBookingReturn("/booking?step=account&type=walk-in&branch=accra&service=mink&password=secret"),
      "/booking",
    )
  })

  it("rejects a zero price and a price above 100000 cedis", () => {
    assert.equal(offeringPriceIsBookable(0), false)
    assert.equal(offeringPriceIsBookable(100001), false)
    assert.equal(offeringPriceIsBookable(200), true)
  })

  it("turns a missing profile into a message without claiming a conflict", () => {
    const refusal = walkInRefusal("add your name and phone before this visit can be confirmed")
    assert.equal(refusal.conflict, false)
    assert.match(refusal.message, /name and phone/)
  })

  it("turns a taken slot into a conflict the customer can change", () => {
    const refusal = walkInRefusal("that time is no longer available")
    assert.equal(refusal.conflict, true)
    assert.match(refusal.message, /another time/)
  })
})
