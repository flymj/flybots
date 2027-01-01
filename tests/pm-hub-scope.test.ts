import { describe, expect, test } from "bun:test"
import {
  formatHubHostLabel,
  isFlybotsScopePeer,
  PM_HUB_APP_SCOPE,
  withAppScope,
} from "../src/shared/pm-hub-scope.ts"
import type { PmHubPeerEntry } from "../src/shared/pm-hub-types.ts"

const peer = (over: Partial<PmHubPeerEntry> = {}): PmHubPeerEntry => ({
  pmId: "pm_x",
  username: "flymjj",
  name: "X",
  clientKind: "flybots",
  hostname: "h",
  publicKey: "pk",
  endpoints: [],
  online: true,
  updatedAt: 1,
  ...over,
})

describe("pm-hub app scope", () => {
  test("scope constant is the agreed flybots contract", () => {
    expect(PM_HUB_APP_SCOPE).toBe("flybots")
  })
  test("withAppScope adds the field without mutating the original payload", () => {
    const payload = { type: "sync_pms", pms: [] }
    const scoped = withAppScope(payload)
    expect(scoped).toEqual({ type: "sync_pms", pms: [], appScope: "flybots" })
    expect(payload).toEqual({ type: "sync_pms", pms: [] })
    expect(withAppScope({ appScope: "aerie" }).appScope).toBe("flybots")
  })
  test("legacy peers without appScope fall back to clientKind, unknown kinds fail closed", () => {
    expect(isFlybotsScopePeer(peer())).toBe(true)
    expect(isFlybotsScopePeer(peer({ clientKind: "desktop" }))).toBe(false)
    expect(isFlybotsScopePeer(peer({ clientKind: "aerie-ios" }))).toBe(false)
    expect(isFlybotsScopePeer(peer({ clientKind: "cli" }))).toBe(false)
    expect(isFlybotsScopePeer(peer({ clientKind: "" }))).toBe(false)
  })
  test("server-provided appScope overrides clientKind in both directions", () => {
    expect(isFlybotsScopePeer(peer({ clientKind: "flybots", appScope: "aerie" }))).toBe(false)
    expect(isFlybotsScopePeer(peer({ clientKind: "desktop", appScope: "flybots" }))).toBe(true)
    expect(isFlybotsScopePeer(peer({ clientKind: "flybots", appScope: "" }))).toBe(false)
    expect(isFlybotsScopePeer(peer({ clientKind: "flybots", appScope: "legacy" }))).toBe(false)
  })
  test("formatHubHostLabel trims whitespace and strips trailing .local", () => {
    expect(formatHubHostLabel("office-m5-pro.local")).toBe("office-m5-pro")
    expect(formatHubHostLabel("  Studio-Mac.LOCAL  ")).toBe("Studio-Mac")
    expect(formatHubHostLabel("linux-box")).toBe("linux-box")
    expect(formatHubHostLabel("   ")).toBe("")
    expect(formatHubHostLabel(undefined)).toBe("")
  })
})