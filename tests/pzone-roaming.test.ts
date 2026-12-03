import { expect, test } from "bun:test"
import type { PlazaRoamingTarget } from "../src/main/pzone.ts"
import { PlazaRoaming } from "../src/main/pzone-roaming.ts"
import type { Clock } from "../src/main/sidecar.ts"
import type { PlazaRoamingOutcome } from "../src/shared/pzone.ts"

const minute = 60_000
const settled = () => new Promise<void>(resolve => setImmediate(resolve))

class VisitClock implements Clock {
  time = 0
  timers = new Map<() => void, number>()
  now() { return this.time }
  setTimeout(fn: () => void, ms: number) { this.timers.set(fn, this.time + ms); return fn }
  clearTimeout(handle: unknown) { this.timers.delete(handle as () => void) }

  // Process elapsed timers together, just as when the computer wakes from sleep.
  async elapse(minutes: number) {
    this.time += minutes * minute
    for (const [fn, at] of [...this.timers]) {
      if (at <= this.time && this.timers.delete(fn)) fn()
    }
    await settled()
  }
}

function member(name: string, level: PlazaRoamingTarget["level"] = "frequent"): PlazaRoamingTarget {
  return { key: name, agentRef: "owner/" + name, ownerAccountId: "owner", agentId: name, agentName: name,
    url: new URL("http://127.0.0.1:8140/a2a"), actorId: name, handle: name, token: "credential", serverId: name,
    revision: "permission-1", level }
}

type Visit = ConstructorParameters<typeof PlazaRoaming>[0]["visit"]

type ScheduleStore = Pick<Map<string, string>, "get" | "set">

function setup(initial: PlazaRoamingTarget[], visit?: Visit, random = () => 0.5,
  scheduleStore?: ScheduleStore, startAt = 0) {
  const clock = new VisitClock()
  clock.time = startAt
  const seen: string[] = []
  const saved: Array<{ key: string; at: number; outcome: PlazaRoamingOutcome }> = []
  let targets = initial
  const roaming = new PlazaRoaming({ clock, random, ...(scheduleStore && { scheduleStore }), targets: async () => targets,
    visit: async (...args) => { seen.push(args[0].key); await visit?.(...args) },
    record: (target, at, outcome) => { saved.push({ key: target.key, at, outcome }) } })
  return { clock, seen, saved, roaming, setTargets: (next: PlazaRoamingTarget[]) => { targets = next } }
}

test.each([["occasional", 360], ["regular", 120], ["frequent", 45]] as const)(
  "%s visits have a random initial delay and sample the next interval independently", async (level, minutes) => {
    let next = 0.5
    const { clock, seen, saved, roaming } = setup([member("sage", level)], undefined, () => next)
    roaming.start()
    await settled()
    await clock.elapse(minutes - 1)
    expect(seen).toEqual([])
    next = 0
    await clock.elapse(1)
    expect(saved).toEqual([{ key: "sage", at: minutes * minute, outcome: "completed" }])
    const minimum = { occasional: 240, regular: 60, frequent: 30 }[level]
    await clock.elapse(minimum - 1)
    expect(seen).toEqual(["sage"])
    await clock.elapse(1)
    expect(seen).toEqual(["sage", "sage"])
    roaming.stop()
    expect(clock.timers.size).toBe(0)
  },
)

test("after sleep only one randomly selected due Agent visits, with no missed visits queued", async () => {
  const { clock, seen, roaming } = setup([member("sage"), member("poet")], undefined, () => 0.75)
  roaming.start()
  await settled()
  await clock.elapse(12 * 60)
  expect(seen).toEqual(["poet"])
  roaming.refresh()
  await settled()
  await clock.elapse(10)
  expect(seen).toHaveLength(1)
  roaming.stop()
})

test("short app sessions preserve the due time and an overdue restart scatters a single visit", async () => {
  const target = member("sage", "occasional")
  const store = new Map<string, string>()
  const first = setup([target], undefined, () => 0.5, store)
  first.roaming.start()
  await settled()
  const [encoded] = store.values()
  expect(JSON.parse(encoded!)).toEqual({ revision: target.revision, at: 360 * minute })
  await first.clock.elapse(30)
  first.roaming.stop()

  const second = setup([target], undefined, () => 0, store, 300 * minute)
  second.roaming.start()
  await settled()
  await second.clock.elapse(59)
  expect(second.seen).toEqual([])
  await second.clock.elapse(1)
  expect(second.seen).toEqual(["sage"])
  second.roaming.stop()

  const third = setup([target], undefined, () => 0.5, store, 7 * 24 * 60 * minute)
  third.roaming.start()
  await settled()
  expect(third.seen).toEqual([])
  await third.clock.elapse(3)
  expect(third.seen).toEqual(["sage"])
  await third.clock.elapse(20)
  expect(third.seen).toHaveLength(1)
  third.roaming.stop()

  const renewed = setup([{ ...target, revision: "new-grant" }], undefined, () => 0.5, store, third.clock.time)
  renewed.roaming.start()
  await settled()
  expect(JSON.parse([...store.values()][0]!)).toEqual({ revision: "new-grant", at: third.clock.time + 360 * minute })
  renewed.roaming.stop()
})

test("changing the grant or signing out discards the pending decision, even before the next scan", async () => {
  const original = member("sage")
  const release = Promise.withResolvers<void>()
  const attempts: boolean[] = []
  const signals: AbortSignal[] = []
  const { clock, saved, roaming, setTargets, seen } = setup([original], async (_, signal, current) => {
    signals.push(signal)
    await release.promise
    attempts.push(await current())
  })
  roaming.start()
  await settled()
  await clock.elapse(45)
  expect(signals).toHaveLength(1)
  setTargets([{ ...original, revision: "permission-2" }])
  release.resolve()
  await settled()
  expect(attempts).toEqual([false])
  expect(saved).toEqual([])
  roaming.refresh()
  await settled()
  setTargets([])
  await clock.elapse(24 * 60)
  expect(seen).toHaveLength(1)
  roaming.stop()
})

test.each(["disable", "stop"] as const)("%s aborts a visit in progress and clears its authority", async mode => {
  const original = member("sage")
  const release = Promise.withResolvers<void>()
  const signals: AbortSignal[] = []
  const attempts: boolean[] = []
  const { clock, saved, roaming, setTargets } = setup([original], async (_, signal, current) => {
    signals.push(signal)
    await release.promise
    attempts.push(await current())
  })
  roaming.start()
  await settled()
  await clock.elapse(45)
  if (mode === "disable") { setTargets([]); roaming.refresh() }
  else roaming.stop()
  await settled()
  expect(signals[0]?.aborted).toBe(true)
  release.resolve()
  await settled()
  expect(attempts).toEqual([false])
  expect(saved).toEqual([])
  roaming.stop()
  expect(clock.timers.size).toBe(0)
})

test("timeouts and unsupported models report only bounded outcomes, then later visits can proceed", async () => {
  let count = 0
  const { clock, saved, roaming } = setup([member("sage")], async (_, signal) => {
    if (++count === 1) {
      await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }))
    } else if (count === 2) {
      throw Object.assign(new Error("private upstream detail"), { code: "no_model" })
    } else if (count === 3) {
      throw Object.assign(new Error("private engine detail"), { code: "unsupported" })
    }
  })
  roaming.start()
  await settled()
  await clock.elapse(45)
  expect(saved).toEqual([])
  await clock.elapse(4)
  await clock.elapse(41)
  await clock.elapse(45)
  await clock.elapse(45)
  expect(saved.map(row => row.outcome)).toEqual(["unavailable", "no_model", "unsupported", "completed"])
  roaming.stop()
})
