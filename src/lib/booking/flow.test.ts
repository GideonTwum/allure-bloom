import assert from "node:assert/strict"
import { describe, it } from "node:test"

import { emptyDraft, selectBranch, selectProfessional, selectService } from "./flow.ts"

describe("walk-in selection changes", () => {
  it("clears the service, professional, and time when the studio changes", () => {
    const draft = selectBranch(
      {
        ...emptyDraft(),
        visitType: "walk-in",
        branchId: "accra",
        serviceId: "svc_mink_lash_extensions",
        professionalId: "anyone",
        date: "2026-11-20",
        time: "10:00",
        startIso: "2026-11-20T10:00:00.000Z",
      },
      "kumasi",
    )
    assert.equal(draft.branchId, "kumasi")
    assert.equal(draft.serviceId, null)
    assert.equal(draft.professionalId, null)
    assert.equal(draft.startIso, null)
  })

  it("clears the professional and time when the service changes", () => {
    const draft = selectService(
      {
        ...emptyDraft(),
        visitType: "walk-in",
        branchId: "accra",
        serviceId: "svc_mink_lash_extensions",
        professionalId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        date: "2026-11-20",
        time: "10:00",
        startIso: "2026-11-20T10:00:00.000Z",
      },
      "svc_facials",
    )
    assert.equal(draft.serviceId, "svc_facials")
    assert.equal(draft.professionalId, null)
    assert.equal(draft.date, null)
    assert.equal(draft.startIso, null)
  })

  it("clears the time when the professional changes", () => {
    const draft = selectProfessional(
      {
        ...emptyDraft(),
        visitType: "walk-in",
        branchId: "accra",
        serviceId: "svc_mink_lash_extensions",
        professionalId: "anyone",
        date: "2026-11-20",
        time: "10:00",
        startIso: "2026-11-20T10:00:00.000Z",
      },
      "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    )
    assert.equal(draft.professionalId, "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa")
    assert.equal(draft.time, null)
    assert.equal(draft.startIso, null)
  })

  it("keeps the studio when the same studio is chosen again", () => {
    const current = {
      ...emptyDraft(),
      visitType: "walk-in" as const,
      branchId: "accra" as const,
      serviceId: "svc_mink_lash_extensions",
    }
    assert.equal(selectBranch(current, "accra"), current)
  })
})
