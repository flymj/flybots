import { describe, expect, test } from "bun:test"
import { hubRailContacts } from "../src/renderer/state/hub-contacts.ts"
import type { PmHubPeerEntry, PmHubSnapshot } from "../src/shared/pm-hub-types.ts"

const SELF = "pm_self"

const peer = (pmId: string, online: boolean, name = pmId): PmHubPeerEntry => ({
  pmId,
  username: "flymjj",
  name,
  clientKind: "desktop",
  hostname: "some-host",
  publicKey: "pk",
  endpoints: [],
  online,
  updatedAt: 1,
})

const snapshot = (pms: PmHubPeerEntry[], loggedIn = true): PmHubSnapshot => ({
  loggedIn,
  serverUrl: "https://hub.example",
  username: "flymjj",
  connected: true,
  selfPmId: SELF,
  selfName: "This-Mac",
  pms,
})

describe("hubRailContacts", () => {
  test("counts only other devices of the account, not this machine or its local agents", () => {
    const contacts = hubRailContacts(snapshot([
      peer(SELF, true),
      peer(`${SELF}::agent-a`, true),
      peer(`${SELF}::agent-b`, true),
      peer("pm_other", true, "reframe"),
    ]))
    expect(contacts).toEqual([
      { id: "hub:pm_other", direction: "out", state: "active", name: "reframe", fingerprint: "pm_other" },
    ])
  })
  test("an offline device leaves the rail and the account-row badge", () => {
    const pms = [peer(SELF, true), peer("pm_other", true), peer("pm_gone", false)]
    expect(hubRailContacts(snapshot(pms)).map((c) => c.fingerprint)).toEqual(["pm_other"])
    const allOffline = [peer(SELF, true), peer("pm_other", false), peer("pm_gone", false)]
    expect(hubRailContacts(snapshot(allOffline))).toEqual([])
  })
  test("offline local-agent copies never count even when the hub keeps them listed", () => {
    const contacts = hubRailContacts(snapshot([
      peer(`${SELF}::stale`, false),
      peer("pm_other", false),
    ]))
    expect(contacts).toEqual([])
  })
  test("logged out or no snapshot yet shows nothing", () => {
    expect(hubRailContacts(null)).toEqual([])
    expect(hubRailContacts(snapshot([peer("pm_other", true)], false))).toEqual([])
  })
  test("an empty selfPmId does not exclude every peer by prefix", () => {
    const bare = { ...snapshot([peer("pm_other", true)]), selfPmId: "" }
    expect(hubRailContacts(bare).map((c) => c.fingerprint)).toEqual(["pm_other"])
  })
})