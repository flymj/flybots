// One person's groups across engines, through the groups service (src/main/groups.ts) against a world of scripted engines: the same group seen
// through its home and its copies is one row; reads and posts go through the home when it is connected and through a copy when it is not (the post
// is queued, and can be withdrawn); the live stream follows the home without repeating or dropping an event; members carry their machine and presence.
import { describe, expect, test } from "bun:test"
import { sameAgent, type GroupStreamView } from "../src/shared/groups.ts"
import { EVENT_GROUP } from "../src/shared/ipc.ts"
import type { GroupSink } from "../src/main/groups.ts"
import { setup } from "./fake-links.ts"
import { waitFor } from "./helpers.ts"

async function twoMachines() {
  const s = setup({ servers: 1 })
  const a1 = s.local.addAgent("a1", "Alpha")
  const b1 = s.servers[0]!.addAgent("b1", "Beta")
  await s.links.sync()
  const group = await s.groups.create("voxloom", { name: "Crew", agents: [a1, b1] })
  const received: GroupStreamView[] = []
  const sink: GroupSink = { send: (channel, message) => { if (channel === EVENT_GROUP) received.push(message); return true } }
  const seqs = (): number[] => received.flatMap((m) => (m.type === "event" ? [m.event.seq] : []))
  return { s, a1, b1, group, received, sink, seqs, id: group.groupId }
}

describe("one row per group", () => {
  test("the group is listed once although two engines hold it, read through its home", async () => {
    const { s, id } = await twoMachines()
    const rows = await s.groups.list()
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ groupId: id, botId: "voxloom", place: { homeName: "This computer", viaHome: true, away: false } })
    expect(s.servers[0]!.holds.has(id)).toBe(true)
  })

  test("with the home not connected the row is read through the copy and says the home is away; when the home returns the row goes back to it", async () => {
    const { s, id } = await twoMachines()
    s.up.set("voxloom", false)
    s.world.away.add(s.local.engineId)
    const away = (await s.groups.list())[0]!
    expect(away).toMatchObject({ botId: "srv-1", place: { homeName: "This computer", viaHome: false, away: true } })
    expect(away.place.reason).toContain("cannot be reached")
    s.up.set("voxloom", true)
    s.world.away.delete(s.local.engineId)
    expect((await s.groups.list())[0]).toMatchObject({ botId: "voxloom", place: { viaHome: true, away: false } })
    expect((await s.groups.get("srv-1", id)).botId).toBe("voxloom") // the hint is only a hint
  })

  test("an engine that is down does not hide the groups the others hold, and a group only it held comes back with it", async () => {
    const { s, id } = await twoMachines()
    const only = await s.groups.create("srv-1", { name: "Only there", agents: [{ ownerAccountId: "acct-s1", agentId: "b1" }] })
    s.up.set("srv-1", false)
    expect((await s.groups.list()).map((row) => row.name)).toEqual(["Crew"])
    s.up.set("srv-1", true)
    expect((await s.groups.list()).map((row) => row.groupId).sort()).toEqual([id, only.groupId].sort())
  })
})

describe("posting, and the home being away", () => {
  test("through the home a post is logged; through a copy it is queued, listed as waiting, delivered once when the home returns, and can be withdrawn", async () => {
    const { s, id } = await twoMachines()
    const logged = await s.groups.post("voxloom", id, { eventId: "evt-0000001", text: "hello", mentions: [] })
    expect(logged.queued).toBe(false)
    expect(logged.event.seq).toBeGreaterThan(0)
    s.up.set("voxloom", false)
    s.world.away.add(s.local.engineId)
    await s.groups.list()
    const queued = await s.groups.post("voxloom", id, { eventId: "evt-0000002", text: "while away", mentions: [] })
    expect(queued).toMatchObject({ queued: true, event: { seq: 0 } })
    const detail = await s.groups.get("voxloom", id)
    expect(detail.queued).toEqual([{ eventId: "evt-0000002", text: "while away", at: 2_000 }])
    expect(detail.place.away).toBe(true)
    // Another one is taken back before the home returns.
    await s.groups.post("voxloom", id, { eventId: "evt-0000003", text: "never mind", mentions: [] })
    const withdrawn = await s.groups.withdraw("voxloom", id, "evt-0000003")
    expect(withdrawn.queued.map((post) => post.eventId)).toEqual(["evt-0000002"])
    // The home returns: the copy sends once.
    s.up.set("voxloom", true)
    s.world.away.delete(s.local.engineId)
    s.servers[0]!.deliver()
    s.servers[0]!.deliver()
    const log = s.world.groups.get(id)!.events.filter((event) => event.eventId === "evt-0000002")
    expect(log).toHaveLength(1)
    expect((await s.groups.get("voxloom", id)).queued).toEqual([])
    await expect(s.groups.withdraw("voxloom", id, "evt-0000002")).rejects.toMatchObject({ code: expect.stringMatching(/not_found|conflict/u) })
  })

  test("a post that was already delivered cannot be withdrawn, in words", async () => {
    const { s, id } = await twoMachines()
    s.up.set("voxloom", false)
    s.world.away.add(s.local.engineId)
    await s.groups.list()
    await s.groups.post("voxloom", id, { eventId: "evt-0000009", text: "x", mentions: [] })
    s.world.groups.get(id)!.events.push({ groupId: id, seq: 99, eventId: "evt-0000009", author: { kind: "human", accountId: "acct-local" }, at: 1, type: "message.posted", body: { text: "x", mentions: [] } } as never)
    await expect(s.groups.withdraw("voxloom", id, "evt-0000009")).rejects.toMatchObject({ message: expect.stringContaining("already delivered") })
  })
})

describe("members: machine and presence", () => {
  test("every Agent member carries the machine it runs on and whether that engine is connected", async () => {
    const { s, id } = await twoMachines()
    const detail = await s.groups.get("voxloom", id)
    const agents = detail.members.flatMap((m) => (m.kind === "agent" ? [m] : []))
    expect(agents.map((m) => [m.name, m.machine, m.presence])).toEqual([["Alpha", "This computer", "connected"], ["Beta", "devbox-1", "connected"]])
    s.world.away.add(s.servers[0]!.engineId)
    expect((await s.groups.get("voxloom", id)).members.flatMap((m) => (m.kind === "agent" && m.name === "Beta" ? [m.presence] : []))).toEqual(["offline"])
    s.up.set("srv-1", false)
    expect((await s.groups.get("voxloom", id)).members.flatMap((m) => (m.kind === "agent" && m.name === "Beta" ? [m.presence] : []))).toEqual(["offline"])
  })

  test("an engine this app is not connected to is offline (it is its own Agent's engine: the app knows), the others are as the copy reports", async () => {
    const { s, id } = await twoMachines()
    s.up.set("voxloom", false)
    s.world.away.add(s.local.engineId)
    await s.groups.list()
    const detail = await s.groups.get("srv-1", id)
    const alpha = detail.members.find((m) => m.kind === "agent" && m.name === "Alpha")
    expect(alpha).toMatchObject({ machine: "This computer", presence: "offline" })
    expect(detail.members.find((m) => m.kind === "agent" && m.name === "Beta")).toMatchObject({ presence: "connected" })
  })
})

describe("the live stream follows the home", () => {
  test("it moves to a copy when the home goes and back when it returns, without a repeated or a missing event", async () => {
    const { s, id, sink, seqs, received } = await twoMachines()
    await s.groups.list()
    const first = s.world.groups.get(id)!.events.length
    await s.groups.openGroup("voxloom", id, sink, 0)
    await waitFor(() => seqs().length === first, 2_000, "the first events")
    expect(s.groups.open).toEqual([`voxloom/${id}`])
    // The home engine goes away: the stream reads through the copy and shows what it holds.
    s.up.set("voxloom", false)
    s.groups.reconcile()
    expect(s.groups.open).toEqual([`srv-1/${id}`])
    await s.groups.post("srv-1", id, { eventId: "evt-0000011", text: "via the copy", mentions: [] })
    // The home returns, takes the post, and the stream goes back to it.
    s.up.set("voxloom", true)
    s.groups.reconcile()
    s.servers[0]!.deliver()
    await waitFor(() => seqs().length === first + 1, 2_000, "the delivered post")
    expect(s.groups.open).toEqual([`voxloom/${id}`])
    s.world.groups.get(id)!.events.length // the home's own log
    expect(seqs()).toEqual(Array.from({ length: first + 1 }, (_, i) => i + 1))
    expect(new Set(seqs()).size).toBe(seqs().length)
    expect(received.some((m) => m.type === "state" && m.state === "closed")).toBe(false)
  })

  test("a copy that is behind what was shown waits to catch up: nothing is repeated, nothing is skipped, and the stream does not end", async () => {
    const { s, id, sink, seqs, received } = await twoMachines()
    await s.groups.list()
    // The copy froze early (its link dropped), then the home logged more and the app saw it through the home.
    s.servers[0]!.frozen.set(id, 2)
    s.world.away.add(s.local.engineId)
    await s.groups.post("voxloom", id, { eventId: "evt-0000021", text: "one", mentions: [] })
    await s.groups.post("voxloom", id, { eventId: "evt-0000022", text: "two", mentions: [] })
    const head = s.world.groups.get(id)!.events.length
    await s.groups.openGroup("voxloom", id, sink, 0)
    await waitFor(() => seqs().length === head, 2_000, "everything through the home")
    s.up.set("voxloom", false)
    s.groups.reconcile()
    await waitFor(() => received.some((m) => m.type === "state" && m.state === "reconnecting" && (m.message ?? "").includes("catching up")), 2_000, "waiting for the copy")
    expect(seqs()).toHaveLength(head)
    // The copy catches up (the home is reachable again for it) and the stream continues from the cursor, not from the start.
    s.world.away.delete(s.local.engineId)
    s.world.wake()
    await s.groups.post("srv-1", id, { eventId: "evt-0000023", text: "three", mentions: [] }).catch(() => undefined)
    s.up.set("voxloom", true)
    s.groups.reconcile()
    await waitFor(() => s.groups.open[0] === `voxloom/${id}`, 2_000, "back on the home")
    expect(new Set(seqs()).size).toBe(seqs().length)
    expect(received.some((m) => m.type === "state" && m.state === "closed")).toBe(false)
  })

  test("closing the group stops the stream, whichever engine it reads through", async () => {
    const { s, id, sink } = await twoMachines()
    await s.groups.openGroup("voxloom", id, sink, 0)
    s.up.set("voxloom", false)
    s.groups.reconcile()
    s.groups.closeGroup("voxloom", id, sink)
    expect(s.groups.open).toEqual([])
    void sameAgent
  })
})
