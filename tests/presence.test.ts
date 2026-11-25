import { describe, expect, test } from "bun:test"
import { HEARTBEAT_MS, ONLINE_WINDOW_MS, PRESENCE_TTL_SECONDS, PresenceService, presenceState } from "../src/main/presence.ts"
import type { Clock } from "../src/main/sidecar.ts"

class FakeClock implements Clock {
  t = 1_000_000
  timers: Array<{ at: number; fn: () => void; id: number }> = []
  #id = 0
  now(): number { return this.t }
  setTimeout(fn: () => void, ms: number): unknown { const id = ++this.#id; this.timers.push({ at: this.t + ms, fn, id }); return id }
  clearTimeout(handle: unknown): void { this.timers = this.timers.filter((timer) => timer.id !== handle) }
  advance(ms: number): void {
    const end = this.t + ms
    for (;;) {
      const next = this.timers.filter((timer) => timer.at <= end).sort((a, b) => a.at - b.at)[0]
      if (next === undefined) break
      this.timers = this.timers.filter((timer) => timer !== next)
      this.t = next.at
      next.fn()
    }
    this.t = end
  }
}

function setup(options: { capable?: boolean; engines?: Array<{ botId: string; generation: string | null }> } = {}) {
  const clock = new FakeClock()
  const calls: Array<{ botId: string; input: unknown }> = []
  let appear = false
  const capable = options.capable ?? true
  const registry = {
    has: () => true,
    get: () => ({ kind: "voxloom" }) as never,
    call: async (botId: string, fn: (backend: never) => Promise<unknown>) => fn({
      meta: async () => ({ engine: { id: "e1" }, capabilities: capable ? { groups: true, groupLinks: true, groupInvitations: true } : { groups: true } }),
      putPresence: async (input: unknown) => { calls.push({ botId, input }); return {} },
    } as never),
  }
  const engines = options.engines ?? [{ botId: "voxloom", generation: "g1" }]
  const service = new PresenceService({ registry: registry as never, engines: () => engines, appearOffline: { get: () => appear, set: (v) => { appear = v } }, clock })
  return { clock, calls, service, engines, appear: () => appear }
}
const flush = () => new Promise((r) => setTimeout(r, 0))

describe("presence", () => {
  test("state is online for five minutes after a use, else away", () => {
    expect(presenceState(null, 10)).toBe("away")
    expect(presenceState(0, ONLINE_WINDOW_MS)).toBe("online")
    expect(presenceState(0, ONLINE_WINDOW_MS + 1)).toBe("away")
  })
  test("heartbeat every 30 s with a 90 s ttl; focus makes it online, idle makes it away", async () => {
    const { clock, calls, service } = setup()
    service.start(); await flush()
    expect(calls.at(-1)?.input).toEqual({ state: "away", ttlSeconds: PRESENCE_TTL_SECONDS, appearOffline: false })
    service.used(); await flush()
    expect(calls.at(-1)?.input).toMatchObject({ state: "online" })
    const n = calls.length
    clock.advance(HEARTBEAT_MS); await flush()
    expect(calls.length).toBe(n + 1)
    clock.advance(ONLINE_WINDOW_MS); await flush()
    expect(calls.at(-1)?.input).toMatchObject({ state: "away" })
  })
  test("quitting sends nothing more: the ttl lapses by itself", async () => {
    const { clock, calls, service } = setup()
    service.start(); await flush()
    service.stop()
    const n = calls.length
    clock.advance(HEARTBEAT_MS * 5); await flush()
    expect(calls.length).toBe(n)
  })
  test("appear offline is stored and pushed at once, then sent with every beat", async () => {
    const { clock, calls, service, appear } = setup()
    service.start(); await flush()
    await service.setAppearOffline(true)
    expect(appear()).toBe(true)
    expect(calls.at(-1)?.input).toMatchObject({ appearOffline: true })
    clock.advance(HEARTBEAT_MS); await flush()
    expect(calls.at(-1)?.input).toMatchObject({ appearOffline: true })
  })
  test("an engine without the capability or not connected is not told", async () => {
    const plain = setup({ capable: false }); plain.service.start(); await flush()
    expect(plain.calls).toEqual([])
    const down = setup({ engines: [{ botId: "voxloom", generation: null }] }); down.service.start(); await flush()
    expect(down.calls).toEqual([])
  })
})
