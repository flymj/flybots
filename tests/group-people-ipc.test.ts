import { describe, expect, test } from "bun:test"
import { CHANNELS, CHANNEL_SURFACES, parsers } from "../src/shared/ipc.ts"

const G = "G0000000000000000000000001"
const A = { ownerAccountId: "acct-me", agentId: "a1" }
const CODE = "vxgi1_abcdefghijklmnop"
const bad = (channel: keyof typeof parsers | string, raw: unknown) => expect(() => (parsers as Record<string, (r: unknown) => unknown>)[channel as string]!(raw)).toThrow()
const ok = (channel: string, raw: unknown) => (parsers as Record<string, (r: unknown) => unknown>)[channel]!(raw)

describe("people IPC", () => {
  test("every new channel is the chat window's only", () => {
    for (const name of ["groupsInvite", "groupsInviteCopy", "groupsInvitations", "groupsJoinPreview", "groupsJoinAccept", "groupsPeopleRole", "groupsPeopleRemove", "groupsLeave", "groupsControlsSet", "groupsDraftsDecide"] as const) expect(CHANNEL_SURFACES[CHANNELS[name]]).toEqual(["main"])
  })
  test("invite: bounded expiry and a one-line note; no code field exists", () => {
    expect(ok(CHANNELS.groupsInvite, { botId: "voxloom", groupId: G, expiresInDays: 7, note: "hi" })).toMatchObject({ expiresInDays: 7 })
    bad(CHANNELS.groupsInvite, { botId: "voxloom", groupId: G, expiresInDays: 31 })
    bad(CHANNELS.groupsInvite, { botId: "voxloom", groupId: G, note: "a\nb" })
    bad(CHANNELS.groupsInvite, { botId: "voxloom", groupId: G, code: CODE })
    bad(CHANNELS.groupsInviteCopy, { handle: "x" })
    bad(CHANNELS.groupsInviteCopy, { handle: "handle1234567", code: CODE })
  })
  test("join preview: clipboard takes no code, text takes a well-formed one", () => {
    expect(ok(CHANNELS.groupsJoinPreview, { source: { mode: "clipboard" } })).toEqual({ source: { mode: "clipboard" } })
    expect(ok(CHANNELS.groupsJoinPreview, { source: { mode: "text", code: ` ${CODE}\n` } })).toEqual({ source: { mode: "text", code: CODE } })
    bad(CHANNELS.groupsJoinPreview, { source: { mode: "clipboard", code: CODE } })
    bad(CHANNELS.groupsJoinPreview, { source: { mode: "text", code: "not a code" } })
    bad(CHANNELS.groupsJoinPreview, { source: { mode: "file" } })
  })
  test("join accept: agents or just me, never both, never neither", () => {
    expect(ok(CHANNELS.groupsJoinAccept, { handle: "handle1234567", botId: "voxloom", agents: [A], asHumanOnly: false })).toBeTruthy()
    expect(ok(CHANNELS.groupsJoinAccept, { handle: "handle1234567", botId: "voxloom", agents: [], asHumanOnly: true })).toBeTruthy()
    bad(CHANNELS.groupsJoinAccept, { handle: "handle1234567", botId: "voxloom", agents: [], asHumanOnly: false })
    bad(CHANNELS.groupsJoinAccept, { handle: "handle1234567", botId: "voxloom", agents: [A], asHumanOnly: true })
  })
  test("people: handles only, role enum; controls: all five, bounded", () => {
    expect(ok(CHANNELS.groupsPeopleRole, { botId: "voxloom", groupId: G, person: "pabcdefghijklmn", role: "admin" })).toBeTruthy()
    bad(CHANNELS.groupsPeopleRole, { botId: "voxloom", groupId: G, person: "acct-bob", role: "admin" })
    bad(CHANNELS.groupsPeopleRole, { botId: "voxloom", groupId: G, person: "pabcdefghijklmn", role: "owner" })
    const controls = { reply: "ask_me", muted: false, dailyRuns: 10, dailyRunsFromOthers: null, files: "none" }
    expect(ok(CHANNELS.groupsControlsSet, { botId: "voxloom", groupId: G, agent: A, controls })).toBeTruthy()
    bad(CHANNELS.groupsControlsSet, { botId: "voxloom", groupId: G, agent: A, controls: { ...controls, dailyRuns: 10_001 } })
    bad(CHANNELS.groupsControlsSet, { botId: "voxloom", groupId: G, agent: A, controls: { ...controls, files: "documents" } })
    bad(CHANNELS.groupsControlsSet, { botId: "voxloom", groupId: G, agent: A, controls: { reply: "ask_me" } })
    bad(CHANNELS.groupsDraftsDecide, { botId: "voxloom", groupId: G, agent: A, grantSeq: 1, decision: "edit" })
  })
  test("held drafts takes no payload and is the chat window's", () => {
    expect(ok(CHANNELS.groupsDraftsHeld, undefined)).toBeUndefined(); bad(CHANNELS.groupsDraftsHeld, { botId: "voxloom" })
    expect(CHANNEL_SURFACES[CHANNELS.groupsDraftsHeld]).toEqual(["main"])
  })
  test("the settings patch takes appearOffline as a boolean", () => {
    expect(ok(CHANNELS.settingsUpdate, { appearOffline: true })).toEqual({ appearOffline: true })
    bad(CHANNELS.settingsUpdate, { appearOffline: "yes" })
  })
})
