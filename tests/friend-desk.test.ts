// "Add ann as a friend", said to an Agent: the engine asks this app, which does what its own windows do, wherever the person's friends are.
import { describe, expect, test } from "bun:test"
import { AgentApiError, type AgentBackend, type FriendAsk, type FriendAskAnswer } from "../vendor/voxloom-agent-client/src/index.ts"
import { FriendDesk } from "../src/main/friend-desk.ts"
import type { ContactRowView } from "../src/shared/contacts.ts"
import { FRIEND_REFUSALS, type FriendPlace, type FriendRequestRow } from "../src/shared/friends.ts"

const HOST = "account-vm", VISIT = "visit-studio", LOCAL = "voxloom", MINE = "AAAA"
const place = (botId: string, address: string | null): FriendPlace => ({ botId, name: botId, username: "me", address, problem: null, blocked: [] })
const contact = (extra: Partial<ContactRowView>): ContactRowView => ({ contactId: "ct_0001", state: "active", name: "ann", fingerprint: "BBBB", note: null, endedBy: null, noticePending: false, updatedAt: 1, ...extra })
const request = (extra: Partial<FriendRequestRow> = {}): FriendRequestRow => ({ botId: HOST, requestId: "fr_00000001", direction: "in", name: "bobby", state: "pending", note: "hi", createdAt: 1, ...extra })

function harness(ask: Omit<Extract<FriendAsk, { action: "add" }>, "askId"> | Omit<Extract<FriendAsk, { action: "answer" }>, "askId"> | { action: "list" },
  o: { places?: FriendPlace[]; contacts?: ContactRowView[]; requests?: FriendRequestRow[]; home?: string; refuse?: Record<string, string>; own?: boolean; taken?: boolean; outcome?: "sent" | "connected" | "connecting"; broken?: boolean } = {}) {
  const calls: string[] = [], answers: FriendAskAnswer[] = []
  const view = { places: o.places ?? [place(HOST, "me@10.0.0.5")], reason: null, requests: o.requests ?? [] }
  const desk = new FriendDesk({
    registry: { call: async (botId: string, fn: (value: AgentBackend) => Promise<unknown>) => await fn({
      takeFriendAsk: async (askId: string) => { calls.push(`take ${botId}`); if (o.taken === true) throw new AgentApiError("not_found", "taken", 404); return { askId, ...ask } },
      answerFriendAsk: async (_id: string, answer: FriendAskAnswer) => { answers.push(answer) },
    } as unknown as AgentBackend) } as never,
    friends: {
      list: async () => { if (o.broken === true) throw new TypeError("secret detail"); return view },
      ask: async (botId, input) => { calls.push(`ask ${botId} ${input.username} ${input.note ?? ""}`); const code = o.refuse?.[botId]; if (code !== undefined) throw new AgentApiError("not_found", FRIEND_REFUSALS[code]!, 404, code); return { ...view, outcome: o.outcome ?? "sent" } },
      accept: async (botId, id) => { calls.push(`accept ${botId} ${id}`); return { ...view, outcome: o.outcome ?? "connected" } },
      remove: async (botId, id) => { calls.push(`remove ${botId} ${id}`); return view },
    },
    contacts: {
      list: async () => ({ supported: true, reason: null, homeBotId: HOST, yourFingerprint: MINE, contacts: o.contacts ?? [] }),
      requestRow: async (address, note) => { calls.push(`address ${address} ${note ?? ""}`); if (o.own === true) throw new AgentApiError("invalid_request", "own", 400, "own_server"); return contact({ state: "pending_out" }) },
      accept: async (id) => { calls.push(`contact accept ${id}`); return null as never }, decline: async (id) => { calls.push(`contact decline ${id}`); return null as never },
    },
    home: () => o.home ?? HOST, local: LOCAL, nameOf: (botId) => botId, visiting: (botId) => botId === VISIT,
    onChange: () => { calls.push("changed") },
  })
  return { calls, answers, on: async (botId: string) => { await desk.asked(botId, "fa_1"); return answers[0] } }
}

describe("an Agent adds a friend", () => {
  test.each([HOST, LOCAL])("from %s: the request goes out where the person's friends are", async (engine) => {
    const h = harness({ action: "add", to: "bobby", note: "hi" })
    expect(await h.on(engine)).toEqual({ ok: true, outcome: "sent", name: "bobby" })
    expect(h.calls).toEqual([`take ${engine}`, `ask ${HOST} bobby hi`, "changed"])
  })
  test("another server of theirs learns nothing about their friends, and one they only visit is not even asked", async () => {
    const h = harness({ action: "list" }, { contacts: [contact({})] })
    expect(await h.on("ssh-box")).toMatchObject({ ok: false, code: "friends_elsewhere" })
    expect(JSON.stringify(h.answers)).not.toContain("ann")
    const visit = harness({ action: "list" })
    expect(await visit.on(VISIT)).toBeUndefined()
    expect(visit.calls).toEqual([])
  })
  test("what another computer has taken is left alone", async () => {
    const h = harness({ action: "add", to: "bobby" }, { taken: true })
    expect(await h.on(HOST)).toBeUndefined()
    expect(h.calls).toEqual([`take ${HOST}`])
  })
  test("somebody on another server is asked by address; somebody on this one by the username in it", async () => {
    const far = harness({ action: "add", to: "ann@10.0.0.9", note: "hi" })
    expect(await far.on(LOCAL)).toEqual({ ok: true, outcome: "sent", name: "ann" })
    expect(far.calls).toContain("address ann@10.0.0.9 hi")
    const near = harness({ action: "add", to: "ann@10.0.0.5" })
    await near.on(LOCAL)
    expect(near.calls).toEqual([`take ${LOCAL}`, `ask ${HOST} ann `, "changed"])
    // The same server under a name of its own.
    const named = harness({ action: "add", to: "ann@vm.local" }, { own: true })
    await named.on(LOCAL)
    expect(named.calls.slice(1, 3)).toEqual(["address ann@vm.local ", `ask ${HOST} ann `])
  })
  test("a username is looked for on both servers, and only a wrong name goes on to the next", async () => {
    const places = [place(HOST, "me@10.0.0.5"), place(VISIT, null)]
    const second = harness({ action: "add", to: "bobby" }, { places, refuse: { [HOST]: "user_not_found" } })
    expect(await second.on(HOST)).toMatchObject({ ok: true, outcome: "sent" })
    expect(second.calls).toContain(`ask ${VISIT} bobby `)
    const nowhere = harness({ action: "add", to: "bobby" }, { places, refuse: { [HOST]: "user_not_found", [VISIT]: "user_not_found" } })
    expect(await nowhere.on(HOST)).toEqual({ ok: false, code: "user_not_found", message: FRIEND_REFUSALS.user_not_found! })
    const often = harness({ action: "add", to: "bobby" }, { places, refuse: { [HOST]: "tries_exceeded" } })
    expect(await often.on(HOST)).toMatchObject({ ok: false, code: "tries_exceeded" })
    expect(often.calls).not.toContain(`ask ${VISIT} bobby `)
  })
  test("without a server a username is not enough, a wrong address is said so, and a friend is not asked again", async () => {
    expect(await harness({ action: "add", to: "bobby" }, { places: [], home: LOCAL }).on(LOCAL)).toMatchObject({ ok: false, code: "no_server" })
    expect(await harness({ action: "add", to: "bobby@" }).on(LOCAL)).toMatchObject({ ok: false, code: "address_invalid" })
    const known = harness({ action: "add", to: "ann" }, { contacts: [contact({ fingerprint: MINE })] })
    expect(await known.on(HOST)).toEqual({ ok: true, outcome: "connected", name: "ann" })
    expect(known.calls.some((call) => call.startsWith("ask"))).toBe(false)
    const namesake = harness({ action: "add", to: "ann" }, { contacts: [contact({})] })
    await namesake.on(HOST)
    expect(namesake.calls).toContain(`ask ${HOST} ann `)
  })
})

test("the list has friends and the requests of both kinds, and an answer goes to the kind it is", async () => {
  const contacts = [contact({}), contact({ contactId: "ct_0002", state: "pending_in", name: "cy" }), contact({ contactId: "ct_0003", state: "removed", name: "old" })], requests = [request()]
  expect(await harness({ action: "list" }, { contacts, requests }).on(LOCAL)).toEqual({ ok: true, list: { friends: ["ann"], address: "me@10.0.0.5", requests: [
    { requestId: "fr_00000001", name: "bobby", direction: "in", state: "pending", note: "hi" }, { requestId: "ct_0002", name: "cy", direction: "in", state: "pending" },
  ] } })
  const run = async (requestId: string, accept: boolean) => { const h = harness({ action: "answer", requestId, accept }, { contacts, requests }); return [await h.on(LOCAL), h.calls[1]] as const }
  expect(await run("fr_00000001", true)).toEqual([{ ok: true, outcome: "connected", name: "bobby" }, `accept ${HOST} fr_00000001`])
  expect(await run("fr_00000001", false)).toEqual([{ ok: true, outcome: "declined", name: "bobby" }, `remove ${HOST} fr_00000001`])
  expect(await run("ct_0002", true)).toEqual([{ ok: true, outcome: "connected", name: "cy" }, "contact accept ct_0002"])
  expect(await run("ct_0002", false)).toEqual([{ ok: true, outcome: "declined", name: "cy" }, "contact decline ct_0002"])
  expect(await run("ct_0001", true)).toMatchObject([{ ok: false, code: "request_not_found" }, undefined])
})

test("an unexpected failure tells the Agent no detail", async () => {
  expect(await harness({ action: "add", to: "bobby" }, { broken: true }).on(HOST)).toEqual({ ok: false, code: "internal_error", message: "没有成功，请稍后再试。" })
})
