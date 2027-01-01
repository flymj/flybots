import { describe, expect, test } from "bun:test"
import {
  appScopeHeaders,
  isFlybotsScopePeer,
  PM_HUB_APP_SCOPE,
  PM_HUB_APP_SCOPE_HEADER,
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
  test("scope constant and header name are the agreed flybots contract", () => {
    expect(PM_HUB_APP_SCOPE).toBe("flybots")
    expect(PM_HUB_APP_SCOPE_HEADER).toBe("appScope")
  })
  test("withAppScope adds the field without mutating the original payload", () => {
    const payload = { type: "sync_pms", pms: [] }
    const scoped = withAppScope(payload)
    expect(scoped).toEqual({ type: "sync_pms", pms: [], appScope: "flybots" })
    expect(payload).toEqual({ type: "sync_pms", pms: [] })
    expect(withAppScope({ appScope: "aerie" }).appScope).toBe("flybots")
  })
  test("appScopeHeaders keeps existing headers and always declares flybots", () => {
    expect(appScopeHeaders({ authorization: "Bearer t" })).toEqual({ authorization: "Bearer t", appScope: "flybots" })
    expect(appScopeHeaders()).toEqual({ appScope: "flybots" })
    expect(appScopeHeaders({ appScope: "aerie" }).appScope).toBe("flybots")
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
  })
})