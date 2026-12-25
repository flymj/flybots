// Standing approvals (design D5) in the card state: the third action's gating, its busy state, and the notices it leaves.
import { describe, expect, test } from "bun:test"
import type { ApprovalView, ChangeView, StandingScopeView } from "../src/shared/model.ts"
import { standingClassDenied } from "../src/shared/model.ts"
import { approvalStandingOffer, changesReducer, cardKind, initialChanges, needsAnswer, standingOffer, type ChangesState } from "../src/renderer/state/changes.ts"

const scope: StandingScopeView = { ownerAccountId: "o", agentId: "a", agentName: "Scout", toolClass: "memory_note", label: "Memory writes" }
const change = (partial: Partial<ChangeView> = {}): ChangeView => ({
  changeId: "chg-1", affects: null, origin: "model", summary: "Note a memory", items: [], fields: [], tier: "confirm",
  state: "pending", digest: "d1", createdAt: 1_000, expiresAt: 601_000, undoable: false, undoneAt: null, outcome: null, ...partial,
})
const approval = (partial: Partial<ApprovalView> = {}): ApprovalView => ({
  approvalId: "ap-1", target: "Remember this", effect: "Memory writes", consoleOnly: false, revision: 4, ...partial,
})
const NOW = 100_000

describe("the third action is offered only for an eligible, scoped, non-destructive pending item", () => {
  test("a plain Change and a plain approval offer nothing", () => {
    expect(standingOffer(change())).toBeNull()
    expect(approvalStandingOffer(approval())).toBeNull()
  })

  test("a server-marked eligible Change with a scope offers exactly that scope", () => {
    expect(standingOffer(change({ standingEligible: true, standingScope: scope }))).toEqual(scope)
    expect(approvalStandingOffer(approval({ standingEligible: true, standingScope: scope }))).toEqual(scope)
  })

  test("the eligible flag without a scope offers nothing; a scope without the flag offers nothing", () => {
    expect(standingOffer(change({ standingEligible: true }))).toBeNull()
    expect(standingOffer(change({ standingScope: scope }))).toBeNull()
  })

  test("destructive classes are refused here too, whatever a server marked", () => {
    for (const toolClass of ["delete_agent", "forget_memory", "remove_library_skill", "revoke_a2a_invite", "connect_account", "publish_agent", "voxloom_admin.delete_agent"]) {
      expect(standingClassDenied(toolClass)).toBe(true)
      expect(standingOffer(change({ standingEligible: true, standingScope: { ...scope, toolClass } }))).toBeNull()
    }
    for (const toolClass of ["memory_note", "remember", "schedule_create", "host_skills_install", "update_config"]) expect(standingClassDenied(toolClass)).toBe(false)
  })

  test("only a pending Change with nothing to type offers it; settled ones and secure-input ones never do", () => {
    expect(standingOffer(change({ standingEligible: true, standingScope: scope, state: "applied" }))).toBeNull()
    expect(standingOffer(change({ standingEligible: true, standingScope: scope, fields: [{ name: "k", label: "Key", secret: true }] }))).toBeNull()
    expect(approvalStandingOffer(approval({ standingEligible: true, standingScope: scope, consoleOnly: true }))).toBeNull()
  })

  test("cardKind and needsAnswer are unchanged by standing fields", () => {
    const eligible = change({ standingEligible: true, standingScope: scope })
    expect(cardKind(eligible, NOW)).toBe("confirm")
    expect(needsAnswer(cardKind(eligible, NOW))).toBe(true)
    expect(cardKind(change({ standingEligible: true, standingScope: scope, state: "applied" }), NOW)).toBe("receipt")
  })
})

describe("the reducer carries approve_always and its notices", () => {
  const seen = (...changes: ChangeView[]): ChangesState => changesReducer(initialChanges, { type: "seen", changes })
  const eligible = change({ standingEligible: true, standingScope: scope })

  test("busy accepts approve_always and clears the notice", () => {
    const s = changesReducer(seen(eligible), { type: "busy", id: "chg-1", action: "approve_always" })
    expect(s.entries["chg-1"]!.busy).toBe("approve_always")
  })

  test("a done outcome with a created standing rule leaves a standing notice naming the scope and the way out", () => {
    let s = changesReducer(seen(eligible), { type: "busy", id: "chg-1", action: "approve_always" })
    s = changesReducer(s, { type: "outcome", id: "chg-1", outcome: { status: "done", change: change({ state: "applied", outcome: "Applied." }), standing: { status: "created", scope } } })
    const notice = s.entries["chg-1"]!.notice
    expect(notice?.kind).toBe("standing")
    expect(notice?.text).toContain("memory_note")
    expect(notice?.text).toContain("设置 → 隐私与授权")
    expect(s.entries["chg-1"]!.busy).toBeNull()
  })

  test("a done outcome whose standing rule failed still shows the applied Change, with the failure said plainly", () => {
    let s = changesReducer(seen(eligible), { type: "busy", id: "chg-1", action: "approve_always" })
    s = changesReducer(s, { type: "outcome", id: "chg-1", outcome: { status: "done", change: change({ state: "applied", outcome: "Applied." }), standing: { status: "failed", message: "VoxLoom could not write the standing approval." } } })
    expect(s.entries["chg-1"]!.change.state).toBe("applied")
    expect(s.entries["chg-1"]!.notice).toMatchObject({ kind: "standing_failed" })
    expect(s.entries["chg-1"]!.notice?.text).toContain("could not write")
  })

  test("a plain done outcome leaves no notice, and a refreshed one still explains the digest", () => {
    let s = changesReducer(seen(eligible), { type: "busy", id: "chg-1", action: "approve_always" })
    s = changesReducer(s, { type: "outcome", id: "chg-1", outcome: { status: "done", change: change({ state: "applied" }) } })
    expect(s.entries["chg-1"]!.notice).toBeNull()
    s = changesReducer(seen(eligible), { type: "busy", id: "chg-1", action: "approve_always" })
    s = changesReducer(s, { type: "outcome", id: "chg-1", outcome: { status: "refreshed", reason: "confirmation_mismatch", change: eligible } })
    expect(s.entries["chg-1"]!.notice?.kind).toBe("digest_changed")
  })
})