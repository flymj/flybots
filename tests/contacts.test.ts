import { describe, expect, test } from "bun:test"
import { AgentApiError, type AgentBackend, type ContactView } from "../vendor/voxloom-agent-client/src/index.ts"
import { Contacts, currentContacts } from "../src/main/contacts.ts"
import { CHANNELS, CHANNEL_SURFACES, parseAccountHint, parsers } from "../src/shared/ipc.ts"
import { hintKindOf } from "../src/main/account-events.ts"
import { CONTACT_REFUSALS, NO_CONTACTS_ENGINE, type ContactRowView } from "../src/shared/contacts.ts"
import { checkP2pRelayCertPin, checkP2pRelayUrl } from "../src/shared/network-settings.ts"
import { parseSettings, memorySettingsIo, SettingsStore } from "../src/main/settings.ts"
import { SettingsService } from "../src/main/settings-service.ts"
import { noDesktop } from "../src/main/desktop.ts"
import { BotKeyStore } from "../src/main/key-store.ts"
import { packagedEngineEnv } from "../src/main/host-env.ts"

const CARD = `vxc1_${"A".repeat(60)}_0123abcd`
const ID = (n: number) => `ct_${String(n).padStart(22, "0")}`
const view = (n: number, state: ContactView["state"], extra: Partial<ContactView> = {}): ContactView => ({
  contactId: ID(n), state, direction: state === "pending_in" ? "in" : "out", peer: { displayName: `Peer ${n}`, engineFingerprint: "abcd-ef01-2345-6789" }, createdAt: 1, updatedAt: 2, ...extra,
})

function harness(opts: { contacts?: boolean; requests?: boolean; clipboard?: string; refuse?: string; confirm?: boolean; unreachableOnce?: boolean } = {}) {
  let unreachable = opts.unreachableOnce === true
  const calls: string[] = []
  const copied: string[] = []
  const rows: ContactView[] = [view(1, "pending_in", { note: "IPD\u0007pilot" })]
  const refuse = (): never => { throw new AgentApiError("not_granted", "raw engine words", 403, opts.refuse) }
  const backend: Partial<AgentBackend> = {
    meta: async () => ({ engine: { id: "eng_x", publicKey: "k", fingerprint: "aaaa-bbbb-cccc-dddd" } }) as never,
    listContacts: async () => { calls.push("list"); return rows },
    syncContacts: async () => { calls.push("sync"); return rows },
    getContact: async (id) => rows.find((row) => row.contactId === id) ?? (() => { throw new AgentApiError("not_found", "gone", 404, "not_found") })(),
    acceptContact: async (id) => { calls.push(`accept ${id}`); rows[0] = { ...rows[0]!, state: "active" }; return rows[0]! },
    declineContact: async (id) => { calls.push(`decline ${id}`); return rows[0]! },
    removeContact: async (id) => { calls.push(`remove ${id}`); return rows[0]! },
    createContactInvite: async (input) => { calls.push(`card ${JSON.stringify(input)}`); if (opts.refuse !== undefined) refuse(); return { inviteId: "ci_0123456789abcdef", code: CARD, expiresAt: 99 } },
    contactInvites: async () => [{ inviteId: "ci_0123456789abcdef", state: "open", expired: true, createdAt: 1, expiresAt: 5 }, { inviteId: "ci_abcdefghijklmnop", state: "used", expired: false, createdAt: 1, expiresAt: 999_999 }],
    revokeContactInvite: async (id) => { calls.push(`revoke ${id}`); return { inviteId: id, state: "revoked", expired: false, createdAt: 1, expiresAt: 5 } },
    previewContactCard: async (code) => { calls.push(`preview ${code.slice(0, 5)}`); return { peer: { displayName: "Ada\nLovelace", engineFingerprint: "1111-2222-3333-4444" }, existing: null, privateAddress: true, note: "hello" } },
    requestContact: async (input) => { calls.push(`request ${JSON.stringify(input)}`); if (opts.refuse !== undefined) refuse(); rows.push(view(3, "pending_out")); return rows.at(-1)! },
    connectContact: async (code, options) => {
      calls.push(`connect ${code.slice(0, 5)} ${JSON.stringify(options ?? {})}`)
      if (unreachable) { unreachable = false; throw new AgentApiError("unavailable", "raw", 503, "peer_unreachable") }
      if (opts.refuse !== undefined) refuse(); rows.push(view(2, "pending_out")); return rows[1]! },
  }
  const registry = {
    call: async <T>(_botId: string, fn: (backend: AgentBackend) => Promise<T>) => await fn(backend as AgentBackend),
    features: async () => ({ contacts: opts.contacts ?? true, contactRequests: opts.requests ?? true }) as never,
  }
  let handles = 0
  const contacts = new Contacts({
    registry: registry as never, home: () => "voxloom",
    clipboard: { readText: async () => opts.clipboard ?? "", writeText: async (text) => { copied.push(text) } },
    newHandle: () => `handle${String(++handles).padStart(6, "0")}`,
    ...(opts.confirm === undefined ? {} : { confirm: { removeContact: async () => opts.confirm! } }),
  })
  return { contacts, calls, copied, rows }
}

describe("contacts in the main process", () => {
  test("somebody on a server is asked by address; what is wrong is said in words", async () => {
    const ask = harness()
    expect((await ask.contacts.request("ann@30.1.2.3", "hi")).contacts.map((row) => row.state)).toContain("pending_out")
    expect(ask.calls[0]).toBe('request {"username":"ann","server":"http://30.1.2.3:47825","note":"hi"}')
    await expect(ask.contacts.request("ann")).rejects.toThrow("好友地址")
    await expect(harness({ requests: false }).contacts.request("ann@30.1.2.3")).rejects.toThrow("版本太旧")
    await expect(harness({ refuse: "peer_unsupported" }).contacts.request("ann@30.1.2.3")).rejects.toThrow("对方服务器")
    await expect(harness({ refuse: "own_code" }).contacts.request("ann@30.1.2.3")).rejects.toMatchObject({ toolCode: "own_server" })
    await expect(harness({ refuse: "user_not_found" }).contacts.request("ann@30.1.2.3")).rejects.toThrow(CONTACT_REFUSALS.user_not_found!)
  })

  test("a friendship that ended leaves no entry; a declined request goes when the person is asked again, or after a week", () => {
    const row = (contactId: string, state: ContactRowView["state"], updatedAt: number, extra: Partial<ContactRowView> = {}): ContactRowView => ({ contactId, state, name: "Bob", fingerprint: "ab", note: null, endedBy: null, noticePending: false, updatedAt, ...extra })
    const ids = (rows: ContactRowView[], now = 1_000) => currentContacts(rows, now).map((item) => item.contactId)
    expect(ids([row("a", "active", 9), row("b", "removed", 8), row("c", "removed", 7, { endedBy: "them" })])).toEqual(["a"])
    const refused = row("d", "declined", 5, { endedBy: "them" })
    expect(ids([refused])).toEqual(["d"])
    expect(ids([row("e", "pending_out", 9), refused])).toEqual(["e"])
    expect(ids([row("f", "pending_out", 9, { name: "Eve" }), refused, row("g", "declined", 4, { endedBy: "them" }), row("h", "declined", 3, { endedBy: "you", name: "Eve" })])).toEqual(["f", "d"])
    expect(ids([refused], 8 * 86_400_000)).toEqual([])
  })

  test("the list is names, fingerprints and states only; text is one bounded line", async () => {
    const { contacts } = harness()
    const view = await contacts.list()
    expect(view).toEqual({ supported: true, reason: null, homeBotId: "voxloom", yourFingerprint: "aaaa:bbbb:cccc:dddd", contacts: [{ contactId: ID(1), state: "pending_in", name: "Peer 1", fingerprint: "abcd:ef01:2345:6789", note: "IPD pilot", endedBy: null, noticePending: false, updatedAt: 2 }] })
  })

  test("this computer's fingerprint follows the engine (a restart on another data directory is another key)", async () => {
    let now = 1_000
    let fingerprint = "aaaa-bbbb-cccc-dddd"
    const backend = { meta: async () => ({ engine: { id: "eng_x", publicKey: "k", fingerprint } }), listContacts: async () => [] }
    const contacts = new Contacts({
      registry: { call: async <T>(_b: string, fn: (b: AgentBackend) => Promise<T>) => await fn(backend as unknown as AgentBackend), features: async () => ({ contacts: true }) as never } as never,
      home: () => "voxloom", clipboard: { readText: async () => "" },
      clock: { now: () => now, setTimeout: () => null, clearTimeout: () => undefined } as never,
    })
    expect((await contacts.list()).yourFingerprint).toBe("aaaa:bbbb:cccc:dddd")
    fingerprint = "1111-2222-3333-4444"
    expect((await contacts.list()).yourFingerprint).toBe("aaaa:bbbb:cccc:dddd")
    now += 61_000
    expect((await contacts.list()).yourFingerprint).toBe("1111:2222:3333:4444")
  })

  test("an engine without contacts says so instead of failing", async () => {
    const { contacts, calls } = harness({ contacts: false })
    expect(await contacts.list()).toEqual({ supported: false, reason: NO_CONTACTS_ENGINE, homeBotId: "voxloom", yourFingerprint: null, contacts: [] })
    expect(calls).toEqual([])
    await expect(contacts.createCard({})).rejects.toMatchObject({ message: NO_CONTACTS_ENGINE })
  })

  test("a card stays here: the page gets a handle and a fingerprint, and main copies it", async () => {
    const { contacts, copied, calls } = harness()
    const made = await contacts.createCard({ note: "hi" })
    expect(made).toMatchObject({ status: "ready", handle: "handle000001", yourFingerprint: "aaaa:bbbb:cccc:dddd", inviteId: "ci_0123456789abcdef", expiresAt: 99 })
    expect(JSON.stringify(made)).not.toContain(CARD)
    expect(calls).toContain('card {"note":"hi","reusable":true,"friend":true}')
    const oneTime = await contacts.createCard({ note: "once", reusable: false })
    expect(oneTime.status).toBe("ready")
    expect(calls).toContain('card {"note":"once","expiresInDays":7}')
    await contacts.copyCard("handle000001")
    expect(copied).toEqual([CARD])
    contacts.discard("handle000001")
    await expect(contacts.copyCard("handle000001")).rejects.toMatchObject({ code: "not_found" })
  })

  test("no public address is an outcome with its sentence, not an error", async () => {
    const { contacts } = harness({ refuse: "no_public_origin" })
    expect(await contacts.createCard({})).toMatchObject({ status: "no_public_origin", reason: CONTACT_REFUSALS.no_public_origin })
  })

  test("cards: an open card past its time reads expired", async () => {
    const { contacts } = harness()
    expect((await contacts.cards()).cards.map((card) => card.state)).toEqual(["expired", "used"])
    expect((await contacts.revokeCard("ci_0123456789abcdef")).supported).toBe(true)
  })

  test("preview from the clipboard holds the card; a private address needs the person's yes to connect", async () => {
    const { contacts, calls } = harness({ clipboard: `  ${CARD.slice(0, 20)}\n${CARD.slice(20)} ` })
    const outcome = await contacts.preview({ mode: "clipboard" })
    expect(outcome).toEqual({ status: "ready", preview: { handle: "handle000001", name: "Ada Lovelace", fingerprint: "1111:2222:3333:4444", note: "hello", privateAddress: true, existing: null } })
    await expect(contacts.connect("handle000001", { allowPrivate: false })).rejects.toMatchObject({ toolCode: "private_address" })
    const after = await contacts.connect("handle000001", { allowPrivate: true })
    expect(calls).toContain('connect vxc1_ {"allowPrivate":true}')
    expect(after.contacts.map((row) => row.state)).toEqual(["pending_in", "pending_out"])
    await expect(contacts.connect("handle000001", { allowPrivate: true })).rejects.toMatchObject({ code: "not_found" })
  })

  test("an empty clipboard or a foreign string is refused before the engine is asked", async () => {
    expect(await harness().contacts.preview({ mode: "clipboard" })).toMatchObject({ status: "empty" })
    const { contacts, calls } = harness({ clipboard: "vxgi1_not-a-contact-card" })
    await expect(contacts.preview({ mode: "clipboard" })).rejects.toMatchObject({ toolCode: "invalid_code" })
    expect(calls).toEqual([])
  })

  test("the engine's refusals are put in the app's words; a transient one keeps the card for another try", async () => {
    const used = harness({ clipboard: CARD, refuse: "invite_used" })
    const first = await used.contacts.preview({ mode: "clipboard" })
    const handle = first.status === "ready" ? first.preview.handle : ""
    await expect(used.contacts.connect(handle, { allowPrivate: true })).rejects.toMatchObject({ message: CONTACT_REFUSALS.invite_used })
    await expect(used.contacts.connect(handle, { allowPrivate: true })).rejects.toMatchObject({ code: "not_found" })

    const down = harness({ clipboard: CARD, unreachableOnce: true })
    const preview = await down.contacts.preview({ mode: "clipboard" })
    const kept = preview.status === "ready" ? preview.preview.handle : ""
    await expect(down.contacts.connect(kept, { allowPrivate: true })).rejects.toMatchObject({ code: "unavailable", message: CONTACT_REFUSALS.peer_unreachable })
    expect((await down.contacts.connect(kept, { allowPrivate: true })).contacts.map((row) => row.state)).toEqual(["pending_in", "pending_out"])
  })

  test("accept, decline and remove; removal asks the native confirmation first", async () => {
    const yes = harness({ confirm: true })
    expect((await yes.contacts.accept(ID(1))).contacts[0]!.state).toBe("active")
    await yes.contacts.decline(ID(1))
    await yes.contacts.remove(ID(1))
    expect(yes.calls).toEqual(expect.arrayContaining([`accept ${ID(1)}`, `decline ${ID(1)}`, `remove ${ID(1)}`]))
    const no = harness({ confirm: false })
    expect(await no.contacts.remove(ID(1))).toEqual({ cancelled: true })
    expect(no.calls).not.toContain(`remove ${ID(1)}`)
  })
})

describe("contacts IPC", () => {
  const ok = (channel: string, raw: unknown) => (parsers as Record<string, (r: unknown) => unknown>)[channel]!(raw)
  const bad = (channel: string, raw: unknown) => expect(() => ok(channel, raw)).toThrow()

  test("every contacts channel is the chat window's only", () => {
    for (const name of ["contactsList", "contactsSync", "contactsAccept", "contactsDecline", "contactsRemove", "contactsCardCreate", "contactsCardCopy", "contactsCardDiscard", "contactsCards", "contactsCardRevoke", "contactsPreview", "contactsConnect"] as const) {
      expect(CHANNEL_SURFACES[CHANNELS[name]]).toEqual(["main"])
    }
  })

  test("payloads: ids by pattern, a bounded one-line note, no card field anywhere but a typed preview", () => {
    expect(ok(CHANNELS.contactsList, undefined)).toBeUndefined()
    bad(CHANNELS.contactsList, { botId: "voxloom" })
    expect(ok(CHANNELS.contactsAccept, { contactId: ID(3) })).toEqual({ contactId: ID(3) })
    bad(CHANNELS.contactsAccept, { contactId: "acct-bob" })
    bad(CHANNELS.contactsRemove, { contactId: ID(3), name: "Bob" })
    expect(ok(CHANNELS.contactsCardCreate, { note: " hi ", expiresInDays: 30 })).toEqual({ note: "hi", expiresInDays: 30 })
    expect(ok(CHANNELS.contactsCardCreate, { note: "" })).toEqual({})
    bad(CHANNELS.contactsCardCreate, { expiresInDays: 31 })
    bad(CHANNELS.contactsCardCreate, { note: "a\nb" })
    bad(CHANNELS.contactsCardCreate, { code: CARD })
    bad(CHANNELS.contactsCardCopy, { handle: "x" })
    bad(CHANNELS.contactsCardRevoke, { inviteId: "inv_1" })
    expect(ok(CHANNELS.contactsPreview, { source: { mode: "clipboard" } })).toEqual({ source: { mode: "clipboard" } })
    expect(ok(CHANNELS.contactsPreview, { source: { mode: "text", code: ` ${CARD}\n` } })).toEqual({ source: { mode: "text", code: CARD } })
    bad(CHANNELS.contactsPreview, { source: { mode: "text", code: "vxgi1_abcdefghijk" } })
    bad(CHANNELS.contactsPreview, { source: { mode: "clipboard", code: CARD } })
    expect(ok(CHANNELS.contactsConnect, { handle: "handle000001", allowPrivate: false })).toEqual({ handle: "handle000001", allowPrivate: false })
    bad(CHANNELS.contactsConnect, { handle: "handle000001" })
  })

  test("contact.changed becomes a contacts hint that names nothing", () => {
    expect(hintKindOf({ type: "contact.changed", seq: 1, at: 1, contactId: ID(1) })).toBe("contacts")
    expect(parseAccountHint({ botId: "voxloom", kind: "contacts" })).toEqual({ botId: "voxloom", kind: "contacts" })
    expect(parseAccountHint({ botId: "voxloom", kind: "contacts", contactId: ID(1) })).toBeNull()
  })

  test("1-click DM, C2 grants & peer A2A RPC, and C4 contact group invites", async () => {
    const calls: string[] = []
    const rpcCalls: unknown[] = []
    const backend: Partial<AgentBackend> = {
      meta: async () => ({ engine: { id: "eng_x", publicKey: "k", fingerprint: "aaaa-bbbb-cccc-dddd", relay: { configured: true, connected: true, url: "https://relay.example.com" } } }) as never,
      listContacts: async () => [view(1, "active", { dmGroupId: "grp_dm_001" })],
      openContactChat: async (contactId) => { calls.push(`dm ${contactId}`); return { groupId: "grp_dm_001", created: true, pending: false } },
      contactGrants: async (contactId) => ({ contactId, allowGroupInvites: true, agents: [{ agent: { ownerAccountId: "acct-me", agentId: "sla" }, name: "SLA", dailyRuns: 5, usedToday: 1 }], updatedAt: 100 }),
      setContactGrants: async (contactId, input) => { calls.push(`grants ${contactId} ${JSON.stringify(input)}`); return { contactId, allowGroupInvites: input.allowGroupInvites ?? true, agents: (input.agents ?? []).map((a) => ({ agent: { ownerAccountId: a.ownerAccountId, agentId: a.agentId }, name: a.agentId, dailyRuns: a.dailyRuns ?? null, usedToday: 0 })), updatedAt: 200 } },
      contactPeerAgents: async () => [{ agentId: "helper", name: "Bob Helper\nLine2", description: "Helps with tasks", streaming: true, dailyRuns: 3, usedToday: 1 }],
      contactPeerAgentCard: async (_contactId, agentId) => ({
        name: "Bob Helper",
        description: "Helps",
        version: "1",
        supportedInterfaces: [{ url: `vxp2p://eng_bob/a2a/agents/${agentId}`, protocolBinding: "JSONRPC", protocolVersion: "1.0" }],
        capabilities: { streaming: false },
      }),
      contactPeerAgentRpc: async (_contactId, _agentId, body) => {
        rpcCalls.push(body)
        const rpc = body as { id?: number; method?: string; params?: { message?: { contextId?: string } } }
        return Response.json({
          jsonrpc: "2.0",
          id: rpc.id ?? 1,
          result: {
            task: {
              id: "task-c2-1",
              contextId: rpc.params?.message?.contextId ?? "ctx-1",
              status: { state: "TASK_STATE_COMPLETED", timestamp: new Date().toISOString() },
              artifacts: [{ artifactId: "a1", parts: [{ text: "Answer over signed contact link!" }] }],
            },
          },
        })
      },
      inviteContactToGroup: async (contactId, input) => ({
        inviteId: "cgi_0123456789abcdef", contactId, peer: { displayName: "Bob", engineFingerprint: "1111-2222-3333-4444" },
        direction: "out", kind: "group", groupId: input.groupId, groupName: "Team Room", ...(input.note === undefined ? {} : { note: input.note }),
        state: "pending", expiresAt: 99999, createdAt: 10, updatedAt: 10,
      }),
      contactGroupInvites: async () => [{
        inviteId: "cgi_fedcba9876543210", contactId: ID(1), peer: { displayName: "Bob", engineFingerprint: "1111-2222-3333-4444" },
        direction: "in", kind: "group", groupId: "grp_team_1", groupName: "Team Room", note: "Join us",
        state: "pending", expiresAt: 99999, createdAt: 10, updatedAt: 10,
      }],
      acceptContactGroupInvite: async (inviteId, input) => { calls.push(`accept-gi ${inviteId} ${input?.asHumanOnly ?? false}`); return { groupId: "grp_team_1", joinSeq: 4, history: "from_join" } },
      declineContactGroupInvite: async (inviteId) => {
        calls.push(`decline-gi ${inviteId}`)
        return { inviteId, contactId: ID(1), peer: { displayName: "Bob", engineFingerprint: "1111-2222-3333-4444" }, direction: "in", kind: "group", groupId: "grp_team_1", groupName: "Team Room", state: "declined", expiresAt: 99999, createdAt: 10, updatedAt: 10 }
      },
    }
    const contacts = new Contacts({
      registry: { call: async <T>(_b: string, fn: (b: AgentBackend) => Promise<T>) => await fn(backend as AgentBackend), features: async () => ({ contacts: true }) as never } as never,
      home: () => "voxloom", clipboard: { readText: async () => "" }, ownAccount: () => "acct-me",
    })

    const listed = await contacts.list()
    expect(listed.relay).toEqual({ configured: true, connected: true })
    expect(listed.contacts[0]!.dmGroupId).toBe("grp_dm_001")

    expect(await contacts.openChat(ID(1))).toEqual({ botId: "voxloom", groupId: "grp_dm_001", created: true, pending: false })
    expect((await contacts.grants(ID(1))).agents).toEqual([{ agentId: "sla", dailyRuns: 5, usedToday: 1 }])
    const saved = await contacts.setGrants(ID(1), { allowGroupInvites: false, agents: [{ agentId: "sla", dailyRuns: 2 }] })
    expect(saved.allowGroupInvites).toBe(false)
    await contacts.setGrants(ID(1), { allowGroupInvites: true, joinGroups: false, agents: [] })
    expect(calls.at(-1)).toContain('"joinGroups":false')

    const peerAgents = await contacts.peerAgents(ID(1))
    expect(peerAgents).toEqual([{ agentId: "helper", name: "Bob Helper Line2", description: "Helps with tasks", dailyRuns: 3, usedToday: 1, remainingToday: 2 }])

    const asked = await contacts.askPeerAgent(ID(1), "helper", { message: "hello", conversationId: "conv-1" })
    expect(asked).toEqual({ taskId: "task-c2-1", conversationId: "conv-1", status: "completed", answer: "Answer over signed contact link!", question: null })
    expect(rpcCalls.length).toBe(1)

    const sentInvite = await contacts.inviteToGroup(ID(1), { groupId: "grp_team_1", note: "welcome" })
    expect(sentInvite.inviteId).toBe("cgi_0123456789abcdef")
    expect(sentInvite.contactFingerprint).toBe("1111:2222:3333:4444")
    const allInvites = await contacts.groupInvites()
    expect(allInvites.invites[0]!.groupName).toBe("Team Room")
    expect(await contacts.acceptGroupInvite("cgi_fedcba9876543210", { agents: [], asHumanOnly: true })).toEqual({ botId: "voxloom", groupId: "grp_team_1", joinSeq: 4, history: "from_join" })
    await contacts.declineGroupInvite("cgi_fedcba9876543210")
    expect(calls).toContain("decline-gi cgi_fedcba9876543210")
  })

  test("DM, C2, and C4 IPC channels are main-window only and strictly validated", () => {
    for (const name of ["contactsOpenChat", "contactsGrantsGet", "contactsGrantsSet", "contactsPeerAgents", "contactsPeerAsk", "contactsGroupInvite", "contactsGroupInvites", "contactsGroupInviteAccept", "contactsGroupInviteDecline"] as const) {
      expect(CHANNEL_SURFACES[CHANNELS[name]]).toEqual(["main"])
    }
    expect(ok(CHANNELS.contactsOpenChat, { contactId: ID(1) })).toEqual({ contactId: ID(1) })
    bad(CHANNELS.contactsOpenChat, { contactId: "bad" })
    expect(ok(CHANNELS.contactsGrantsSet, { contactId: ID(1), allowGroupInvites: true, agents: [{ agentId: "a1", dailyRuns: 10 }, { agentId: "a2", dailyRuns: null }] }))
      .toEqual({ contactId: ID(1), allowGroupInvites: true, agents: [{ agentId: "a1", dailyRuns: 10 }, { agentId: "a2", dailyRuns: null }] })
    bad(CHANNELS.contactsGrantsSet, { contactId: ID(1), allowGroupInvites: true, agents: [{ agentId: "a1", dailyRuns: -1 }] })
    bad(CHANNELS.contactsGrantsSet, { contactId: ID(1), allowGroupInvites: true, agents: [{ agentId: "a1", dailyRuns: 1 }, { agentId: "a1", dailyRuns: 2 }] })
    expect(ok(CHANNELS.contactsPeerAsk, { contactId: ID(1), agentId: "helper", message: "  hi  ", conversationId: "conv-1" }))
      .toEqual({ contactId: ID(1), agentId: "helper", message: "hi", conversationId: "conv-1" })
    bad(CHANNELS.contactsPeerAsk, { contactId: ID(1), agentId: "helper", message: "   " })
    expect(ok(CHANNELS.contactsGroupInvite, { contactId: ID(1), groupId: "01ARZ3NDEKTSV4RRFFQ69G5FAV", note: " hi ", expiresInDays: 7 }))
      .toEqual({ contactId: ID(1), groupId: "01ARZ3NDEKTSV4RRFFQ69G5FAV", note: "hi", expiresInDays: 7 })
    expect(ok(CHANNELS.contactsGroupInvites, undefined)).toBeUndefined()
    expect(ok(CHANNELS.contactsGroupInviteAccept, { inviteId: "cgi_0123456789abcdef", agents: [], asHumanOnly: true }))
      .toEqual({ inviteId: "cgi_0123456789abcdef", agents: [], asHumanOnly: true })
    bad(CHANNELS.contactsGroupInviteAccept, { inviteId: "cgi_0123456789abcdef", agents: [], asHumanOnly: false })
    expect(ok(CHANNELS.contactsGroupInviteDecline, { inviteId: "cgi_0123456789abcdef" }))
      .toEqual({ inviteId: "cgi_0123456789abcdef" })
  })

  test("C3 P2P relay URL/pin validation, settings persistence, and packagedEngineEnv pass-through", async () => {
    expect(checkP2pRelayUrl("wss://relay.example.com:47830")).toEqual({ ok: true, value: "https://relay.example.com:47830" })
    expect(checkP2pRelayUrl("ws://127.0.0.1:47830")).toEqual({ ok: true, value: "http://127.0.0.1:47830" })
    expect(checkP2pRelayUrl("http://relay.example.com:47830")).toEqual({ ok: true, value: "http://relay.example.com:47830" })
    expect(checkP2pRelayUrl("http://0.0.0.0:47830").ok).toBe(false)
    expect(checkP2pRelayUrl("http://169.254.169.254:47830").ok).toBe(false)
    expect(checkP2pRelayCertPin("AA".repeat(32))).toEqual({ ok: true, value: "aa".repeat(32) })
    expect(checkP2pRelayCertPin("not-a-pin").ok).toBe(false)

    const parsed = parseSettings(JSON.stringify({ p2pRelay: { enabled: true, url: "https://relay.example.com:47830", certPin: "ab".repeat(32) } }))
    expect(parsed.p2pRelay).toEqual({ enabled: true, url: "https://relay.example.com:47830", certPin: "ab".repeat(32) })

    const changed: unknown[] = []
    const store = new SettingsStore(memorySettingsIo())
    const keyStore = new BotKeyStore("/nonexistent", { isEncryptionAvailable: () => false, encryptString: () => Buffer.from(""), decryptString: () => "" })
    const svc = new SettingsService({ store, keys: keyStore, desktop: noDesktop, onP2pRelayChanged: (v) => changed.push(v) })
    await expect(svc.update({ p2pRelay: { enabled: true, url: null } })).rejects.toThrow(/relay URL/u)
    const updated = await svc.update({ p2pRelay: { enabled: true, url: "wss://relay.example.com:47830", certPin: "cd".repeat(32) } })
    expect(updated.p2pRelay).toEqual({ enabled: true, url: "https://relay.example.com:47830", certPin: "cd".repeat(32), configured: true, connected: false })
    expect(changed).toEqual([{ enabled: true, url: "https://relay.example.com:47830", certPin: "cd".repeat(32) }])

    const { env, dropped } = packagedEngineEnv({ VOXLOOM_P2P_RELAY_URL: "https://relay.example.com:47830", VOXLOOM_P2P_RELAY_CERT_PIN: "cd".repeat(32), VOXLOOM_DATA_DIR: "/tmp/other" })
    expect(env.VOXLOOM_P2P_RELAY_URL).toBe("https://relay.example.com:47830")
    expect(env.VOXLOOM_P2P_RELAY_CERT_PIN).toBe("cd".repeat(32))
    expect(dropped).toEqual(["VOXLOOM_DATA_DIR"])
  })
})
