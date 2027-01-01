import { describe, expect, test } from "bun:test"
import { hubRailContacts } from "../src/renderer/state/hub-contacts.ts"
import type { PmHubPeerEntry, PmHubSnapshot } from "../src/shared/pm-hub-types.ts"

const SELF = "pm_self"

const peer = (pmId: string, online: boolean, name = pmId): PmHubPeerEntry => ({
  pmId,
  username: "flymjj",
  name,
  clientKind: "flybots",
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
      { id: "hub:pm_other", direction: "out", state: "active", name: "reframe", fingerprint: "pm_other", hostname: "some-host" },
    ])
  })
  test("carries cleaned computer labels so agents with the same name from different machines stay distinguishable", () => {
    const contacts = hubRailContacts(snapshot([
      { ...peer("pm_a::flyclaw", true, "flyclaw"), hostname: "office-m5-pro.local" },
      { ...peer("pm_b::flyclaw", true, "flyclaw"), hostname: "home-studio.LOCAL" },
    ]))
    expect(contacts.map((c) => [c.name, c.hostname])).toEqual([
      ["flyclaw", "office-m5-pro"],
      ["flyclaw", "home-studio"],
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
  test("fail-closed: aerie and unknown-kind peers never enter the rail even while online", () => {
    const aerieDesktop = { ...peer("pm_aerie", true), clientKind: "desktop" }
    const aerieIos = { ...peer("pm_aerie_ios", true), clientKind: "aerie-ios" }
    const cli = { ...peer("pm_cli", true), clientKind: "cli" }
    const unknown = { ...peer("pm_unknown", true), clientKind: "" }
    const contacts = hubRailContacts(snapshot([peer("pm_flybots", true), aerieDesktop, aerieIos, cli, unknown]))
    expect(contacts.map((c) => c.fingerprint)).toEqual(["pm_flybots"])
  })
  test("a server-provided appScope wins over the self-reported clientKind", () => {
    const spoofed = { ...peer("pm_spoof", true), clientKind: "flybots", appScope: "aerie" }
    const mislabeled = { ...peer("pm_mislabeled", true), clientKind: "desktop", appScope: "flybots" }
    const contacts = hubRailContacts(snapshot([spoofed, mislabeled]))
    expect(contacts.map((c) => c.fingerprint)).toEqual(["pm_mislabeled"])
  })
})