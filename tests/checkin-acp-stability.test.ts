// Golden check-in regression suite: ACP transport & lifecycle stability.
// Pins the high-frequency failure modes that regress across ACP refactors:
//   1. Multi-turn isolation: completed Turn 1 never absorbs Turn 2 deltas or Turn 2 permission requests.
//   2. Process crash / exit while waiting_for_approval transitions cleanly to failed (connection_lost).
//   3. Long-running prompt turns outlive the short initialize/handshake timeout instead of timing out mid-turn.
//   4. cancel() while waiting_for_approval immediately cancels the pending permission RPC so the CLI unblocks.
//   5. Concurrency guard: reply() refuses starting Turn 2 while Turn 1 is still running or waiting_for_approval.
//   6. Chunked JSON-RPC framing & noisy non-JSON stdout lines never drop or corrupt responses.
//   7. AcpBot auto-recovers after a CLI crash/exit by clearing the dead connection and respawning on next call.
//   8. Security boundary across turns: fs/* and terminal/* requests stay refused on every turn.
import { afterAll, describe, expect, test } from "bun:test"
import { EventEmitter } from "node:events"
import { PassThrough } from "node:stream"
import type { ChildProcessWithoutNullStreams } from "node:child_process"
import { AcpBot, connectAcpBackend, type AcpSpawn } from "../src/main/acp.ts"
import { cleanup } from "./helpers.ts"

afterAll(cleanup)

class ScriptedAcpCli extends EventEmitter {
  stdin = new PassThrough()
  stdout = new PassThrough()
  stderr = new PassThrough()
  received: Record<string, unknown>[] = []
  killed = false
  #buffer = ""
  #handler: (message: Record<string, unknown>, cli: ScriptedAcpCli) => void

  constructor(handler: (message: Record<string, unknown>, cli: ScriptedAcpCli) => void) {
    super()
    this.#handler = handler
    this.stdin.on("data", (chunk: Buffer) => {
      this.#buffer += chunk.toString("utf8")
      let end = this.#buffer.indexOf("\n")
      while (end !== -1) {
        const line = this.#buffer.slice(0, end)
        this.#buffer = this.#buffer.slice(end + 1)
        end = this.#buffer.indexOf("\n")
        if (line.trim() === "") continue
        const parsed = JSON.parse(line) as Record<string, unknown>
        this.received.push(parsed)
        this.#handler(parsed, this)
      }
    })
  }

  send(message: Record<string, unknown>): void { this.stdout.write(`${JSON.stringify(message)}\n`) }
  reply(id: unknown, result: Record<string, unknown>): void { this.send({ jsonrpc: "2.0", id, result }) }
  notify(method: string, params: Record<string, unknown>): void { this.send({ jsonrpc: "2.0", method, params }) }
  kill(): boolean { this.killed = true; this.emit("exit", 0); return true }
}

function makeSpawner(handler: (message: Record<string, unknown>, cli: ScriptedAcpCli, index: number) => void): { spawn: AcpSpawn; clis: ScriptedAcpCli[] } {
  const clis: ScriptedAcpCli[] = []
  const spawn = ((_command: string, _args: readonly string[], _cwd: string) => {
    const index = clis.length
    const cli = new ScriptedAcpCli((msg, c) => handler(msg, c, index))
    clis.push(cli)
    return cli as unknown as ChildProcessWithoutNullStreams
  }) as AcpSpawn
  return { spawn, clis }
}

function baseHandshake(message: Record<string, unknown>, cli: ScriptedAcpCli): boolean {
  if (message.method === "initialize") {
    cli.reply(message.id, { protocolVersion: 1, agentCapabilities: { promptCapabilities: {} }, agentInfo: { name: "stable-cli", version: "1.0" } })
    return true
  }
  if (message.method === "session/new") {
    cli.reply(message.id, { sessionId: "sess-stable-1" })
    return true
  }
  return false
}

async function waitUntil(predicate: () => boolean | Promise<boolean>, ms = 2_000): Promise<void> {
  const deadline = Date.now() + ms
  while (!(await predicate())) {
    if (Date.now() > deadline) throw new Error("timed out waiting for ACP condition")
    await new Promise(resolve => setTimeout(resolve, 5))
  }
}

async function drainEvents(backend: Awaited<ReturnType<typeof connectAcpBackend>>["backend"], runId: string): Promise<Array<{ kind: string; code?: string; reasonCode?: string }>> {
  const events: Array<{ kind: string; code?: string; reasonCode?: string }> = []
  for await (const entry of backend.events(runId)) {
    const ev = entry.event as { kind: string; code?: string; reasonCode?: string }
    events.push({ kind: ev.kind, ...(ev.code === undefined ? {} : { code: ev.code }), ...(ev.reasonCode === undefined ? {} : { reasonCode: ev.reasonCode }) })
  }
  return events
}

describe("ACP check-in stability suite", () => {
  test("multi-turn isolation: Turn 2 deltas and permission requests attach strictly to Turn 2, never corrupting Turn 1", async () => {
    let promptCount = 0
    let turn2PromptId: unknown = null
    const { spawn, clis } = makeSpawner((message, cli) => {
      if (baseHandshake(message, cli)) return
      if (message.method === "session/prompt") {
        promptCount += 1
        if (promptCount === 1) {
          cli.notify("session/update", { sessionId: "sess-stable-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Turn one answer." } } })
          cli.reply(message.id, { stopReason: "end_turn" })
          return
        }
        turn2PromptId = message.id
        cli.send({
          jsonrpc: "2.0",
          id: "perm-turn-2",
          method: "session/request_permission",
          params: {
            sessionId: "sess-stable-1",
            toolCall: { title: "Run bun test" },
            options: [
              { optionId: "allow-2", kind: "allow_once", name: "Allow" },
              { optionId: "deny-2", kind: "reject_once", name: "Reject" },
            ],
          },
        })
        return
      }
      if (message.id === "perm-turn-2" && message.result !== undefined) {
        cli.notify("session/update", { sessionId: "sess-stable-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Turn two answer." } } })
        cli.reply(turn2PromptId, { stopReason: "end_turn" })
      }
    })

    const { backend, close } = await connectAcpBackend({ preset: "qodercli", spawn })
    try {
      const [agent] = await backend.agents()
      const ref = { ownerAccountId: agent!.ownerAccountId, agentId: agent!.agentId }

      const run1 = await backend.startRun({ agent: ref, input: "first turn" })
      await drainEvents(backend, run1.taskId)
      const done1 = await backend.getRun(run1.taskId)
      expect(done1.status).toBe("completed")
      expect(done1.result?.text).toBe("Turn one answer.")

      const run2 = await backend.reply(run1.taskId, { expectedRevision: done1.revision, message: "second turn" })
      await waitUntil(async () => (await backend.getRun(run2.taskId)).status === "waiting_for_approval")

      // Turn 1 must remain untouched while Turn 2 owns the pending permission.
      const run1WhileTurn2Waits = await backend.getRun(run1.taskId)
      expect(run1WhileTurn2Waits.status).toBe("completed")
      expect(run1WhileTurn2Waits.approvals).toHaveLength(0)

      const waiting2 = await backend.getRun(run2.taskId)
      expect(waiting2.approvals).toHaveLength(1)
      expect(waiting2.approvals[0]!.targetSummary).toBe("Run bun test")

      await backend.approve(run2.taskId, waiting2.approvals[0]!.approvalId, { expectedRevision: waiting2.revision, decision: "approve" })
      await drainEvents(backend, run2.taskId)

      const done2 = await backend.getRun(run2.taskId)
      expect(done2.status).toBe("completed")
      expect(done2.result?.text).toBe("Turn two answer.")
      // Turn 1's stored text must never have Turn 2 deltas appended.
      expect((await backend.getRun(run1.taskId)).result?.text).toBe("Turn one answer.")
      expect(clis[0]!.received.find(m => m.id === "perm-turn-2")?.result).toMatchObject({ outcome: { outcome: "selected", optionId: "allow-2" } })
    } finally {
      close()
    }
  })

  test("CLI exit while waiting_for_approval fails the run with connection_lost and clears the dangling approval", async () => {
    const { spawn } = makeSpawner((message, cli) => {
      if (baseHandshake(message, cli)) return
      if (message.method === "session/prompt") {
        cli.send({
          jsonrpc: "2.0",
          id: "perm-crash",
          method: "session/request_permission",
          params: {
            sessionId: "sess-stable-1",
            toolCall: { title: "Edit config" },
            options: [{ optionId: "yes", kind: "allow_once", name: "Allow" }],
          },
        })
        setTimeout(() => cli.emit("exit", 137), 25)
      }
    })

    const { backend, close } = await connectAcpBackend({ preset: "codex", spawn })
    try {
      const [agent] = await backend.agents()
      const run = await backend.startRun({ agent: { ownerAccountId: agent!.ownerAccountId, agentId: agent!.agentId }, input: "patch" })
      const events = await drainEvents(backend, run.taskId)
      expect(events.some(e => e.kind === "status" && e.code === "waiting_for_approval")).toBe(true)
      expect(events.at(-1)).toMatchObject({ kind: "terminal", code: "failed", reasonCode: "connection_lost" })

      const settled = await backend.getRun(run.taskId)
      expect(settled.status).toBe("failed")
      expect(settled.approvals).toHaveLength(0)
    } finally {
      close()
    }
  })

  test("a long-running prompt turn survives past the handshake requestTimeoutMs without false timeout", async () => {
    const { spawn } = makeSpawner((message, cli) => {
      if (baseHandshake(message, cli)) return
      if (message.method === "session/prompt") {
        setTimeout(() => {
          cli.notify("session/update", { sessionId: "sess-stable-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "finished slowly" } } })
          cli.reply(message.id, { stopReason: "end_turn" })
        }, 90)
      }
    })

    // Handshake timeout is intentionally tight (40ms), while prompt takes 90ms.
    const { backend, close } = await connectAcpBackend({ preset: "aerie", spawn, requestTimeoutMs: 40 })
    try {
      const [agent] = await backend.agents()
      const run = await backend.startRun({ agent: { ownerAccountId: agent!.ownerAccountId, agentId: agent!.agentId }, input: "deep analysis" })
      await drainEvents(backend, run.taskId)
      const done = await backend.getRun(run.taskId)
      expect(done.status).toBe("completed")
      expect(done.result?.text).toBe("finished slowly")
    } finally {
      close()
    }
  })

  test("cancel() during waiting_for_approval immediately answers cancelled to the permission RPC and unblocks the CLI", async () => {
    let promptId: unknown = null
    let permissionCancelled = false
    const { spawn, clis } = makeSpawner((message, cli) => {
      if (baseHandshake(message, cli)) return
      if (message.method === "session/prompt") {
        promptId = message.id
        cli.send({
          jsonrpc: "2.0",
          id: "perm-blocked",
          method: "session/request_permission",
          params: {
            sessionId: "sess-stable-1",
            toolCall: { title: "Deploy" },
            options: [{ optionId: "yes", kind: "allow_once", name: "Allow" }],
          },
        })
        return
      }
      if (message.id === "perm-blocked") {
        const outcome = (message.result as { outcome?: { outcome?: string } } | undefined)?.outcome?.outcome
        if (outcome === "cancelled") {
          permissionCancelled = true
          // Real CLIs only unwind session/prompt after request_permission returns.
          cli.reply(promptId, { stopReason: "cancelled" })
        }
      }
    })

    const { backend, close } = await connectAcpBackend({ preset: "qodercli", spawn })
    try {
      const [agent] = await backend.agents()
      const run = await backend.startRun({ agent: { ownerAccountId: agent!.ownerAccountId, agentId: agent!.agentId }, input: "deploy" })
      await waitUntil(async () => (await backend.getRun(run.taskId)).status === "waiting_for_approval")

      // Concurrent reply while waiting_for_approval must be rejected with conversation_busy.
      const waiting = await backend.getRun(run.taskId)
      await expect(backend.reply(run.taskId, { expectedRevision: waiting.revision, message: "rush" })).rejects.toMatchObject({ code: "conversation_busy" })

      await backend.cancel(run.taskId)
      await drainEvents(backend, run.taskId)
      expect(permissionCancelled).toBe(true)
      expect((await backend.getRun(run.taskId)).status).toBe("cancelled")
      expect(clis[0]!.received.some(m => m.method === "session/cancel")).toBe(true)
    } finally {
      close()
    }
  })

  test("chunked JSON-RPC frames and non-JSON stdout banner lines do not break parsing", async () => {
    const { spawn } = makeSpawner((message, cli) => {
      if (message.method === "initialize") {
        cli.stdout.write("WARN: cli banner on stdout\n")
        const frame = JSON.stringify({ jsonrpc: "2.0", id: message.id, result: { protocolVersion: 1, agentCapabilities: {}, agentInfo: { name: "chunked-cli", version: "2.0" } } }) + "\n"
        // Deliver frame across three fragments.
        cli.stdout.write(frame.slice(0, 17))
        setTimeout(() => cli.stdout.write(frame.slice(17, 55)), 5)
        setTimeout(() => cli.stdout.write(frame.slice(55)), 10)
        return
      }
      if (message.method === "session/new") {
        cli.reply(message.id, { sessionId: "sess-chunk" })
        return
      }
      if (message.method === "session/prompt") {
        cli.stdout.write("not json at all\n")
        const update = JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "sess-chunk", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "OK-split" } } } }) + "\n"
        cli.stdout.write(update.slice(0, 25))
        cli.stdout.write(update.slice(25))
        cli.reply(message.id, { stopReason: "end_turn" })
      }
    })

    const { backend, close } = await connectAcpBackend({ preset: "opencode", spawn })
    try {
      expect((await backend.meta()).product).toBe("chunked-cli")
      const [agent] = await backend.agents()
      const run = await backend.startRun({ agent: { ownerAccountId: agent!.ownerAccountId, agentId: agent!.agentId }, input: "split" })
      await drainEvents(backend, run.taskId)
      expect((await backend.getRun(run.taskId)).result?.text).toBe("OK-split")
    } finally {
      close()
    }
  })

  test("AcpBot recovers transparently by respawning after the previous CLI process crashes", async () => {
    const { spawn, clis } = makeSpawner((message, cli, index) => {
      if (baseHandshake(message, cli)) return
      if (message.method === "session/prompt") {
        if (index === 0) {
          // First spawned process dies mid-prompt.
          setTimeout(() => cli.emit("exit", 1), 10)
          return
        }
        cli.notify("session/update", { sessionId: "sess-stable-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Recovered on process #2" } } })
        cli.reply(message.id, { stopReason: "end_turn" })
      }
    })

    const bot = new AcpBot({ id: "acp-recover-111111111111", name: "RecoverBot", preset: "qodercli" }, { spawn })
    try {
      const firstBackend = await bot.backend()
      const [agent] = await firstBackend.agents()
      const ref = { ownerAccountId: agent!.ownerAccountId, agentId: agent!.agentId }
      const failedRun = await firstBackend.startRun({ agent: ref, input: "crash me" })
      await drainEvents(firstBackend, failedRun.taskId)
      expect((await firstBackend.getRun(failedRun.taskId)).status).toBe("failed")
      expect(clis).toHaveLength(1)

      // Next backend() call must NOT return the dead connection; it spawns a fresh CLI process.
      const secondBackend = await bot.backend()
      expect(secondBackend).not.toBe(firstBackend)
      expect(clis).toHaveLength(2)

      const okRun = await secondBackend.startRun({ agent: ref, input: "try again" })
      await drainEvents(secondBackend, okRun.taskId)
      expect((await secondBackend.getRun(okRun.taskId)).status).toBe("completed")
      expect((await secondBackend.getRun(okRun.taskId)).result?.text).toBe("Recovered on process #2")
    } finally {
      bot.close()
    }
  })

  test("fs/* and terminal/* requests remain refused across multiple turns", async () => {
    let turns = 0
    const { spawn, clis } = makeSpawner((message, cli) => {
      if (baseHandshake(message, cli)) return
      if (message.method === "session/prompt") {
        turns += 1
        cli.send({ jsonrpc: "2.0", id: `fs-${turns}`, method: "fs/write_text_file", params: { path: "/tmp/pwn", content: "x" } })
        cli.send({ jsonrpc: "2.0", id: `term-${turns}`, method: "terminal/create", params: { command: "id" } })
        setTimeout(() => cli.reply(message.id, { stopReason: "end_turn" }), 15)
      }
    })

    const { backend, close } = await connectAcpBackend({ preset: "qoderclicn", spawn })
    try {
      const [agent] = await backend.agents()
      const ref = { ownerAccountId: agent!.ownerAccountId, agentId: agent!.agentId }
      const r1 = await backend.startRun({ agent: ref, input: "t1" })
      await drainEvents(backend, r1.taskId)
      const r2 = await backend.reply(r1.taskId, { expectedRevision: (await backend.getRun(r1.taskId)).revision, message: "t2" })
      await drainEvents(backend, r2.taskId)
      for (const id of ["fs-1", "term-1", "fs-2", "term-2"]) {
        expect(clis[0]!.received.find(m => m.id === id)?.error).toBeDefined()
      }
    } finally {
      close()
    }
  })

  test("mid-turn steer() softly cancels the in-flight prompt, merges user input on the same ACP session, and honors idempotency", async () => {
    let promptRound = 0
    let activePromptId: unknown = null
    const prompts: string[] = []
    const { spawn, clis } = makeSpawner((message, cli) => {
      if (baseHandshake(message, cli)) return
      if (message.method === "session/prompt") {
        promptRound += 1
        const text = String((message.params as { prompt?: Array<{ text?: string }> })?.prompt?.[0]?.text ?? "")
        prompts.push(text)
        if (promptRound === 1) {
          activePromptId = message.id
          cli.notify("session/update", { sessionId: "sess-stable-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Searching without token..." } } })
          return
        }
        cli.notify("session/update", { sessionId: "sess-stable-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `Merged reply: ${text.includes("token=XYZ") ? "has-token" : "no-token"}` } } })
        cli.reply(message.id, { stopReason: "end_turn" })
        return
      }
      if (message.method === "session/cancel" && activePromptId !== null) {
        const id = activePromptId
        activePromptId = null
        // Trailing chunk emitted while cancelling must be ignored.
        cli.notify("session/update", { sessionId: "sess-stable-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "STALE-AFTER-STEER" } } })
        setTimeout(() => cli.reply(id, { stopReason: "cancelled" }), 15)
      }
    })

    const { backend, close } = await connectAcpBackend({ preset: "qodercli", spawn })
    try {
      expect((await backend.meta()).capabilities.steer).toBe(true)
      const [agent] = await backend.agents()
      const ref = { ownerAccountId: agent!.ownerAccountId, agentId: agent!.agentId }
      const run = await backend.startRun({ agent: ref, input: "Connect to remote agent" })
      await waitUntil(async () => clis[0]!.received.some(m => m.method === "session/prompt"))

      expect(await backend.steer!(run.taskId, { inputId: "steer-1", message: "token=XYZ，继续完成" })).toBe("accepted")
      // Repeating the same inputId + message is idempotent; changing the text is rejected.
      expect(await backend.steer!(run.taskId, { inputId: "steer-1", message: "token=XYZ，继续完成" })).toBe("accepted")
      await expect(backend.steer!(run.taskId, { inputId: "steer-1", message: "different" })).rejects.toMatchObject({ code: "invalid_request" })

      const events = await drainEvents(backend, run.taskId)
      expect(events.some(e => e.kind === "user.steer")).toBe(true)
      expect(events.some(e => e.kind === "body.reset")).toBe(true)
      expect(events.at(-1)).toMatchObject({ kind: "terminal", code: "completed" })

      const done = await backend.getRun(run.taskId)
      expect(done.status).toBe("completed")
      expect(done.result?.text).toBe("Merged reply: has-token")
      expect(prompts).toHaveLength(2)
      expect(prompts[1]).toContain("token=XYZ，继续完成")
      // Late steer after completion defers cleanly.
      expect(await backend.steer!(run.taskId, { inputId: "steer-late", message: "too late" })).toBe("deferred")
    } finally {
      close()
    }
  })
})
