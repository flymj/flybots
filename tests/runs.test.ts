import { describe, expect, test } from "bun:test"
import { AgentApiError } from "../vendor/voxloom-agent-client/src/index.ts"
import { BackendRegistry } from "../src/main/backends.ts"
import { Runs, type RunSink } from "../src/main/runs.ts"
import { runChannel } from "../src/shared/ipc.ts"
import type { RunStreamMessage } from "../src/shared/model.ts"
import { FakeBackend, FakeBot, logged, runView } from "./fakes.ts"
import { sleep, waitFor } from "./helpers.ts"

class Sink implements RunSink {
  messages: Array<{ channel: string; message: RunStreamMessage }> = []
  gone = false
  send(channel: string, message: RunStreamMessage): boolean { if (this.gone) return false; this.messages.push({ channel, message }); return true }
  get kinds(): string[] { return this.messages.map(({ message }) => (message.type === "event" ? String((message.event.event as { kind: string }).kind) : "end")) }
}

function setup(options: ConstructorParameters<typeof Runs>[1] = {}) {
  const backend = new FakeBackend()
  const runs = new Runs(new BackendRegistry([new FakeBot("b", backend)]), options)
  return { backend, runs }
}
const input = { agent: { ownerAccountId: "o", agentId: "a" }, input: "hi", conversation: "c1" }

describe("Runs", () => {
  test("events are forwarded in order on the run's channel, then one end message with the final view", async () => {
    const { backend, runs } = setup()
    const sink = new Sink()
    const view = await runs.start("b", input)
    expect(view.runId).toBe("run-1")
    backend.feed.emit(logged(1, { kind: "status", code: "running" }))
    backend.feed.emit(logged(2, { kind: "body.delta", outputId: "o1", delta: "He" }))
    runs.attach("b", "run-1", sink) // attaches after two events already happened: they are replayed
    backend.feed.emit(logged(3, { kind: "body.commit", outputId: "o1", text: "Hello" }))
    backend.feed.emit(logged(4, { kind: "terminal", code: "completed" }))
    backend.run = runView({ status: "completed", result: { text: "Hello", completedAt: 1 } })
    backend.feed.finish()
    await waitFor(() => sink.kinds.at(-1) === "end")
    expect(sink.kinds).toEqual(["status", "body.delta", "body.commit", "terminal", "end"])
    expect(sink.messages.every((m) => m.channel === runChannel("run-1"))).toBe(true)
    const end = sink.messages.at(-1)!.message
    expect(end).toMatchObject({ type: "end", error: null, run: { runId: "run-1", status: "completed", resultText: "Hello" } })
    expect(runs.open).toBe(0)
  })

  test("a stream that breaks ends with {code, message} and no stack", async () => {
    const { backend, runs } = setup()
    const sink = new Sink()
    await runs.start("b", input)
    runs.attach("b", "run-1", sink)
    backend.feed.fail(new AgentApiError("events_expired", "The event log is gone.", 410))
    await waitFor(() => sink.kinds.at(-1) === "end")
    expect(sink.messages.at(-1)!.message).toEqual({ type: "end", run: null, error: { code: "events_expired", message: "The event log is gone." } })
    const odd = setup()
    const s2 = new Sink()
    await odd.runs.start("b", input)
    odd.runs.attach("b", "run-1", s2)
    odd.backend.feed.fail(new Error("secret path /home/x"))
    await waitFor(() => s2.kinds.at(-1) === "end")
    expect(JSON.stringify(s2.messages.at(-1))).not.toContain("secret")
  })

  test("a second subscriber re-uses the live stream: it gets the replay, then live events, from one events() call", async () => {
    const { backend, runs } = setup()
    const a = new Sink()
    const b = new Sink()
    await runs.start("b", input)
    runs.attach("b", "run-1", a)
    backend.feed.emit(logged(1, { kind: "status", code: "running" }))
    await waitFor(() => a.kinds.length === 1)
    runs.attach("b", "run-1", b)
    backend.feed.emit(logged(2, { kind: "stage", code: "reply_started" }))
    await waitFor(() => b.kinds.length === 2)
    expect(b.kinds).toEqual(["status", "stage"])
    expect(a.kinds).toEqual(["status", "stage"])
    expect(backend.feed.opened).toBe(1)
    backend.feed.finish()
    await waitFor(() => a.kinds.at(-1) === "end" && b.kinds.at(-1) === "end")
  })

  test("attaching to a run nobody is streaming opens a fresh events() from the start", async () => {
    const { backend, runs } = setup()
    const sink = new Sink()
    backend.feed.emit(logged(1, { kind: "terminal", code: "completed" }))
    backend.feed.finish()
    runs.attach("b", "run-9", sink)
    await waitFor(() => sink.kinds.at(-1) === "end")
    expect(sink.kinds).toEqual(["terminal", "end"])
    expect(backend.feed.afters).toEqual([undefined])
  })

  test("cancel asks the backend, and a stream that does not end by itself is aborted after the grace period", async () => {
    const { backend, runs } = setup({ cancelGraceMs: 50 })
    const sink = new Sink()
    await runs.start("b", input)
    runs.attach("b", "run-1", sink)
    const view = await runs.cancel("b", "run-1")
    expect(backend.cancelled).toEqual(["run-1"])
    expect(view.cancellationRequested).toBe(true)
    await waitFor(() => runs.open === 0, 2_000, "stream abort")
  })

  test("the renderer going away stops the stream", async () => {
    const { runs } = setup()
    const sink = new Sink()
    await runs.start("b", input)
    runs.attach("b", "run-1", sink)
    expect(runs.open).toBe(1)
    runs.detach(sink)
    await waitFor(() => runs.open === 0)
  })

  test("a sink whose send reports false (window destroyed) drops the stream at the next event", async () => {
    const { backend, runs } = setup()
    const sink = new Sink()
    await runs.start("b", input)
    runs.attach("b", "run-1", sink)
    sink.gone = true
    backend.feed.emit(logged(1, { kind: "status", code: "running" }))
    await waitFor(() => runs.open === 0)
  })

  test("a started run nobody attaches to is dropped after the grace period; stopAll aborts everything", async () => {
    const { runs } = setup({ attachGraceMs: 40 })
    await runs.start("b", input)
    expect(runs.open).toBe(1)
    await waitFor(() => runs.open === 0, 2_000, "attach grace")
    await runs.start("b", input)
    runs.stopAll()
    expect(runs.open).toBe(0)
    await sleep(60)
  })

  test("a run that outgrew its bounded log gives a late subscriber its own stream replayed from the server", async () => {
    const { backend, runs } = setup({ maxRetainedEvents: 2 })
    const first = new Sink()
    const late = new Sink()
    await runs.start("b", input)
    runs.attach("b", "run-1", first)
    for (let i = 1; i <= 4; i += 1) backend.feed.emit(logged(i, { kind: "body.delta", outputId: "o", delta: String(i) }))
    await waitFor(() => first.kinds.length === 4)
    runs.attach("b", "run-1", late)
    await waitFor(() => late.kinds.length === 4)
    expect(backend.feed.opened).toBe(2)
    backend.feed.finish()
    await waitFor(() => late.kinds.at(-1) === "end" && first.kinds.at(-1) === "end")
  })

  test("a failed stream is never cached for 5s replay: an immediate re-attach opens a fresh backend stream", async () => {
    const { backend, runs } = setup()
    const first = new Sink()
    await runs.start("b", input)
    runs.attach("b", "run-1", first)
    backend.feed.emit(logged(1, { kind: "status", code: "running" }))
    await waitFor(() => first.kinds.length === 1)
    backend.feed.fail(new AgentApiError("unavailable", "transient disconnect", 0))
    await waitFor(() => first.kinds.at(-1) === "end")
    expect(first.messages.at(-1)?.message).toMatchObject({ type: "end", error: { code: "unavailable" } })

    // Backend recovers immediately; a fresh attach within 5s must re-open events(), not replay the cached failure.
    backend.feed = new FakeBackend().feed
    backend.feed.emit(logged(1, { kind: "status", code: "running" }))
    backend.feed.emit(logged(2, { kind: "body.commit", outputId: "o1", text: "Recovered" }))
    backend.feed.emit(logged(3, { kind: "terminal", code: "completed" }))
    backend.run = runView({ status: "completed", result: { text: "Recovered", completedAt: 2 } })
    backend.feed.finish()

    const second = new Sink()
    runs.attach("b", "run-1", second)
    await waitFor(() => second.kinds.at(-1) === "end")
    expect(second.kinds).toEqual(["status", "body.commit", "terminal", "end"])
    expect(second.messages.at(-1)?.message).toMatchObject({ type: "end", error: null, run: { status: "completed", resultText: "Recovered" } })
  })
})
