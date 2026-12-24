// Friends by username in the main process: the account server introduces two people, their own engines become contacts, and no card reaches a page.
import { describe, expect, test } from "bun:test"
import { AgentApiError, type AgentBackend, type FriendRequest } from "../vendor/voxloom-agent-client/src/index.ts"
import { hintKindOf } from "../src/main/account-events.ts"
import { Friends } from "../src/main/friends.ts"
import { memorySettingsIo, SettingsStore } from "../src/main/settings.ts"
import { FRIEND_REFUSALS, friendAddress, parseFriendAddress } from "../src/shared/friends.ts"
import { CHANNELS, CHANNEL_SURFACES, parseAccountHint, parsers } from "../src/shared/ipc.ts"

const CARD = "vxc1_secretsecret", R = "fr_00000001", VISIT = "visit-studio"
const request = (extra: Partial<FriendRequest> = {}): FriendRequest => ({ requestId: R, direction: "in", name: "bobby", state: "pending", createdAt: 1, ...extra })

/** This person's own engine is `voxloom`; the server they signed in to is `visit-studio`, or their own engine is the server (`own`). */
function harness(options: { requests?: FriendRequest[]; own?: boolean; link?: boolean; crossed?: string; refuse?: string; connect?: () => void } = {}) {
  const calls: string[] = []
  let requests = options.requests ?? [], accepted: readonly string[] = [], signedIn = options.own !== true, link: { relayUrl: string; name: string } | null = null
  const view = () => ({ name: "ann", relayUrl: "https://studio.example", requests, blocked: ["mallory"] })
  const server = {
    friends: async () => view(),
    registerFriendEngine: async ({ engineId }: { engineId: string }) => { calls.push(`register ${engineId}`); return view() },
    requestFriend: async ({ username, card, note }: { username: string; card: string; note?: string }) => {
      calls.push(`ask ${username} ${card} ${note ?? ""}`)
      if (options.refuse !== undefined) throw new AgentApiError("not_found", "raw", 404, options.refuse)
      return { ...view(), crossed: options.crossed ?? null }
    },
    acceptFriend: async (id: string, engineId: string) => { calls.push(`accept ${id} ${engineId}`); requests = requests.map((item) => ({ ...item, state: "accepted" })); return { card: CARD, name: "bobby" } },
    finishFriend: async (id: string) => { calls.push(`finish ${id}`); requests = []; return view() },
    removeFriendRequest: async (id: string) => { calls.push(`remove ${id}`); requests = []; return view() },
    blockFriend: async (name: string) => { calls.push(`block ${name}`); return view() }, unblockFriend: async (name: string) => { calls.push(`unblock ${name}`); return view() },
  }
  const own = {
    meta: async () => ({ engine: { id: "eng_mine" } }),
    friendLink: async () => ({ link, engine: null }),
    setFriendLink: async (next: typeof link) => { calls.push(`link ${next?.relayUrl ?? "none"}`); link = next; return { link, engine: next === null ? null : { engineId: "eng_mine", publicKey: "k", proof: "p" } } },
    createContactInvite: async (input: { friend?: boolean }) => { calls.push(`card ${input.friend}`); return { code: CARD, inviteId: "ci_0123456789abcdef", expiresAt: 9 } },
    revokeContactInvite: async (id: string) => { calls.push(`revoke ${id}`); return {} },
    connectContact: async (card: string, input: object) => { options.connect?.(); calls.push(`connect ${card} ${JSON.stringify(input)}`); return {} },
    ...(options.own === true ? server : {}),
  }
  const friends = new Friends({
    registry: {
      call: async (botId: string, fn: (value: AgentBackend) => Promise<unknown>) => await fn((botId === "voxloom" ? own : server) as unknown as AgentBackend),
      features: async (botId: string) => ({ friends: botId === VISIT || options.own === true, friendLink: botId === "voxloom" && options.link !== false }),
    } as never,
    home: () => "voxloom", homeName: () => ({ name: "这台电脑", username: null }),
    visit: { get current() { return signedIn ? { record: { id: VISIT, name: "Studio", username: "ann" }, token: "t" } : undefined } } as never,
    accepted: { get: () => accepted, set: (ids) => { accepted = ids } },
  })
  return { friends, calls, accepted: () => accepted, leave: () => { signedIn = false } }
}

describe("friends in the main process", () => {
  test("asking introduces the own engine once, sends a card made for this, and shows the page neither", async () => {
    const { friends, calls } = harness()
    const asked = await friends.ask(VISIT, { username: "bobby", note: "hi" })
    expect(calls).toEqual(["link https://studio.example", "register eng_mine", "card true", `ask bobby ${CARD} hi`])
    expect(asked).toMatchObject({ outcome: "sent", places: [{ botId: VISIT, name: "Studio", username: "ann", problem: null, blocked: ["mallory"] }] })
    expect(JSON.stringify(asked)).not.toContain("vxc1_")
    await friends.list()
    expect(calls.filter((call) => call.startsWith("link"))).toHaveLength(1)
    await expect(friends.ask("other", { username: "bobby" })).rejects.toThrow("断开")
  })

  test("a refused request takes its card back and says why; two people who asked each other are friends at once", async () => {
    const wrong = harness({ refuse: "user_not_found" })
    await expect(wrong.friends.ask(VISIT, { username: "nobody" })).rejects.toThrow(FRIEND_REFUSALS.user_not_found!)
    expect(wrong.calls.at(-1)).toBe("revoke ci_0123456789abcdef")
    const both = harness({ requests: [request()], crossed: R })
    expect((await both.friends.ask(VISIT, { username: "bobby" })).outcome).toBe("connected")
    expect(both.calls.slice(-4)).toEqual(["revoke ci_0123456789abcdef", `accept ${R} eng_mine`, `connect ${CARD} {"friend":true,"allowPrivate":true}`, `finish ${R}`])
  })

  test("on the person's own server nothing has to be linked", async () => {
    const { friends, calls } = harness({ own: true, requests: [request()] })
    expect((await friends.list()).places).toMatchObject([{ botId: "voxloom", username: "ann", address: "ann@studio.example" }])
    await friends.accept("voxloom", R)
    expect(calls.some((call) => call.startsWith("link") || call.startsWith("register"))).toBe(false)
    expect(calls.at(-1)).toBe(`finish ${R}`)
  })

  test("while the asker's computer is off the request stays agreed, and is connected later by this computer only", async () => {
    let off = true
    const { friends, calls, accepted } = harness({ requests: [request()], connect: () => { if (off) throw new AgentApiError("unavailable", "raw", 503, "peer_unreachable") } })
    const answer = await friends.accept(VISIT, R)
    expect(answer).toMatchObject({ outcome: "connecting", requests: [{ requestId: R, state: "connecting" }] })
    expect(accepted()).toEqual([R])
    off = false
    await friends.check()
    expect(calls.at(-1)).toBe(`finish ${R}`)
    expect(accepted()).toEqual([])

    const elsewhere = harness({ requests: [request({ state: "accepted" })] })
    await elsewhere.friends.check()
    expect(elsewhere.calls.some((call) => call.startsWith("accept"))).toBe(false)
  })

  test("a request whose card no longer works is cleared", async () => {
    const { friends, calls, accepted } = harness({ requests: [request()], connect: () => { throw new AgentApiError("not_granted", "raw", 403, "invite_expired") } })
    await expect(friends.accept(VISIT, R)).rejects.toThrow("再加你一次")
    expect(calls.at(-1)).toBe(`remove ${R}`)
    expect(accepted()).toEqual([])
  })

  test("withdrawing revokes the card; refusing and blocking do not touch one", async () => {
    const mine = harness({ requests: [request({ direction: "out", inviteId: "ci_abcdefghijklmnop" })] })
    await mine.friends.remove(VISIT, R)
    expect(mine.calls.filter((call) => call.startsWith("re") && !call.startsWith("register"))).toEqual([`remove ${R}`, "revoke ci_abcdefghijklmnop"])
    const theirs = harness({ requests: [request()] })
    await theirs.friends.remove(VISIT, R)
    await theirs.friends.block(VISIT, "bobby", true)
    await theirs.friends.block(VISIT, "bobby", false)
    expect(theirs.calls.some((call) => call.startsWith("revoke"))).toBe(false)
    expect(theirs.calls.slice(-2)).toEqual(["block bobby", "unblock bobby"])
  })

  test("after signing out the relay is given up; without a server, or an engine for it, the page is told", async () => {
    const { friends, calls, leave } = harness()
    await friends.check()
    leave()
    await friends.check()
    await friends.check()
    expect(calls).toEqual(["link https://studio.example", "register eng_mine", "link none"])
    expect(await friends.list()).toMatchObject({ places: [], reason: expect.stringContaining("好友地址") })
    expect((await harness({ link: false }).friends.list()).places[0]!.problem).toBe(FRIEND_REFUSALS.link_unavailable!)
  })
})

test("a friend address is short, and reads back as the same server", () => {
  for (const [server, text] of [["http://192.0.2.20:47825", "ann@192.0.2.20"], ["http://192.168.1.20:8080", "ann@192.168.1.20:8080"], ["https://bots.example.com", "ann@bots.example.com"], ["http://studio:47825", "ann@http://studio:47825"], ["http://127.0.0.1:47825", "ann@http://127.0.0.1:47825"]] as const) {
    expect(friendAddress("ann", server)).toBe(text)
    expect(parseFriendAddress(` ${text} `)).toEqual({ username: "ann", server })
  }
  for (const bad of ["ann", "@192.168.1.20", "ann@", "a b@192.168.1.20", "ann@http://example.com", "ann@192.168.1.20/x"]) expect(parseFriendAddress(bad)).toBeNull()
})

describe("friends across the window boundary", () => {
  test("calls are checked, belong to the chat window, and a change is a hint without names", () => {
    expect(parsers[CHANNELS.friendsAsk]({ botId: "voxloom", username: " bobby ", note: "" })).toEqual({ botId: "voxloom", username: "bobby" })
    for (const bad of [{ botId: "voxloom", username: " " }, { botId: "voxloom", username: "a\nb" }, { botId: "voxloom", username: "bobby", card: "x" }]) expect(() => parsers[CHANNELS.friendsAsk](bad)).toThrow()
    expect(() => parsers[CHANNELS.friendsAccept]({ botId: "voxloom", requestId: "../x" })).toThrow()
    expect(CHANNEL_SURFACES[CHANNELS.friendsAsk]).toEqual(CHANNEL_SURFACES[CHANNELS.teamsList])
    expect(hintKindOf({ type: "friend.changed", seq: 1, at: 1 })).toBe("friends")
    expect(parseAccountHint({ botId: "voxloom", kind: "friends" })).toEqual({ botId: "voxloom", kind: "friends" })
  })
  test("requests accepted on this computer survive a restart", () => {
    const io = memorySettingsIo()
    new SettingsStore(io).update((raw) => { raw.friendAccepts = [R, "bad id"] })
    expect(new SettingsStore(io).read().friendAccepts).toEqual([R])
  })
})
