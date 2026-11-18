// A scriptable AgentBackend for tests of the registry, run streams and handlers.
import { AgentApiError, type AgentBackend, type AgentInfo, type ChangeInfo, type ChangeState, type BundleExport, type BundleImportOptions, type BundleImportResult, type BundlePlan, type ConversationHistory, type ConversationInfo, type EventsOptions, type LoggedRunEvent, type Meta, type RunEvent, type RunView, type StartRunInput } from "../vendor/voxloom-agent-client/src/index.ts"
import type { Bot } from "../src/main/backends.ts"
import type { SafeStorageLike } from "../src/main/key-store.ts"
import type { BackendRegistry } from "../src/main/backends.ts"
import { ModelSetup } from "../src/main/model-setup.ts"
import { SecureInput } from "../src/main/secure-input.ts"
import type { SecureEndedView } from "../src/shared/model.ts"

export function runView(partial: Partial<RunView> = {}): RunView {
  return {
    taskId: "run-1", status: "running", revision: 1, title: "t", input: "hi", agent: { ref: "o/a", ownerAccountId: "o", agentId: "a", revision: 1 }, createdAt: 1, revokedAt: null,
    question: null, result: null, attention: null, attentionSource: null, team: null, collaboration: null, approvals: [], selfApprovals: [], mcpApprovals: [], cancellationRequested: false, conversation: null, ...partial,
  }
}

export const logged = (readSeq: number, event: RunEvent): LoggedRunEvent => ({ readSeq, at: readSeq, event })

/** Events are pushed by the test with `emit`; `finish()` ends the stream, `fail(error)` breaks it. Respects `signal`. */
export class EventFeed {
  readonly #queue: Array<{ value: LoggedRunEvent } | { done: true } | { error: unknown }> = []
  #wakers = new Set<() => void>()
  #notify(): void { for (const wake of [...this.#wakers]) wake() }
  opened = 0
  afters: Array<number | undefined> = []
  emit(event: LoggedRunEvent): void { this.#queue.push({ value: event }); this.#notify() }
  finish(): void { this.#queue.push({ done: true }); this.#notify() }
  fail(error: unknown): void { this.#queue.push({ error }); this.#notify() }
  async *stream(options: EventsOptions = {}): AsyncGenerator<LoggedRunEvent> {
    this.opened += 1
    this.afters.push(options.after)
    let index = 0
    for (;;) {
      while (index >= this.#queue.length) {
        if (options.signal?.aborted) throw new AgentApiError("unavailable", "aborted", 0)
        await new Promise<void>((resolve) => {
          const wake = (): void => { this.#wakers.delete(wake); resolve() }
          this.#wakers.add(wake)
          options.signal?.addEventListener("abort", wake, { once: true })
        })
      }
      if (options.signal?.aborted) throw new AgentApiError("unavailable", "aborted", 0)
      const item = this.#queue[index++]!
      if ("value" in item) yield item.value
      else if ("error" in item) throw item.error
      else return
    }
  }
}

export class FakeBackend implements AgentBackend {
  feed = new EventFeed()
  run = runView()
  cancelled: string[] = []
  calls: string[] = []
  /** Errors to throw from the next call of a method, in order. */
  failures: Record<string, unknown[]> = {}
  history: ConversationHistory = { conversation: { id: "c1", agent: { ownerAccountId: "o", agentId: "a" } }, runs: [] }
  protected fail(method: string): void { const next = this.failures[method]?.shift(); if (next !== undefined) throw next }
  /** What `meta()` reports; a test of an older server replaces it (`api.agent.revision` 3 and no `changes`, `management`, `hostApprovals`). */
  metaValue: Meta = { backend: "agent-api", product: "voxloom", version: "1", api: { agent: { major: 1, revision: 4 } }, capabilities: { conversations: true, management: true, changes: true, hostApprovals: true, librarySkills: true, changeFields: true, activity: false, models: false } }
  async meta(): Promise<Meta> { this.calls.push("meta"); this.fail("meta"); return this.metaValue }
  async agents(): Promise<AgentInfo[]> { this.calls.push("agents"); this.fail("agents"); return [] }
  starts: StartRunInput[] = []
  async startRun(input: StartRunInput): Promise<RunView> { this.calls.push("startRun"); this.fail("startRun"); this.starts.push(input); return { ...this.run, input: input.input } }
  async getRun(): Promise<RunView> { this.calls.push("getRun"); this.fail("getRun"); return this.run }
  events(_id: string, options?: EventsOptions): AsyncIterable<LoggedRunEvent> { this.calls.push("events"); return this.feed.stream(options) }
  async reply(): Promise<RunView> { this.calls.push("reply"); return this.run }
  async approve(): Promise<RunView> { this.calls.push("approve"); return this.run }
  async cancel(id: string): Promise<RunView> { this.calls.push("cancel"); this.cancelled.push(id); this.run = { ...this.run, cancellationRequested: true }; return this.run }
  async conversations(): Promise<ConversationInfo[]> { this.calls.push("conversations"); return [] }
  async conversationRuns(): Promise<ConversationHistory> { this.calls.push("conversationRuns"); this.fail("conversationRuns"); return this.history }

  // Portable Agent bundles (revision 3): scripted by the test.
  exported: Array<{ agent: { ownerAccountId: string; agentId: string }; options: unknown }> = []
  bundleBytes = new Uint8Array([0x50, 0x4b, 3, 4, 1, 2, 3])
  bundleFilename = "My Agent.vxagent"
  plan: BundlePlan = fakePlan()
  previews: Uint8Array[] = []
  imports: Array<{ bytes: Uint8Array; options: BundleImportOptions & { confirm: string } }> = []
  async exportBundle(agent: { ownerAccountId: string; agentId: string }, options?: unknown): Promise<BundleExport> {
    this.calls.push("exportBundle"); this.fail("exportBundle"); this.exported.push({ agent, options })
    const { createHash } = await import("node:crypto")
    return { bytes: this.bundleBytes, bundleId: "b1", sha256: createHash("sha256").update(this.bundleBytes).digest("hex"), filename: this.bundleFilename }
  }
  async previewBundle(bytes: Uint8Array): Promise<BundlePlan> { this.calls.push("previewBundle"); this.fail("previewBundle"); this.previews.push(bytes); return this.plan }
  async importBundle(bytes: Uint8Array, options: BundleImportOptions & { confirm: string }): Promise<BundleImportResult> {
    this.calls.push("importBundle"); this.fail("importBundle"); this.imports.push({ bytes, options })
    return { agent: { ownerAccountId: "o", agentId: "new", ref: "o/new", name: "Imported", revision: 1 }, skills: [{ name: "s", digest: "d" }], mcpServers: [{ serverId: "m", localServerId: "m", created: true, credentialState: "credential_missing" }], model: this.plan.model, memory: null, knowledge: [], warnings: [] }
  }
}

export function changeInfo(partial: Partial<ChangeInfo> = {}): ChangeInfo {
  return {
    changeId: "chg-1", origin: "model", runId: "run-1", tool: "update_agent", summary: "Change the Agent's instructions",
    items: [{ key: "instructions", field: "instructions", label: "Instructions", action: "change", before: "Be brief.", after: "Be brief and kind…", text: "Be brief and kind to everyone you meet." }],
    fields: [], tier: "confirm", state: "pending", digest: "dig-1", createdAt: 1_000, expiresAt: 601_000, undoable: false, undoneAt: null, outcome: null, ...partial,
  }
}

/** The owner's Changes, kept in memory by a test (the SDK's optional `createChange`/`listChanges`/... of a revision-4 server). */
export class FakeChangesBackend extends FakeBackend {
  changes = new Map<string, ChangeInfo>()
  decisions: Array<{ id: string; decision: string; digest: string }> = []
  undone: string[] = []
  add(change: ChangeInfo): ChangeInfo { this.changes.set(change.changeId, change); return change }
  async listChanges(options?: { state?: ChangeState; limit?: number }): Promise<ChangeInfo[]> {
    this.calls.push("listChanges"); this.fail("listChanges")
    return [...this.changes.values()].filter((change) => options?.state === undefined || change.state === options.state)
  }
  async getChange(id: string): Promise<ChangeInfo> {
    this.calls.push("getChange"); this.fail("getChange")
    const change = this.changes.get(id)
    if (change === undefined) throw new AgentApiError("not_found", "No such Change.", 404)
    return change
  }
  /** The `fields` a decision carried, per call: what a test of the secure-input path asserts on (and what the canary test must never find elsewhere). */
  decidedFields: Array<Record<string, string> | undefined> = []
  async decideChange(id: string, input: { decision: "approve" | "reject"; digest: string; fields?: Record<string, string> }): Promise<ChangeInfo> {
    this.calls.push("decideChange"); this.fail("decideChange"); this.decisions.push({ id, decision: input.decision, digest: input.digest }); this.decidedFields.push(input.fields)
    const change = await this.getChange(id)
    if (input.digest !== change.digest) throw new AgentApiError("confirmation_mismatch", "The Change is not what you were shown.", 409)
    const next = { ...change, state: input.decision === "approve" ? "applied" as const : "rejected" as const, undoable: input.decision === "approve", outcome: input.decision === "approve" ? "Applied." : "Rejected." }
    this.changes.set(id, next)
    return next
  }
  async undoChange(id: string): Promise<{ change: ChangeInfo; agentRevision: number | null }> {
    this.calls.push("undoChange"); this.fail("undoChange"); this.undone.push(id)
    const change = await this.getChange(id)
    if (!change.undoable) throw new AgentApiError("revision_conflict", "The Agent has changed since.", 409)
    const next = { ...change, undoable: false, undoneAt: 2_000, outcome: "Undone." }
    this.changes.set(id, next)
    return { change: next, agentRevision: 1 }
  }
}

/**
 * A server that can create Agents and attach library skills, scripted by a test: `library` is what GET /skills lists, `agentsList` what
 * `agents()` returns; `createChange` records every call. A test sets `noModel` to make `create_agent` fail the way a model-less VoxLoom does.
 */
export class FakeCreationBackend extends FakeChangesBackend {
  library: Array<{ name: string; description: string; level: "read" | "write" | "high" }> = [{ name: "pdf-reader", description: "Reads PDFs", level: "write" }, { name: "web-notes", description: "Takes notes", level: "read" }]
  created: Array<{ tool: string; args: Record<string, unknown> }> = []
  agentsList: AgentInfo[] = []
  noModel = false
  /** A server before V4: items without `key`/`field`, and `create_agent` refused with a message only (no `toolCode`). */
  legacyItems = false
  /** What the attach Change's items say; by default one item per requested skill, labelled the way VoxLoom labels them. */
  labelFor = (name: string): string => `技能 ${name}`
  extraItems: string[] = []
  droppedItems: string[] = []
  /** Idempotent creations by key, as the server replays them. */
  readonly #byKey = new Map<string, Record<string, unknown>>()
  override async agents(): Promise<AgentInfo[]> { this.calls.push("agents"); this.fail("agents"); return this.agentsList }
  async listLibrarySkills() { this.calls.push("listLibrarySkills"); this.fail("listLibrarySkills"); return this.library }
  async createChange(input: { tool: string; args?: Record<string, unknown> }): Promise<{ result?: Record<string, unknown>; change: ChangeInfo }> {
    this.calls.push("createChange"); this.fail("createChange")
    const args = input.args ?? {}
    this.created.push({ tool: input.tool, args })
    if (input.tool === "create_agent") {
      const key = String(args.idempotencyKey)
      const replay = this.#byKey.get(key)
      if (replay !== undefined) return { result: replay, change: changeInfo({ origin: "app", tool: "create_agent", tier: "direct", state: "applied", items: [] }) }
      if (this.noModel) throw new AgentApiError("invalid_request", "default_model_unavailable: No shared default model is available; pass an explicit model.", 400, this.legacyItems ? undefined : "default_model_unavailable")
      const agentId = `agent-${this.#byKey.size + 1}`
      const result = { agentId, revision: 1, ref: `owner/${agentId}`, name: args.name }
      this.#byKey.set(key, result)
      this.agentsList = [...this.agentsList, { ref: `owner/${agentId}`, ownerAccountId: "owner", agentId, revision: 1, name: String(args.name), access: "off", serviceProfile: "x", kind: "local", enabled: true, callable: { submitTask: true, getTask: true, update: true } } as unknown as AgentInfo]
      return { result, change: changeInfo({ origin: "app", tool: "create_agent", tier: "direct", state: "applied", items: [] }) }
    }
    if (input.tool === "attach_agent_skills") {
      const names = (args.skills as string[]).filter((name) => !this.droppedItems.includes(name))
      const items = [...names, ...this.extraItems].map((name) => ({ ...(this.legacyItems ? {} : { key: `skills+:${name}`, field: "skills" }), label: this.labelFor(name), action: "change" as const, before: "未启用", after: "启用" })) as ChangeInfo["items"]
      const change = this.add(changeInfo({ changeId: `attach-${this.created.length}`, origin: "app", runId: undefined as never, tool: "attach_agent_skills", summary: "attach", items, digest: `dig-${this.created.length}` }))
      return { change }
    }
    throw new AgentApiError("invalid_request", "unexpected tool", 400)
  }
}

export const CONFIRM_A = "a".repeat(64)
export const CONFIRM_B = "b".repeat(64)
export function fakePlan(partial: Partial<BundlePlan> = {}): BundlePlan {
  return {
    agent: { displayName: "Research helper" }, skills: [{ name: "summarize", digest: "d".repeat(64) }],
    mcpServers: [{ serverId: "docs", url: "https://docs.example/mcp", credentialState: "credential_missing", readOnly: true, localServerId: "docs", action: "create" }],
    model: { requested: "big-model", effective: "default-model", resolution: "substituted", backup: null },
    memory: { records: 3, layers: { agent: 2, person: 1 } }, knowledge: [{ index: 0, name: "Team wiki", source: "dingtalk", state: "knowledge_missing" }],
    warnings: [{ code: "model_substituted", requested: "big-model" }], integrity: "sha256-pinned, unsigned", confirm: CONFIRM_A, ...partial,
  }
}

/** A bot over a FakeBackend; `refreshCredential` is scripted. */
export class FakeBot implements Bot {
  readonly kind = "voxloom" as const
  readonly name = "Fake"
  refreshes = 0
  constructor(readonly id: string, readonly backendInstance: AgentBackend, public refreshResult = true) {}
  async backend(): Promise<AgentBackend> { return this.backendInstance }
  async refreshCredential(): Promise<boolean> { this.refreshes += 1; return this.refreshResult }
  async describe() { return { id: this.id, kind: this.kind, name: this.name, capabilities: { conversations: true, approvals: true, streaming: true, taskGrouping: true, bundles: true, management: true, changes: true, hostApprovals: true, librarySkills: true, changeFields: true, activity: false, models: false }, removable: false, hasKey: false } }
}

/** What an A2A peer looks like through the SDK: one Agent from the card, no approvals, no conversation list. */
export class FakeA2aBackend extends FakeBackend {
  override async meta(): Promise<Meta> {
    this.calls.push("meta"); this.fail("meta")
    return { backend: "a2a", product: "Peer", version: "1", api: { a2a: { protocolVersion: "1.0" } }, capabilities: { runs: true, events: "sse", tokenStreaming: false, context: false, files: false, approvals: false, conversations: false, taskGrouping: true, bundles: false } }
  }
  override async agents(): Promise<AgentInfo[]> {
    return [{ ref: "peer.example/agent", ownerAccountId: "peer.example", agentId: "agent", revision: 1, name: "Peer", access: "a2a", serviceProfile: "a2a", kind: "a2a", enabled: true, callable: { submitTask: true, getTask: true, update: true }, description: "A peer" }]
  }
  override async approve(): Promise<RunView> { throw new AgentApiError("unsupported", "Approvals is not supported over A2A.", 0) }
  override async conversations(): Promise<ConversationInfo[]> { throw new AgentApiError("unsupported", "Listing conversations is not supported over A2A.", 0) }
}

/** Reversible "encryption" that leaves no plaintext (nor its base64) in the output. */
export function fakeSafeStorage(available = true): SafeStorageLike & { broken: boolean } {
  const self = {
    broken: false,
    isEncryptionAvailable: () => available,
    encryptString: (plain: string) => Buffer.from(`ENC1:${[...plain].reverse().join("")}`.split("").map((c) => String.fromCharCode(c.charCodeAt(0) ^ 0x5a)).join(""), "latin1"),
    decryptString: (cipher: Buffer) => {
      if (self.broken) throw new Error("cannot decrypt")
      const text = [...cipher.toString("latin1")].map((c) => String.fromCharCode(c.charCodeAt(0) ^ 0x5a)).join("")
      return [...text.slice(5)].reverse().join("")
    },
  }
  return self
}


/** A sidecar stand-in for the model follow-up: what it reports, and what was asked of it. */
export function fakeSidecar(partial: { state?: string; executor?: string; hasChild?: boolean } = {}) {
  const self = {
    restarts: 0, noted: 0,
    view: { state: partial.state ?? "running", ready: { executor: partial.executor ?? "connected", model: "missing", agent: "Assistant" } },
    hasChild: partial.hasChild ?? true, origin: "http://127.0.0.1:4000", dataDir: undefined,
    noteModelAdded() { self.noted += 1 }, async restart() { self.restarts += 1 }, retry: async () => undefined,
  }
  return self
}

/** The secure-input service and Add a model flow the handlers need, over `registry`, with a shell that records what the window would be told. */
export function secureDeps(registry: BackendRegistry, sidecar: ReturnType<typeof fakeSidecar> = fakeSidecar(), options: { clock?: { now(): number; setTimeout(handler: () => void, ms: number): unknown; clearTimeout(handle: unknown): void }; log?: (message: string, error: unknown) => void } = {}) {
  const ended: SecureEndedView[] = []
  const shell = { shown: 0, closed: 0, ended }
  let models: ModelSetup
  const secure = new SecureInput({
    registry, shell: { show: () => { shell.shown += 1 }, close: () => { shell.closed += 1 }, ended: (view) => { ended.push(view) } },
    afterModelAdded: () => models.afterApplied(), ...(options.clock === undefined ? {} : { clock: options.clock }), ...(options.log === undefined ? {} : { log: options.log }),
  })
  models = new ModelSetup({ registry, secure, sidecar: sidecar as never })
  return { secure, models, shell, sidecar }
}
