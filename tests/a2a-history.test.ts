// Persistent A2A conversation history & ListTasks reconciliation across Mobile (iOS) and Desktop QCA.
// Covers:
//  1. Pure sanitization, deterministic bounds, projection hydration, idempotent ListTasks reconciliation,
//     and cross-context recent-run grouping (`src/qca-ui/a2a-history.ts`).
//  2. Real `useQcaWorkspace` hook lifecycle: hydration on mount, offline readability, settled + visibility
//     auto-save, reopen `conversationRuns` reconciliation, fresh-install `listRecentRuns` discovery,
//     manual `a2aRetry` rediscovery, and `a2aRemove` cleanup.
//  3. Desktop `A2aHistoryStore`, `A2aShellService` (`a2aLoadHistory`, `a2aSaveHistory`, `a2aRemove` purge,
//     `run({ op: "recent" })` via `createA2aBackendProxy`), strict IPC validators refusing smuggled
//     credential/URL fields and non-workspace surfaces, and QCA-hosted `ListTasks` cross-context guard.
//  4. iOS native `A2aHistory.swift` compiled & executed directly via Swift, plugin/pbxproj registration,
//     and `mobileGateway` typed-only bridge checks.
import { afterAll, describe, expect, mock, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import * as realReactModule from "react"
import * as realCapacitorModule from "@capacitor/core"
import type { AgentBackend, ConversationHistory, LoggedRunEvent, RunArtifact, RunView } from "../vendor/voxloom-agent-client/src/types.ts"
import { createA2aBackend } from "../vendor/voxloom-agent-client/src/a2a.ts"
import {
  a2aReconcileHistoryRuns,
  groupA2aRecentRuns,
  hydrateA2aProjection,
  MAX_A2A_HISTORY_BOT_BYTES,
  MAX_A2A_HISTORY_CONVERSATIONS,
  MAX_A2A_HISTORY_MESSAGES,
  MAX_A2A_HISTORY_TEXT_CHARS,
  mergeRunArtifacts,
  sanitizeA2aBotHistory,
  sanitizeA2aHistoryMap,
  type A2aBotHistorySnapshot,
  type A2aHistoryMap,
} from "../src/qca-ui/a2a-history.ts"
import type { A2aBot } from "../src/qca-ui/a2a-model.ts"
import type { QcaSession } from "../src/qca-ui/model.ts"
import {
  extractA2aBotHistory,
  initialWorkspace,
  useQcaWorkspace,
  workspaceReducer,
  type WorkspaceApi,
  type WorkspaceGateway,
} from "../src/qca-ui/useQcaWorkspace.ts"
import { BotsService } from "../src/main/a2a-bots.ts"
import { A2aHistoryStore } from "../src/main/a2a-history-store.ts"
import { A2aShellService } from "../src/main/a2a-shell.ts"
import { BackendRegistry } from "../src/main/backends.ts"
import { BundleService, noBundleFiles } from "../src/main/bundles.ts"
import { noDesktop } from "../src/main/desktop.ts"
import { createHandlers } from "../src/main/ipc-handlers.ts"
import { BotKeyStore } from "../src/main/key-store.ts"
import { Runs } from "../src/main/runs.ts"
import { SettingsService } from "../src/main/settings-service.ts"
import { fileSettingsIo, memorySettingsIo, SettingsStore } from "../src/main/settings.ts"
import {
  a2aRunChannel,
  CHANNELS,
  createA2aBackendProxy,
  IpcValidationError,
  parsers,
  type A2aShellClient,
  type InvokeChannel,
  type Surface,
} from "../src/shared/ipc.ts"
import type { Result } from "../src/shared/model.ts"
import { FakeA2aBackend, fakeSafeStorage, runView as baseRunView, secureDeps } from "./fakes.ts"
import { cleanup, tempDir } from "./helpers.ts"

// Copies, because mock.module changes a module's namespace in place: restoring the namespace itself would leave the
// mock behind for whichever test file runs next.
const realReact = { ...realReactModule }
const realCapacitor = { ...realCapacitorModule }

afterAll(cleanup)

const BOT_ID = "a2a-peer1234"
const peerBot: A2aBot = {
  id: BOT_ID,
  kind: "a2a",
  name: "Perf Expert",
  host: "peer.example",
  agentUrl: "https://a2a-peer1234.invalid/a2a/agents/perf",
  description: "Performance specialist",
  streaming: true,
  state: "ready",
}

const makeArtifact = (over: Partial<RunArtifact> = {}): RunArtifact => ({
  artifactId: "art-1",
  revisionId: "rev-1",
  name: "chart.png",
  mediaType: "image/png",
  sizeBytes: 2048,
  sha256: "b".repeat(64),
  kind: "file",
  createdAt: 10_000,
  source: { direction: "received" },
  ...over,
})

const makeRun = (over: Partial<RunView> = {}): RunView => ({
  ...baseRunView({
    taskId: "task-1",
    status: "completed",
    revision: 2,
    input: "Why is NVFP4 slow?",
    result: { text: "Check tensor core occupancy.", completedAt: 20_000 },
    createdAt: 19_000,
    conversation: "conv-1",
  }),
  ...over,
})

const makeSession = (id: string, updatedAt: number, over: Partial<QcaSession> = {}): QcaSession => ({
  id,
  botId: BOT_ID,
  title: `Chat ${id}`,
  status: "idle",
  updatedAt,
  preview: `Preview ${id}`,
  outcome: "complete",
  ...over,
})

const sampleSnapshot = (botId = BOT_ID): A2aBotHistorySnapshot => ({
  version: 1,
  botId,
  conversations: [
    {
      session: makeSession("conv-1", 20_000, { botId, title: "NVFP4 tuning", preview: "Check tensor core occupancy." }),
      messages: [
        { id: "a2a:task-1:user", role: "user", text: "Why is NVFP4 slow?", at: 19_000, streaming: false },
        { id: "a2a:task-1:result", role: "agent", text: "Check tensor core occupancy.", at: 20_000, streaming: false },
      ],
      runId: "task-1",
      revision: 2,
      files: {
        "a2a:task-1:user": {
          runId: "task-1",
          sent: [makeArtifact({ artifactId: "art-in", revisionId: "rev-in", name: "trace.json", mediaType: "application/json", source: { direction: "sent" } })],
          received: [makeArtifact()],
        },
      },
    },
  ],
})

// ================================================================ 1. Pure history module

describe("pure A2A history helpers", () => {
  test("sanitizeA2aBotHistory strips unknown/credential fields and preserves valid messages & files", () => {
    const polluted = {
      version: 1,
      botId: BOT_ID,
      token: "secret-bearer",
      origin: "https://evil.example",
      conversations: [
        {
          session: { ...makeSession("conv-1", 5_000), url: "https://evil.example/x", pat: "secret" },
          messages: [
            { id: "m1", role: "user", text: "hi", at: 1_000, streaming: true, extra: "drop" },
            { id: "m1", role: "user", text: "duplicate-id", at: 1_001, streaming: false },
            { id: "m2", role: "agent", text: "x".repeat(MAX_A2A_HISTORY_TEXT_CHARS + 500), at: 2_000, streaming: false },
          ],
          runId: "task-1",
          revision: 3,
          files: {
            "a2a:task-1:user": {
              runId: "task-1",
              sent: [makeArtifact({ source: { direction: "sent" } })],
              received: [{ ...makeArtifact({ revisionId: "rev-2" }), url: "https://leak.example/a" }],
            },
          },
        },
        // Mismatched botId must be dropped.
        {
          session: makeSession("conv-other", 9_999, { botId: "a2a-other" }),
          messages: [{ id: "m-other", role: "user", text: "wrong bot", at: 9_999, streaming: false }],
        },
      ],
    }
    const clean = sanitizeA2aBotHistory(polluted, BOT_ID)
    expect(clean).not.toBeNull()
    expect(clean!.botId).toBe(BOT_ID)
    expect(clean!.conversations).toHaveLength(1)
    const conv = clean!.conversations[0]!
    expect(conv.messages).toHaveLength(2)
    expect(conv.messages[0]!.streaming).toBe(false)
    expect(conv.messages[1]!.text.length).toBe(MAX_A2A_HISTORY_TEXT_CHARS)
    expect(conv.files?.["a2a:task-1:user"]?.sent).toHaveLength(1)
    expect(conv.files?.["a2a:task-1:user"]?.received).toHaveLength(1)
    const rawJson = JSON.stringify(clean)
    expect(rawJson).not.toContain("secret-bearer")
    expect(rawJson).not.toContain("evil.example")
    expect(rawJson).not.toContain("leak.example")
  })

  test("sanitizeA2aBotHistory enforces conversation count, message count, and 512 KiB byte cap deterministically", () => {
    const conversations = Array.from({ length: MAX_A2A_HISTORY_CONVERSATIONS + 15 }, (_, idx) => ({
      session: makeSession(`conv-${String(idx).padStart(3, "0")}`, idx * 1_000),
      messages: Array.from({ length: idx === MAX_A2A_HISTORY_CONVERSATIONS + 14 ? MAX_A2A_HISTORY_MESSAGES + 25 : 2 }, (_, m) => ({
        id: `m-${idx}-${m}`,
        role: (m % 2 === 0 ? "user" : "agent") as "user" | "agent",
        text: `msg-${idx}-${m}`,
        at: idx * 1_000 + m,
        streaming: false,
      })),
    }))
    const bounded = sanitizeA2aBotHistory({ version: 1, botId: BOT_ID, conversations }, BOT_ID)!
    expect(bounded.conversations).toHaveLength(MAX_A2A_HISTORY_CONVERSATIONS)
    // Newest conversation kept first, with messages capped at MAX_A2A_HISTORY_MESSAGES (keeping latest).
    expect(bounded.conversations[0]!.session.id).toBe(`conv-${String(MAX_A2A_HISTORY_CONVERSATIONS + 14).padStart(3, "0")}`)
    expect(bounded.conversations[0]!.messages).toHaveLength(MAX_A2A_HISTORY_MESSAGES)

    // Now test byte budget: 30 conversations x 25 KiB text > 512 KiB -> trims oldest conversations cleanly.
    const heavy = Array.from({ length: 30 }, (_, idx) => ({
      session: makeSession(`heavy-${idx}`, idx * 1_000),
      messages: [{ id: `h-${idx}`, role: "agent" as const, text: "A".repeat(25_000), at: idx * 1_000, streaming: false }],
    }))
    const trimmed = sanitizeA2aBotHistory({ version: 1, botId: BOT_ID, conversations: heavy }, BOT_ID)!
    expect(new TextEncoder().encode(JSON.stringify(trimmed)).length).toBeLessThanOrEqual(MAX_A2A_HISTORY_BOT_BYTES)
    expect(trimmed.conversations[0]!.session.id).toBe("heavy-29")
    expect(trimmed.conversations.length).toBeLessThan(30)
  })

  test("hydrateA2aProjection + a2aReconcileHistoryRuns recover multi-turn runs & artifacts with zero duplicates", () => {
    const run1 = makeRun({
      taskId: "t-1",
      input: "First question",
      result: { text: "First answer", completedAt: 11_000 },
      createdAt: 10_000,
      revision: 2,
      artifacts: [
        makeArtifact({ artifactId: "a-sent", revisionId: "r-sent", name: "input.csv", source: { direction: "sent" } }),
        makeArtifact({ artifactId: "a-recv", revisionId: "r-recv", name: "plot.png", source: { direction: "received" } }),
      ],
    })
    const run2 = makeRun({
      taskId: "t-2",
      input: "Second question",
      result: { text: "Second answer", completedAt: 21_000 },
      createdAt: 20_000,
      revision: 3,
      artifacts: [makeArtifact({ artifactId: "a-recv-2", revisionId: "r-recv-2", name: "report.pdf", mediaType: "application/pdf", source: { direction: "received" } })],
    })

    // Start from hydrated turn 1 only, then reconcile [run1, run2].
    const hydrated = hydrateA2aProjection({
      session: makeSession("conv-1", 11_000),
      messages: [
        { id: "a2a:t-1:user", role: "user", text: "First question", at: 10_000, streaming: false },
        { id: "a2a:t-1:body:out1", role: "agent", text: "First answer", at: 11_000, streaming: false },
      ],
      runId: "t-1",
      revision: 2,
    })
    expect(hydrated.conversation.messages.map(m => m.text)).toEqual(["First question", "First answer"])

    const reconciled = a2aReconcileHistoryRuns("conv-1", [run1, run2], hydrated.conversation.messages)
    // Turn 1's prompt & answer already exist (even with body:out1 id) -> NOT duplicated!
    const texts = reconciled.events.filter(e => e.type === "user.message" || e.type === "agent.message").map(e => e.text)
    expect(texts).toEqual(["Second question", "Second answer"])
    expect(reconciled.latest?.taskId).toBe("t-2")
    expect(reconciled.files?.["a2a:t-1:user"]?.sent.map(f => f.name)).toEqual(["input.csv"])
    expect(reconciled.files?.["a2a:t-1:user"]?.received.map(f => f.name)).toEqual(["plot.png"])
    expect(reconciled.files?.["a2a:t-2:user"]?.received.map(f => f.name)).toEqual(["report.pdf"])

    // Re-running mergeRunArtifacts with the same run is idempotent.
    const mergedAgain = mergeRunArtifacts(reconciled.files, run1)
    expect(mergedAgain?.["a2a:t-1:user"]?.sent).toHaveLength(1)
    expect(mergedAgain?.["a2a:t-1:user"]?.received).toHaveLength(1)
  })

  test("groupA2aRecentRuns groups multi-context runs, filters flybots-key-check, and sorts newest first", () => {
    const grouped = groupA2aRecentRuns(BOT_ID, [
      { conversationId: "flybots-key-check", run: makeRun({ taskId: "probe-1", input: "probe" }) },
      { conversationId: "", run: makeRun({ taskId: "blank-1", input: "blank" }) },
      { conversationId: "conv-old", run: makeRun({ taskId: "t-1", conversation: "conv-old", input: "Old hi", result: { text: "Old reply", completedAt: 5_000 }, createdAt: 4_000 }) },
      { conversationId: "conv-new", run: makeRun({ taskId: "t-2", conversation: "conv-new", input: "New hi", result: { text: "New reply", completedAt: 15_000 }, createdAt: 14_000 }) },
      { conversationId: "conv-old", run: makeRun({ taskId: "t-3", conversation: "conv-old", input: "Old follow-up", result: { text: "Old follow-up reply", completedAt: 25_000 }, createdAt: 24_000 }) },
    ])
    expect(grouped.map(c => c.session.id)).toEqual(["conv-old", "conv-new"])
    expect(grouped[0]!.messages.map(m => m.text)).toEqual(["Old hi", "Old reply", "Old follow-up", "Old follow-up reply"])
    expect(grouped[0]!.runId).toBe("t-3")
    expect(grouped[1]!.messages.map(m => m.text)).toEqual(["New hi", "New reply"])
  })

  test("sanitizeA2aHistoryMap drops malformed bot entries", () => {
    const map = sanitizeA2aHistoryMap({
      [BOT_ID]: sampleSnapshot(BOT_ID),
      "bad bot id!": sampleSnapshot("bad bot id!"),
      "a2a-empty": { version: 1, botId: "a2a-empty", conversations: [] },
    })
    expect(Object.keys(map)).toEqual([BOT_ID])
  })
})

// ================================================================ 2. Real useQcaWorkspace hook persistence & discovery

type HarnessSlot =
  | { kind: "ref"; ref: { current: unknown } }
  | { kind: "reducer"; state: unknown; dispatch: (action: unknown) => void }
  | { kind: "callback"; fn: unknown; deps: readonly unknown[] }
  | { kind: "effect"; fn: () => unknown; deps: readonly unknown[]; cleanup: (() => void) | undefined; pending: boolean }

function createHookHarness() {
  const slots: HarnessSlot[] = []
  let cursor = 0
  let rendering = false
  let dirty = false
  let unmounted = false
  let component: () => void = () => {}
  const sameDeps = (a: readonly unknown[], b: readonly unknown[]): boolean =>
    a.length === b.length && a.every((value, index) => Object.is(value, b[index]))
  const render = (): void => {
    rendering = true
    try {
      do {
        dirty = false
        cursor = 0
        component()
        for (const slot of slots) {
          if (slot.kind !== "effect" || !slot.pending) continue
          slot.pending = false
          slot.cleanup?.()
          const cleanup = slot.fn()
          slot.cleanup = typeof cleanup === "function" ? (cleanup as () => void) : undefined
        }
      } while (dirty && !unmounted)
    } finally {
      rendering = false
    }
  }
  const schedule = (): void => {
    if (unmounted) return
    if (rendering) dirty = true
    else render()
  }
  const react = {
    useRef: (initial: unknown): { current: unknown } => {
      const index = cursor++
      const held = slots[index]
      if (held?.kind === "ref") return held.ref
      const slot = { kind: "ref" as const, ref: { current: initial } }
      slots[index] = slot
      return slot.ref
    },
    useReducer: (reducer: (state: unknown, action: unknown) => unknown, arg: unknown, init: (arg: unknown) => unknown): [unknown, (action: unknown) => void] => {
      const index = cursor++
      const held = slots[index]
      if (held?.kind === "reducer") return [held.state, held.dispatch]
      const slot = { kind: "reducer" as const, state: init(arg), dispatch: (_action: unknown): void => {} }
      slot.dispatch = (action: unknown): void => { slot.state = reducer(slot.state, action); schedule() }
      slots[index] = slot
      return [slot.state, slot.dispatch]
    },
    useCallback: (fn: unknown, deps: readonly unknown[]): unknown => {
      const index = cursor++
      const held = slots[index]
      if (held?.kind === "callback" && sameDeps(held.deps, deps)) return held.fn
      slots[index] = { kind: "callback", fn, deps }
      return fn
    },
    useEffect: (fn: () => unknown, deps: readonly unknown[]): void => {
      const index = cursor++
      const held = slots[index]
      if (held?.kind === "effect" && sameDeps(held.deps, deps)) return
      slots[index] = { kind: "effect", fn, deps, cleanup: held?.kind === "effect" ? held.cleanup : undefined, pending: true }
    },
  }
  return {
    react,
    mount: (fn: () => void): void => { component = fn; render() },
    unmount: (): void => {
      unmounted = true
      for (const slot of slots) if (slot.kind === "effect") slot.cleanup?.()
    },
  }
}

function fakeSurface() {
  const make = () => {
    const listeners = new Map<string, Set<() => void>>()
    return {
      addEventListener: (type: string, listener: () => void): void => {
        let set = listeners.get(type)
        if (!set) { set = new Set(); listeners.set(type, set) }
        set.add(listener)
      },
      removeEventListener: (type: string, listener: () => void): void => { listeners.get(type)?.delete(listener) },
      fire: (type: string): void => { for (const fn of [...(listeners.get(type) ?? [])]) fn() },
    }
  }
  return { doc: { ...make(), visibilityState: "visible" }, win: make() }
}

const settle = async (): Promise<void> => {
  for (let i = 0; i < 16; i += 1) await new Promise(resolve => setTimeout(resolve, 0))
}

function baseWorkspaceGateway(over: Partial<WorkspaceGateway>): WorkspaceGateway {
  return {
    credentialState: async ({ region }) => ({ region, state: "missing" }),
    connect: async ({ region }) => ({ region, state: "missing" }),
    disconnect: async ({ region }) => ({ region, state: "missing" }),
    catalog: async ({ region }) => ({ region: region ?? "global", bots: [], identities: [], environments: [], fetchedAt: 1_000 }),
    createBot: async () => { throw new Error("unused") },
    sessions: async () => [],
    session: async () => { throw new Error("unused") },
    history: async ({ sessionId }) => ({ sessionId, events: [], hasMore: false }),
    createSession: async () => { throw new Error("unused") },
    send: async () => { throw new Error("unused") },
    confirm: async () => { throw new Error("unused") },
    cancel: async () => { throw new Error("unused") },
    attach: () => () => {},
    notificationState: async () => ({ state: "unavailable" }),
    registerNotifications: async () => ({ state: "unavailable" }),
    unregisterNotifications: async () => ({ state: "unavailable" }),
    a2aBots: async () => [peerBot],
    ...over,
  }
}

async function withWorkspace(
  gateway: WorkspaceGateway,
  scenario: (ctx: { api: () => WorkspaceApi; doc: ReturnType<typeof fakeSurface>["doc"]; win: ReturnType<typeof fakeSurface>["win"]; unmount: () => void }) => Promise<void>,
): Promise<void> {
  const { doc, win } = fakeSurface()
  const globals = globalThis as Record<string, unknown>
  const saved = { document: globals.document, window: globals.window }
  globals.document = doc
  globals.window = win
  const harness = createHookHarness()
  mock.module("react", () => ({ ...realReact, ...harness.react }))
  let api: WorkspaceApi | undefined
  try {
    harness.mount(() => { api = useQcaWorkspace(gateway) })
    await settle()
    await scenario({ api: () => api!, doc, win, unmount: harness.unmount })
  } finally {
    harness.unmount()
    mock.module("react", () => realReact)
    if (saved.document === undefined) delete globals.document
    else globals.document = saved.document
    if (saved.window === undefined) delete globals.window
    else globals.window = saved.window
  }
}

describe("useQcaWorkspace A2A history persistence & sync", () => {
  test("reducer hydrates persisted history even when bot is unreachable and extractA2aBotHistory skips empty placeholders", () => {
    const state = workspaceReducer(initialWorkspace, {
      type: "a2aBots",
      bots: [{ ...peerBot, state: "unreachable", problem: "Offline" }],
      history: { [BOT_ID]: sampleSnapshot(BOT_ID) },
    })
    expect(state.sessionsByBot[BOT_ID]?.rows.map(r => r.id)).toEqual(["conv-1"])
    expect(state.conversations["conv-1"]?.projection?.conversation.messages.map(m => m.text)).toEqual([
      "Why is NVFP4 slow?",
      "Check tensor core occupancy.",
    ])
    expect(state.conversations["conv-1"]?.a2aFiles?.["a2a:task-1:user"]?.received.map(f => f.name)).toEqual(["chart.png"])

    // Adding an unsent empty conversation should NOT be serialized by extractA2aBotHistory.
    const withEmpty = workspaceReducer(state, {
      type: "newConversation",
      session: makeSession("conv-empty", 30_000, { preview: "", outcome: "unknown" }),
    })
    const extracted = extractA2aBotHistory(withEmpty, BOT_ID)
    expect(extracted.conversations.map(c => c.session.id)).toEqual(["conv-1"])
  })

  test("hydrates from a2aLoadHistory on mount, stays readable offline, and reconciles missed turns via conversationRuns on reopen", async () => {
    const saved: Array<{ botId: string; snapshot: A2aBotHistorySnapshot }> = []
    let online = false
    const convRunsCalls: string[] = []
    const backend = {
      agents: async () => [{ ref: "peer/perf", ownerAccountId: "peer", agentId: "perf", revision: 1, name: "Perf" }],
      getRun: async () => { throw new Error("offline") },
      conversationRuns: async (conversationId: string): Promise<ConversationHistory> => {
        convRunsCalls.push(conversationId)
        if (!online) throw new Error("network down")
        return {
          conversation: { id: conversationId, agent: { ownerAccountId: "peer", agentId: "perf" } },
          runs: [
            { input: "Why is NVFP4 slow?", run: makeRun({ taskId: "task-1", input: "Why is NVFP4 slow?", result: { text: "Check tensor core occupancy.", completedAt: 20_000 }, createdAt: 19_000 }) },
            { input: "What about shared memory?", run: makeRun({ taskId: "task-2", input: "What about shared memory?", result: { text: "Align tiles to 128B.", completedAt: 30_000 }, createdAt: 29_000, revision: 3 }) },
          ],
        }
      },
      listRecentRuns: async () => [],
      events: async function* (): AsyncGenerator<LoggedRunEvent> {},
    } as unknown as AgentBackend

    const gateway = baseWorkspaceGateway({
      a2aLoadHistory: async () => ({ [BOT_ID]: sampleSnapshot(BOT_ID) }),
      a2aSaveHistory: async input => { saved.push(input) },
      a2aBackend: async () => backend,
    })

    await withWorkspace(gateway, async ({ api }) => {
      // Persisted history is hydrated immediately!
      expect(api().state.sessionsByBot[BOT_ID]?.rows.map(r => r.id)).toEqual(["conv-1"])
      api().dispatch({ type: "selectBot", botId: BOT_ID })
      await settle()
      expect(api().state.selectedSessionId).toBe("conv-1")
      // Even while offline, persisted messages remain visible (never blanked) and marked stale.
      expect(api().state.conversations["conv-1"]?.projection?.conversation.messages.map(m => m.text)).toEqual([
        "Why is NVFP4 slow?",
        "Check tensor core occupancy.",
      ])
      expect(api().state.conversations["conv-1"]?.stale).toBe(true)

      // Come back online and trigger refresh -> conversationRuns recovers turn 2 with zero duplicates & saves!
      online = true
      api().dispatch({ type: "refresh", sessionId: "conv-1" })
      await settle()
      expect(convRunsCalls.length).toBeGreaterThanOrEqual(2)
      expect(api().state.conversations["conv-1"]?.projection?.conversation.messages.map(m => m.text)).toEqual([
        "Why is NVFP4 slow?",
        "Check tensor core occupancy.",
        "What about shared memory?",
        "Align tiles to 128B.",
      ])
      expect(saved.length).toBeGreaterThanOrEqual(1)
      const latestSaved = saved[saved.length - 1]!
      expect(latestSaved.botId).toBe(BOT_ID)
      expect(latestSaved.snapshot.conversations[0]!.messages).toHaveLength(4)
    })
  })

  test("fresh install with empty local history discovers server conversations via listRecentRuns and persists them", async () => {
    const saved: Array<{ botId: string; snapshot: A2aBotHistorySnapshot }> = []
    let recentCalls = 0
    const serverRuns = [
      { conversationId: "ctx-alpha", run: makeRun({ taskId: "r-1", conversation: "ctx-alpha", input: "Alpha Q", result: { text: "Alpha A", completedAt: 10_000 }, createdAt: 9_000 }) },
      { conversationId: "ctx-beta", run: makeRun({ taskId: "r-2", conversation: "ctx-beta", input: "Beta Q", result: { text: "Beta A", completedAt: 20_000 }, createdAt: 19_000 }) },
    ]
    const backend = {
      agents: async () => [],
      getRun: async (id: string) => serverRuns.find(item => item.run.taskId === id)!.run,
      conversationRuns: async (conversationId: string): Promise<ConversationHistory> => ({
        conversation: { id: conversationId, agent: { ownerAccountId: "peer", agentId: "perf" } },
        runs: serverRuns
          .filter(item => item.conversationId === conversationId)
          .map(item => ({ input: item.run.input ?? "", run: item.run })),
      }),
      listRecentRuns: async () => {
        recentCalls += 1
        return recentCalls === 1
          ? serverRuns
          : [...serverRuns, { conversationId: "ctx-gamma", run: makeRun({ taskId: "r-3", conversation: "ctx-gamma", input: "Gamma Q", result: { text: "Gamma A", completedAt: 30_000 }, createdAt: 29_000 }) }]
      },
      events: async function* (): AsyncGenerator<LoggedRunEvent> {},
    } as unknown as AgentBackend

    const gateway = baseWorkspaceGateway({
      a2aLoadHistory: async () => ({}),
      a2aSaveHistory: async input => { saved.push(input) },
      a2aBackend: async () => backend,
    })

    await withWorkspace(gateway, async ({ api }) => {
      expect(recentCalls).toBe(1)
      expect(api().state.sessionsByBot[BOT_ID]?.rows.map(r => r.id)).toEqual(["ctx-beta", "ctx-alpha"])
      expect(api().state.conversations["ctx-beta"]?.projection?.conversation.messages.map(m => m.text)).toEqual(["Beta Q", "Beta A"])
      expect(saved.length).toBeGreaterThanOrEqual(1)
      expect(saved[saved.length - 1]!.snapshot.conversations.map(c => c.session.id)).toEqual(["ctx-beta", "ctx-alpha"])

      // Manual a2aRetry clears discovery cache and pulls newly created server conversation!
      api().a2aRetry?.()
      await settle()
      expect(recentCalls).toBe(2)
      expect(api().state.sessionsByBot[BOT_ID]?.rows.map(r => r.id)).toEqual(["ctx-gamma", "ctx-beta", "ctx-alpha"])
    })
  })

  test("visibilitychange(hidden) immediately flushes a streaming snapshot and a2aRemove cancels saves", async () => {
    const saved: Array<{ botId: string; snapshot: A2aBotHistorySnapshot }> = []
    let removedBotId: string | null = null
    const backend = {
      agents: async () => [],
      getRun: async () => makeRun({ taskId: "run-live", status: "running", result: null }),
      conversationRuns: async (conversationId: string): Promise<ConversationHistory> => ({
        conversation: { id: conversationId, agent: { ownerAccountId: "peer", agentId: "perf" } },
        runs: [],
      }),
      listRecentRuns: async () => [],
      events: async function* (): AsyncGenerator<LoggedRunEvent> {},
    } as unknown as AgentBackend

    const gateway = baseWorkspaceGateway({
      a2aLoadHistory: async () => ({}),
      a2aSaveHistory: async input => { saved.push(input) },
      a2aRemove: async ({ botId }) => { removedBotId = botId },
      a2aBackend: async () => backend,
    })

    await withWorkspace(gateway, async ({ api, doc }) => {
      api().dispatch({ type: "selectBot", botId: BOT_ID })
      api().dispatch({ type: "createSessionStarted", botId: BOT_ID })
      api().dispatch({ type: "newConversation", session: makeSession("conv-live", 50_000, { status: "idle", outcome: "unknown", preview: "" }) })
      await settle()
      const beforeStream = saved.length
      api().dispatch({
        type: "a2aEvents",
        sessionId: "conv-live",
        events: [
          { id: "a2a:run-live:user", sessionId: "conv-live", type: "user.message", at: 50_000, text: "Hello live" },
          { id: "a2a:run-live:delta:1", sessionId: "conv-live", type: "event_delta", at: 50_100, delta: { eventId: "a2a:run-live:body:1", text: "Partial streamed text" } },
        ],
      })
      // Mid-stream save is debounced (350ms), so nothing written immediately...
      expect(saved.length).toBe(beforeStream)
      doc.visibilityState = "hidden"
      doc.fire("visibilitychange")
      await settle()
      // ...hiding the page flushes it immediately!
      expect(saved.length).toBe(beforeStream + 1)
      expect(saved[saved.length - 1]!.snapshot.conversations[0]!.messages.map(m => m.text)).toContain("Partial streamed text")

      // Removing the bot cleans up local state and never re-saves history for it.
      const countBeforeRemove = saved.length
      api().a2aRemove?.(BOT_ID)
      await settle()
      expect(removedBotId).toBe(BOT_ID)
      expect(api().state.sessionsByBot[BOT_ID]).toBeUndefined()
      expect(api().state.conversations["conv-live"]).toBeUndefined()
      expect(saved.length).toBe(countBeforeRemove)
    })
  })
})

// ================================================================ 3. Desktop store, A2aShellService, IPC & QCA guard

const KEY = `vlu_${"k".repeat(43)}`
const PIN = "a".repeat(64)
const PEER_URL = "https://peer.example/a2a/agents/one"
const CONNECTION = JSON.stringify({ format: "flybots.a2a.v1", name: "Peer", agentUrl: PEER_URL, key: KEY, pin: PIN })

describe("desktop A2aHistoryStore, A2aShellService & IPC", () => {
  test("A2aHistoryStore persists across restarts, handles corrupt JSON, and filters/purges bots", () => {
    const io = memorySettingsIo()
    const store1 = new A2aHistoryStore(io)
    store1.saveBot(BOT_ID, sampleSnapshot(BOT_ID))
    store1.saveBot("a2a-second", sampleSnapshot("a2a-second"))

    // Restart with a fresh A2aHistoryStore backed by the same SettingsIo.
    const store2 = new A2aHistoryStore(io)
    expect(Object.keys(store2.readAll()).sort()).toEqual(["a2a-peer1234", "a2a-second"])
    expect(Object.keys(store2.readAll([BOT_ID]))).toEqual([BOT_ID])

    store2.removeBot(BOT_ID)
    expect(Object.keys(store2.readAll())).toEqual(["a2a-second"])

    // Corrupt JSON on disk degrades cleanly to empty history.
    io.write("{broken json")
    expect(new A2aHistoryStore(io).readAll()).toEqual({})
  })

  test("A2aShellService + IPC round-trip history, proxy listRecentRuns, purge on remove, and enforce strict validation", async () => {
    const dir = tempDir()
    const settingsFile = join(dir, "settings.json")
    const keysFile = join(dir, "bot-keys.json")
    const historyIo = memorySettingsIo()
    const store = new SettingsStore(fileSettingsIo(settingsFile))
    const keys = new BotKeyStore(keysFile, fakeSafeStorage())
    const registry = new BackendRegistry([])
    const runs = new Runs(registry)

    const recentRuns = [
      { conversationId: "ctx-1", run: makeRun({ taskId: "t-1", conversation: "ctx-1" }) },
    ]
    let seenRecentLimit: number | undefined
    const fakeBackend = Object.assign(new FakeA2aBackend(), {
      listRecentRuns: async (opts?: { limit?: number }) => {
        seenRecentLimit = opts?.limit
        return recentRuns
      },
    })
    const bots = new BotsService({
      store,
      keys,
      registry,
      runs,
      bot: { keys, createBackend: () => fakeBackend },
    })
    const view = bots.connectVerified({ name: "Peer", agentUrl: PEER_URL, key: KEY, pin: PIN })
    const clipboard = { readText: async () => CONNECTION, writeText: () => undefined }
    const shell = new A2aShellService({ registry, bots, clipboard, historyIo })

    const sidecar = { view: { state: "running" }, origin: "http://127.0.0.1:4000", dataDir: "/nonexistent", retry: async () => undefined } as never
    const holder = { login: "ok", current: () => null } as never
    const handlers = createHandlers({
      ...secureDeps(registry),
      sidecar,
      keys: holder,
      registry,
      runs,
      bots,
      bundles: new BundleService({ registry, files: noBundleFiles }),
      settings: new SettingsService({ store, keys, desktop: noDesktop }),
      store,
      clipboard,
      a2aShell: shell,
      appVersion: "0.0.0",
      openExternal: () => undefined,
    })
    const call = <T,>(channel: InvokeChannel, payload?: unknown, surface: Surface = "qca"): Promise<Result<T>> =>
      handlers[channel](payload, { sink: { send: () => true } as never, surface }) as Promise<Result<T>>

    // Save + read over IPC works cleanly.
    const snap = sampleSnapshot(view.id)
    const writeRes = await call<null>(CHANNELS.a2aShellHistoryWrite, { botId: view.id, snapshot: snap })
    expect(writeRes.ok).toBe(true)

    // Survives a new A2aShellService instance (app restart).
    const shell2 = new A2aShellService({ registry, bots, clipboard, historyIo })
    const loadedAfterRestart = await shell2.a2aLoadHistory()
    expect(loadedAfterRestart[view.id]?.conversations[0]?.messages.map(m => m.text)).toEqual([
      "Why is NVFP4 slow?",
      "Check tensor core occupancy.",
    ])

    // `createA2aBackendProxy` proxies `listRecentRuns` over `a2aShellRun(op: "recent")`.
    const client: A2aShellClient = {
      a2aShell: {
        bots: () => call(CHANNELS.a2aShellBots),
        paste: () => call(CHANNELS.a2aShellPaste),
        remove: (botId) => call(CHANNELS.a2aShellRemove, { botId }),
        card: (botId) => call(CHANNELS.a2aShellCard, { botId }),
        run: (input) => call(CHANNELS.a2aShellRun, input),
        events: (input) => call(CHANNELS.a2aShellEvents, input),
        cancel: (botId, runId) => call(CHANNELS.a2aShellCancel, { botId, runId }),
        historyRead: () => call(CHANNELS.a2aShellHistoryRead),
        historyWrite: (botId, snapshot) => call(CHANNELS.a2aShellHistoryWrite, { botId, snapshot }),
      },
      onA2aRun: () => () => {},
    }
    const proxy = createA2aBackendProxy(client, view.id)
    const discovered = await proxy.listRecentRuns!({ limit: 25 })
    expect(seenRecentLimit).toBe(25)
    expect(discovered).toHaveLength(1)
    expect(discovered[0]!.conversationId).toBe("ctx-1")

    // IPC validators refuse smuggled credential/URL fields (both top-level & nested) and mismatched botId!
    expect(() => parsers[CHANNELS.a2aShellHistoryWrite]({ botId: view.id, token: KEY, snapshot: snap })).toThrow(IpcValidationError)
    expect(() => parsers[CHANNELS.a2aShellHistoryWrite]({
      botId: view.id,
      snapshot: { ...snap, conversations: [{ ...snap.conversations[0], origin: "https://evil.example" }] },
    })).toThrow(IpcValidationError)
    expect(() => parsers[CHANNELS.a2aShellHistoryWrite]({
      botId: view.id,
      snapshot: { ...snap, botId: "a2a-someone-else" },
    })).toThrow(IpcValidationError)

    // Non-workspace surfaces (`quick`, `secure`) are refused.
    const quickRead = await call(CHANNELS.a2aShellHistoryRead, undefined, "quick")
    expect(quickRead.ok).toBe(false)
    const secureWrite = await call(CHANNELS.a2aShellHistoryWrite, { botId: view.id, snapshot: snap }, "secure")
    expect(secureWrite.ok).toBe(false)

    // Unknown botId is refused by A2aShellService.
    const unknownWrite = await call(CHANNELS.a2aShellHistoryWrite, { botId: "a2a-missing", snapshot: sampleSnapshot("a2a-missing") })
    expect(unknownWrite.ok).toBe(false)

    // Removing the bot purges its stored history immediately!
    const removeRes = await call<null>(CHANNELS.a2aShellRemove, { botId: view.id })
    expect(removeRes.ok).toBe(true)
    const afterRemove = await call<A2aHistoryMap>(CHANNELS.a2aShellHistoryRead)
    expect(afterRemove.ok).toBe(true)
    if (afterRemove.ok) expect(afterRemove.value[view.id]).toBeUndefined()
    expect(new A2aHistoryStore(historyIo).readAll()[view.id]).toBeUndefined()
  })

  test("QCA-hosted A2A bot never lists across cloud identity sessions when listRecentRuns sends ListTasks without contextId", async () => {
    const dir = tempDir()
    const store = new SettingsStore(fileSettingsIo(join(dir, "settings.json")))
    const keys = new BotKeyStore(join(dir, "bot-keys.json"), fakeSafeStorage())
    const registry = new BackendRegistry([])
    const runs = new Runs(registry)

    const qcaCardUrl = "https://api.qoder.com/api/v1/forward/templates/tmpl_1/a2a/agent-card.json?identity_id=idn_1"
    const qcaEndpoint = "https://api.qoder.com/api/v1/forward/templates/tmpl_1/a2a?identity_id=idn_1"
    const rpcMethodsSeen: string[] = []

    const fakeFetch: typeof fetch = (async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
      if (url === qcaCardUrl) {
        return Response.json({
          name: "Cloud Agent",
          supportedInterfaces: [{ protocolVersion: "1.0", protocolBinding: "JSONRPC", url: qcaEndpoint }],
          capabilities: { streaming: true },
        })
      }
      const rpc = JSON.parse(String(init?.body ?? "{}")) as { id: string; method: string }
      rpcMethodsSeen.push(rpc.method)
      return Response.json({ jsonrpc: "2.0", id: rpc.id, result: { tasks: [] } })
    }) as typeof fetch

    const bots = new BotsService({
      store,
      keys,
      registry,
      runs,
      bot: { keys, fetch: fakeFetch, createBackend: opts => createA2aBackend(opts) },
    })
    const record = bots.add({ name: "QCA A2A", agentUrl: qcaCardUrl, key: "qca-token" })
    const result = await registry.call(record.id, async backend => await backend.listRecentRuns!({ limit: 20 }))
    expect(result).toEqual([])
    // `qcaContextFetch` short-circuited `ListTasks` locally without ever hitting the Qoder endpoint!
    expect(rpcMethodsSeen).toEqual([])
  })
})

// ================================================================ 4. iOS native A2aHistory.swift & mobileGateway bridge

const iosRoot = new URL("../ios/App/App/", import.meta.url)
const readIos = (file: string): string => readFileSync(new URL(file, iosRoot), "utf8")

describe("iOS native A2aHistoryStore & Capacitor bridge", () => {
  test("Swift plugin, Obj-C macro, TS plugin, and Xcode pbxproj register A2aHistory consistently", () => {
    const pluginSwift = readIos("FlybotsQcaPlugin.swift")
    const pluginM = readIos("FlybotsQcaPlugin.m")
    const pluginTs = readFileSync(new URL("../src/mobile/plugin.ts", import.meta.url), "utf8")
    const pbx = readFileSync(new URL("../ios/App/App.xcodeproj/project.pbxproj", import.meta.url), "utf8")

    for (const method of ["a2aHistoryRead", "a2aHistoryWrite"]) {
      expect(pluginSwift).toContain(`CAPPluginMethod(name: "${method}", returnType: CAPPluginReturnPromise)`)
      expect(pluginSwift).toContain(`@objc func ${method}(_ call: CAPPluginCall)`)
      expect(pluginM).toContain(`CAP_PLUGIN_METHOD(${method}, CAPPluginReturnPromise)`)
      expect(pluginTs).toContain(`${method}:`)
    }
    expect(pluginSwift).toContain("self.a2aHistory.remove(botId)")

    const ref = pbx.match(/([A-F0-9]{24}) \/\* A2aHistory\.swift \*\/ = \{isa = PBXFileReference/u)
    expect(ref).not.toBeNull()
    expect(pbx).toContain("path = A2aHistory.swift;")
    expect(pbx).toContain(`${ref![1]} /* A2aHistory.swift */,`)
    const build = pbx.match(new RegExp(`([A-F0-9]{24}) /\\* A2aHistory\\.swift in Sources \\*/ = \\{isa = PBXBuildFile; fileRef = ${ref![1]}`, "u"))
    expect(build).not.toBeNull()
    expect(pbx).toContain(`${build![1]} /* A2aHistory.swift in Sources */,`)
  })

  // On a Mac only, like the other tests that run the iOS sources.
  test.skipIf(process.platform !== "darwin")("A2aHistory.swift compiles and enforces round-trip persistence, forbidden-key refusal, size caps, and removal", () => {
    let hasSwift = false
    try {
      execFileSync("swift", ["--version"], { stdio: "ignore" })
      hasSwift = true
    } catch {
      hasSwift = false
    }
    if (!hasSwift) return

    const dir = tempDir()
    const historyFile = join(dir, "a2a-history.json")
    const swiftDriver = join(dir, "driver.swift")
    const source = readIos("A2aHistory.swift")

    // Minimal stubs matching QcaFailure and A2aConnection.isBotId used by A2aHistoryStore.
    const harness = `
import Foundation

struct QcaFailure: Error {
    let code: String
    let message: String
    let status: Int
}

enum A2aConnection {
    static func isBotId(_ value: String) -> Bool {
        return value.hasPrefix("a2a-") && value.count >= 5 && value.count <= 64
    }
}

${source.replace(/^import Foundation\s*$/m, "")}

let url = URL(fileURLWithPath: ${JSON.stringify(historyFile)})
let store1 = A2aHistoryStore(fileURL: url)
let validSnap: [String: Any] = [
    "version": 1,
    "botId": "a2a-peer1234",
    "conversations": [
        [
            "session": ["id": "conv-1", "botId": "a2a-peer1234", "title": "Hello", "status": "idle", "updatedAt": 1000, "preview": "World", "outcome": "complete"],
            "messages": [["id": "m1", "role": "user", "text": "Hello", "at": 900, "streaming": false]]
        ]
    ]
]
try store1.save(botId: "a2a-peer1234", snapshot: validSnap)

// Reload from disk in a fresh instance (app kill / cold boot).
let store2 = A2aHistoryStore(fileURL: url)
let loaded = store2.readAll(knownBotIds: ["a2a-peer1234"])
guard let history = loaded["history"] as? [String: Any],
      let botSnap = history["a2a-peer1234"] as? [String: Any],
      let convs = botSnap["conversations"] as? [[String: Any]],
      convs.count == 1 else {
    fputs("FAIL: reload mismatch\\n", stderr)
    exit(1)
}

// Unknown bot ids are filtered out on readAll.
let filtered = store2.readAll(knownBotIds: ["a2a-other"])
if let h = filtered["history"] as? [String: Any], !h.isEmpty {
    fputs("FAIL: unknown bot leaked\\n", stderr)
    exit(1)
}

// Nested forbidden keys are refused.
let polluted: [String: Any] = [
    "version": 1,
    "botId": "a2a-peer1234",
    "conversations": [["session": ["id": "c1", "token": "secret"]]]
]
do {
    try store2.save(botId: "a2a-peer1234", snapshot: polluted)
    fputs("FAIL: polluted snapshot accepted\\n", stderr)
    exit(1)
} catch let err as QcaFailure {
    guard err.code == "invalid_request" else { fputs("FAIL: wrong code\\n", stderr); exit(1) }
}

// Mismatched botId inside snapshot is refused.
do {
    try store2.save(botId: "a2a-peer1234", snapshot: ["version": 1, "botId": "a2a-other", "conversations": []])
    fputs("FAIL: mismatched botId accepted\\n", stderr)
    exit(1)
} catch let err as QcaFailure {
    guard err.code == "invalid_request" else { fputs("FAIL: wrong code\\n", stderr); exit(1) }
}

// Oversized snapshot (> 600 KiB) is refused.
let huge: [String: Any] = [
    "version": 1,
    "botId": "a2a-peer1234",
    "conversations": [["messages": [["text": String(repeating: "x", count: 650 * 1024)]]]]
]
do {
    try store2.save(botId: "a2a-peer1234", snapshot: huge)
    fputs("FAIL: oversized snapshot accepted\\n", stderr)
    exit(1)
} catch let err as QcaFailure {
    guard err.code == "invalid_request" else { fputs("FAIL: wrong code\\n", stderr); exit(1) }
}

// Remove purges from disk.
store2.remove("a2a-peer1234")
let store3 = A2aHistoryStore(fileURL: url)
if let h = store3.readAll(knownBotIds: ["a2a-peer1234"])["history"] as? [String: Any], !h.isEmpty {
    fputs("FAIL: removed bot still present\\n", stderr)
    exit(1)
}
print("SWIFT_OK")
`
    writeFileSync(swiftDriver, harness, "utf8")
    const out = execFileSync("swift", [swiftDriver], { encoding: "utf8" })
    expect(out.trim()).toBe("SWIFT_OK")
  }, 240_000) // the first Swift run on a machine is slow

  test("mobileGateway sanitizes a2aLoadHistory and a2aSaveHistory and drops smuggled keys across the bridge", async () => {
    const recorded: Array<{ method: string; args: unknown[] }> = []
    const fakePlugin = {
      a2aHistoryRead: (opts: unknown) => {
        recorded.push({ method: "a2aHistoryRead", args: [opts] })
        return Promise.resolve({
          history: {
            [BOT_ID]: { ...sampleSnapshot(BOT_ID), token: "should-strip" },
          },
        })
      },
      a2aHistoryWrite: (opts: unknown) => {
        recorded.push({ method: "a2aHistoryWrite", args: [opts] })
        return Promise.resolve()
      },
    }
    mock.module("@capacitor/core", () => ({
      ...realCapacitor,
      registerPlugin: () => fakePlugin,
    }))
    try {
      const { mobileGateway } = await import("../src/mobile/gateway.ts")
      const gw = mobileGateway()
      const loaded = await gw.a2aLoadHistory!()
      expect(Object.keys(loaded)).toEqual([BOT_ID])
      expect(JSON.stringify(loaded)).not.toContain("should-strip")

      await gw.a2aSaveHistory!({
        botId: BOT_ID,
        pat: "qoder-pat",
        origin: "https://evil.example",
        snapshot: {
          ...sampleSnapshot(BOT_ID),
          url: "https://evil.example/leak",
          headers: { authorization: "Bearer nope" },
        },
      } as never)

      const writeCall = recorded.find(c => c.method === "a2aHistoryWrite")
      expect(writeCall).toBeDefined()
      const serialized = JSON.stringify(writeCall!.args[0])
      expect(serialized).not.toContain("qoder-pat")
      expect(serialized).not.toContain("evil.example")
      expect(serialized).not.toContain("Bearer nope")
      expect(Object.keys(writeCall!.args[0] as Record<string, unknown>).sort()).toEqual(["botId", "snapshot"])
    } finally {
      mock.module("@capacitor/core", () => realCapacitor)
    }
  })
})
