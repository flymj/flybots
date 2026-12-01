// A scriptable AgentBackend for tests of the registry, run streams and handlers.
import { AgentApiError, type AgentBackend, type DreamDecisionInput, type DreamDecisionResult, type DreamReport, type GroupMemorySettings, type AgentRef, type CreateGroupInput, type GroupAuthor, type GroupEvent, type GroupEventsOptions, type GroupMember, type GroupRouting, type GroupStreamMessage, type GroupSummary, type GroupView, type PostGroupMessageInput, type UpdateGroupInput, type AgentInfo, type ChangeInfo, type ChangeState, type BundleExport, type BundleImportOptions, type BundleImportResult, type BundlePlan, type ConversationHistory, type ConversationInfo, type EventsOptions, type LoggedRunEvent, type Meta, type RunEvent, type RunView, type StartRunInput } from "../vendor/voxloom-agent-client/src/index.ts"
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
  /** The `placement` each decision carried, per call (`agentPlacement`). */
  decidedPlacements: Array<"here" | undefined> = []
  async decideChange(id: string, input: { decision: "approve" | "reject"; digest: string; fields?: Record<string, string>; placement?: "here" }): Promise<ChangeInfo> {
    this.calls.push("decideChange"); this.fail("decideChange"); this.decisions.push({ id, decision: input.decision, digest: input.digest }); this.decidedFields.push(input.fields); this.decidedPlacements.push(input.placement)
    const change = await this.getChange(id)
    if (input.digest !== change.digest) throw new AgentApiError("confirmation_mismatch", "The Change is not what you were shown.", 409)
    // The engine never creates a placed Agent on the engine it was proposed on unless the decision says `placement: "here"`.
    if (change.placement !== undefined && input.decision === "approve" && input.placement !== "here") throw new AgentApiError("placement_elsewhere", "This Agent was proposed for another machine.", 409)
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
export function secureDeps(registry: BackendRegistry, sidecar: ReturnType<typeof fakeSidecar> = fakeSidecar(), options: { clock?: { now(): number; setTimeout(handler: () => void, ms: number): unknown; clearTimeout(handle: unknown): void }; log?: (message: string, error: unknown) => void; files?: ConstructorParameters<typeof SecureInput>[0]["files"] } = {}) {
  const ended: SecureEndedView[] = []
  const shell = { shown: 0, closed: 0, ended }
  let models: ModelSetup
  const secure = new SecureInput({
    registry, shell: { show: () => { shell.shown += 1 }, close: () => { shell.closed += 1 }, ended: (view) => { ended.push(view) } },
    afterModelAdded: () => models.afterApplied(), ...(options.clock === undefined ? {} : { clock: options.clock }), ...(options.log === undefined ? {} : { log: options.log }),
    ...(options.files === undefined ? {} : { files: options.files }),
  })
  models = new ModelSetup({ registry, secure, sidecar: sidecar as never })
  return { secure, models, shell, sidecar }
}

// ---------------------------------------------------------------- group chat

/** A group id of the engine's shape (26 URL-safe characters). */
export const groupIdOf = (n: number): string => `G${String(n).padStart(25, "0")}`
export const OWNER = "acct-owner"

interface FakeGroup {
  id: string
  name: string
  routing: GroupRouting
  members: GroupMember[]
  events: GroupEvent[]
  readSeq: number
  deleted: boolean
  createdAt: number
}

/**
 * An engine with group chat, scripted by a test: groups live in memory, every action appends the events the real engine appends
 * (`group.created`, `member.joined`, `message.posted`, `turn.granted`, ...), `groupEvents` replays the log after the cursor and then waits
 * for what the test pushes (`reply`, `live`, `breakStream`). Not the engine: its routing is "an @handle in the text grants that Agent a turn".
 */
export class FakeGroupsBackend extends FakeBackend {
  groups = new Map<string, FakeGroup>()
  /** Agents the fake knows (ref -> name), by `ownerAccountId/agentId`; `kind` marks an imported A2A Agent. */
  agentRows: AgentInfo[] = []
  /** What the next stream open throws, in order (once each). */
  streamFailures: unknown[] = []
  /** Opened streams: the `after` of each, for resume assertions. */
  streamAfters: number[] = []
  posts: PostGroupMessageInput[] = []
  /** Turns parked for the owner (`parkTurn`), by group id; `runs` holds each one's run. */
  waits = new Map<string, Array<{ agent: AgentRef; grantSeq: number; runId: string; kind: "approval" | "input"; sinceSeq: number }>>()
  runs = new Map<string, RunView>()
  /** What the owner decided or answered through the run routes, in order. */
  decided: Array<{ runId: string; approvalId: string; expectedRevision: number; decision: string }> = []
  replied: Array<{ runId: string; expectedRevision: number; message: string }> = []
  /** The `settings.waiting.ownerTimeoutSeconds` of each group (default 1800). */
  waitSeconds = new Map<string, number>()
  /** Group memory (SDK 1.4.20): the pins and proposals of each group, its `settings.memory`, an Agent's per-group settings, the Dream report and what was asked. */
  pins = new Map<string, Array<{ pinId: string; text: string; addedSeq: number; confirmedBy: { kind: "human"; accountId: string } }>>()
  pinProposals = new Map<string, Array<{ pinId: string; text: string; proposer: { kind: "agent"; ownerAccountId: string; agentId: string }; sources: number[]; proposedSeq: number }>>()
  groupMemory = new Map<string, "may_be_learnt" | "stays_here">()
  memorySettings = new Map<string, { promote: "ask" | "auto" | "never"; onLeave: "purge" | "archive_30d"; lastPassAt: number }>()
  dream: DreamReport | null = null
  dreamDecisions: DreamDecisionInput[] = []
  shared: Array<{ agentId: string; candidateId: string; shareable: string | null }> = []
  forgotten: Array<{ agentId: string; groupId: string; alsoPromoted: boolean }> = []
  /** What `stopGroup` was asked, in order. */
  stops: string[] = []
  #n = 0
  #wakers = new Set<() => void>()
  #live: GroupStreamMessage[] = []
  #liveIndex = 0
  #break = false

  constructor() {
    super()
    this.metaValue = { ...this.metaValue, capabilities: { ...this.metaValue.capabilities, groups: true, accountEvents: true, groupMemory: true, groupOpenRouting: true, groupA2aMembers: true } }
    this.addAgent("a1", "Builder")
    this.addAgent("a2", "Reviewer")
  }

  addAgent(agentId: string, name: string, extra: Partial<AgentInfo> = {}): AgentInfo {
    const row = { ref: `${OWNER}/${agentId}`, ownerAccountId: OWNER, agentId, revision: 1, name, access: "owner", serviceProfile: "local", kind: "local", enabled: true, callable: { submitTask: true, getTask: true, update: true }, ...(extra.kind === "a2a" ? { a2aSummary: { host: "provider.example", auth: "bearer", pinned: true, allowPrivate: false, skills: [] } } : {}), ...extra } as AgentInfo
    this.agentRows.push(row)
    return row
  }
  override async agents(): Promise<AgentInfo[]> { this.calls.push("agents"); return this.agentRows }
  agentRef = (agentId: string): AgentRef => ({ ownerAccountId: OWNER, agentId })

  #wake(): void { for (const wake of [...this.#wakers]) wake() }
  #append(group: FakeGroup, author: GroupAuthor, type: GroupEvent["type"], body: unknown, eventId?: string): GroupEvent {
    const seq = group.events.length + 1
    const event = { groupId: group.id, seq, eventId: eventId ?? `ev-${group.id.slice(-4)}-${seq}-${++this.#n}`, author, at: 1_000 + seq, type, body } as unknown as GroupEvent
    group.events.push(event)
    this.#wake()
    return event
  }
  #view(group: FakeGroup): GroupView {
    const messages = group.events.filter((event) => event.type === "message.posted")
    const last = messages.at(-1)
    const granted = group.events.filter((event) => event.type === "turn.granted")
    const ended = new Set(group.events.flatMap((event) => (event.type === "turn.ended" && event.body.grantSeq !== null ? [event.body.grantSeq] : [])))
    return {
      groupId: group.id, name: group.name, routing: group.routing, memberCount: group.members.length, agentCount: group.members.filter((m) => m.ref.kind === "agent").length,
      headSeq: group.events.length, createdAt: group.createdAt, lastActivityAt: group.events.at(-1)?.at ?? group.createdAt,
      lastMessage: last === undefined ? null : { seq: last.seq, at: last.at, author: last.author, text: (last.body as { text: string }).text },
      readSeq: group.readSeq, unread: messages.filter((m) => m.seq > group.readSeq && m.author.kind !== "human").length,
      settings: { chain: { maxRuns: 12, maxRunsPerAgent: 3 }, waiting: { ownerTimeoutSeconds: this.waitSeconds.get(group.id) ?? 1800 }, home: null, history: "all", memory: this.groupMemory.get(group.id) ?? "may_be_learnt" },
      pins: this.pins.get(group.id) ?? [], pinProposals: this.pinProposals.get(group.id) ?? [], creator: { kind: "human", accountId: OWNER },
      waiting: (this.waits.get(group.id) ?? []).filter((wait) => !ended.has(wait.grantSeq)),
      members: group.members, activeTurns: granted.filter((g) => !ended.has(g.seq)).map((g) => ({ agent: (g.body as { agent: AgentRef }).agent, grantSeq: g.seq, chainId: "c", triggerSeq: 1 })),
      floor: granted.some((g) => !ended.has(g.seq)) ? "running" : "quiet",
    }
  }
  #group(id: string): FakeGroup {
    const group = this.groups.get(id)
    if (group === undefined || group.deleted) throw new AgentApiError("not_found", "Group not found.", 404)
    return group
  }
  #join(group: FakeGroup, agent: AgentRef): void {
    const info = this.agentRows.find((row) => row.agentId === agent.agentId && row.ownerAccountId === agent.ownerAccountId)
    if (info === undefined) throw new AgentApiError("not_found", "That Agent does not exist or is not available to you.", 404)
    if (info.ownerAccountId !== OWNER) throw new AgentApiError("not_granted", "Only its owner can add this Agent.", 403, "not_owner")
    // An imported A2A Agent (SDK 1.4.26): admitted for its importer when the engine has `groupA2aMembers`, with a card to call.
    if (info.kind === "a2a") {
      if (this.metaValue.capabilities.groupA2aMembers !== true) throw new AgentApiError("not_granted", "This engine cannot take an imported A2A Agent.", 403, "a2a_unsupported")
      if (!info.enabled) throw new AgentApiError("not_granted", "Agent disabled.", 403, "agent_disabled")
      if (info.callable.submitTask !== true) throw new AgentApiError("invalid_request", "The import has no card address to call.", 400, "a2a_card_missing")
    }
    if (group.members.some((m) => m.ref.kind === "agent" && m.ref.agentId === agent.agentId)) throw new AgentApiError("invalid_request", "Already a member.", 409)
    const handle = info.name
    const humanKnown = group.members.some((m) => m.ref.kind === "human")
    const member: GroupMember = { ref: { kind: "agent", ownerAccountId: agent.ownerAccountId, agentId: agent.agentId }, ...(info.kind === "a2a" ? { agentKind: "a2a" as const } : {}), handle, displayName: info.name, role: "member", via: [], own: false, joinedSeq: group.events.length + 1 }
    this.#append(group, { kind: "system" }, "member.joined", { member: member.ref, role: "member", handle, displayName: info.name, ownerOf: { kind: "human", accountId: OWNER }, own: false, ...(humanKnown ? {} : { ownerHandle: "You", ownerDisplayName: "You" }) })
    if (!humanKnown) group.members.unshift({ ref: { kind: "human", accountId: OWNER }, handle: "You", displayName: "You", role: "admin", via: [agent], own: false, joinedSeq: group.events.length })
    else group.members.find((m) => m.ref.kind === "human")!.via.push(agent)
    group.members.push(member)
  }

  async listGroups(): Promise<GroupSummary[]> { this.calls.push("listGroups"); this.fail("listGroups"); return [...this.groups.values()].filter((g) => !g.deleted).map((g) => this.#view(g)) }
  async getGroup(id: string): Promise<GroupView> { this.calls.push("getGroup"); this.fail("getGroup"); return this.#view(this.#group(id)) }
  async createGroup(input: CreateGroupInput): Promise<GroupView> {
    this.calls.push("createGroup"); this.fail("createGroup")
    const group: FakeGroup = { id: groupIdOf(this.groups.size + 1), name: input.name, routing: input.routing ?? { policy: input.agents.length === 1 ? "single" : "mention_only" }, members: [], events: [], readSeq: 0, deleted: false, createdAt: 1_000 }
    this.groups.set(group.id, group)
    this.#append(group, { kind: "human", accountId: OWNER }, "group.created", { name: group.name, routing: group.routing, settings: { chain: { maxRuns: 12, maxRunsPerAgent: 3 }, home: null, history: "all" }, creator: { kind: "human", accountId: OWNER } })
    for (const agent of input.agents) this.#join(group, agent)
    return this.#view(group)
  }
  async updateGroup(id: string, patch: UpdateGroupInput): Promise<GroupView> {
    this.calls.push("updateGroup"); this.fail("updateGroup")
    const group = this.#group(id)
    if (patch.name !== undefined) group.name = patch.name
    if (patch.settings?.memory !== undefined) this.groupMemory.set(id, patch.settings.memory)
    if (patch.routing !== undefined) group.routing = patch.routing
    const seconds = patch.settings?.waiting?.ownerTimeoutSeconds
    if (seconds !== undefined) {
      if (!Number.isSafeInteger(seconds) || seconds < 60 || seconds > 86_400) throw new AgentApiError("invalid_request", "settings.waiting.ownerTimeoutSeconds must be an integer from 60 to 86400.", 400)
      this.waitSeconds.set(id, seconds)
    }
    this.#append(group, { kind: "human", accountId: OWNER }, "settings.changed", { ...(patch.name === undefined ? {} : { name: patch.name }), ...(patch.routing === undefined ? {} : { routing: patch.routing }), ...(seconds === undefined ? {} : { settings: { waiting: { ownerTimeoutSeconds: seconds } } }) })
    return this.#view(group)
  }
  async deleteGroup(id: string): Promise<void> {
    this.calls.push("deleteGroup"); this.fail("deleteGroup")
    const group = this.#group(id)
    this.#append(group, { kind: "human", accountId: OWNER }, "group.deleted", { by: { kind: "human", accountId: OWNER } })
    group.deleted = true
  }
  async addGroupAgents(id: string, agents: AgentRef[]): Promise<GroupView> {
    this.calls.push("addGroupAgents"); this.fail("addGroupAgents")
    const group = this.#group(id)
    for (const agent of agents) this.#join(group, agent)
    return this.#view(group)
  }
  async removeGroupAgent(id: string, agent: AgentRef): Promise<GroupView> {
    this.calls.push("removeGroupAgent"); this.fail("removeGroupAgent")
    const group = this.#group(id)
    const index = group.members.findIndex((m) => m.ref.kind === "agent" && m.ref.agentId === agent.agentId)
    if (index < 0) throw new AgentApiError("not_found", "That Agent is not in the group.", 404)
    const [gone] = group.members.splice(index, 1)
    this.#append(group, { kind: "human", accountId: OWNER }, "member.removed", { member: gone!.ref, by: { kind: "human", accountId: OWNER }, cascade: [] })
    return this.#view(group)
  }
  async postGroupMessage(id: string, input: PostGroupMessageInput): Promise<{ event: GroupEvent; replayed: boolean }> {
    this.calls.push("postGroupMessage"); this.fail("postGroupMessage"); this.posts.push(input)
    const group = this.#group(id)
    const again = group.events.find((event) => event.eventId === input.eventId)
    if (again !== undefined) return { event: again, replayed: true }
    const agents = group.members.flatMap((m) => (m.ref.kind === "agent" ? [{ member: m, ref: m.ref }] : []))
    const mentioned = agents.filter(({ member, ref }) => input.text.includes(`@${member.handle}`) || (input.mentions ?? []).some((x) => x.agentId === ref.agentId))
    const event = this.#append(group, { kind: "human", accountId: OWNER }, "message.posted", { text: input.text, mentions: mentioned.map(({ ref }) => ({ ownerAccountId: ref.ownerAccountId, agentId: ref.agentId })), ...(input.replyTo === undefined ? {} : { replyTo: input.replyTo }) }, input.eventId)
    // `@all` (SDK 1.4.25): the engine reads the token from the text; every Agent gets a turn (reason `mention`), and the expansion is not in `mentions`.
    const everyone = /(^|[\s])@(all|everyone|所有人|全体成员)(?=$|[\s.,!?])/iu.test(input.text) && !agents.some(({ member }) => ["all", "everyone"].includes(member.handle.toLowerCase()))
    for (const { ref } of everyone ? agents : mentioned) this.#append(group, { kind: "system" }, "turn.granted", { agent: { ownerAccountId: ref.ownerAccountId, agentId: ref.agentId }, upToSeq: event.seq, chainId: "chain-1", triggerSeq: event.seq, reason: "mention" })
    // A free conversation: an unaddressed message gives the first Agent the floor (the next grants follow each end, which a test scripts with `endTurn`).
    if (!everyone && mentioned.length === 0 && group.routing.policy === "open" && agents[0] !== undefined) this.#append(group, { kind: "system" }, "turn.granted", { agent: { ownerAccountId: agents[0].ref.ownerAccountId, agentId: agents[0].ref.agentId }, upToSeq: event.seq, chainId: "chain-open", triggerSeq: event.seq, reason: "routing.open" })
    return { event, replayed: false }
  }
  /** Stop (SDK 1.4.25): logs `floor.stopped` and cancels every open turn, as the engine does; a quiet room writes nothing. */
  async stopGroup(id: string): Promise<{ stopped: boolean; seq: number | null; floor: "running" | "quiet"; pending?: true }> {
    this.calls.push("stopGroup"); this.fail("stopGroup"); this.stops.push(id)
    const group = this.#group(id)
    const open = this.#view(group).activeTurns
    if (open.length === 0) return { stopped: false, seq: null, floor: "quiet" }
    const stopped = this.#append(group, { kind: "human", accountId: OWNER }, "floor.stopped", { upToSeq: group.events.length })
    for (const turn of open) this.#append(group, { kind: "system" }, "turn.ended", { agent: turn.agent, grantSeq: turn.grantSeq, triggerSeq: turn.triggerSeq, outcome: "cancelled", reason: "stopped" })
    return { stopped: true, seq: stopped.seq, floor: "quiet" }
  }
  async readGroup(id: string, seq: number): Promise<{ readSeq: number; unread: number }> {
    this.calls.push("readGroup"); this.fail("readGroup")
    const group = this.#group(id)
    group.readSeq = Math.max(group.readSeq, Math.min(seq, group.events.length))
    return { readSeq: group.readSeq, unread: this.#view(group).unread }
  }

  /** An Agent proposes a pin: `pin.proposed` in the log and a proposal in the view. */
  proposePin(id: string, agentId: string, text: string, sources: number[] = [1]): string {
    const group = this.#group(id)
    const proposer = { kind: "agent" as const, ownerAccountId: OWNER, agentId }
    const pinId = `pin-${++this.#n}`
    const event = this.#append(group, proposer, "pin.proposed", { pinId, text, proposer, sources }, pinId)
    this.pinProposals.set(id, [...(this.pinProposals.get(id) ?? []), { pinId, text, proposer, sources, proposedSeq: event.seq }])
    return pinId
  }
  async decideGroupPin(id: string, pinId: string, decision: "confirm" | "reject"): Promise<{ pinId: string; state: "added" | "rejected" | "pending"; pin?: never }> {
    this.calls.push("decideGroupPin"); this.fail("decideGroupPin")
    const group = this.#group(id)
    const proposal = (this.pinProposals.get(id) ?? []).find((item) => item.pinId === pinId)
    if (proposal === undefined) throw new AgentApiError("not_found", "No such pin proposal.", 404, "pin_not_found")
    this.pinProposals.set(id, (this.pinProposals.get(id) ?? []).filter((item) => item.pinId !== pinId))
    const human = { kind: "human" as const, accountId: OWNER }
    if (decision === "reject") { this.#append(group, human, "pin.rejected", { pinId, rejectedBy: human }); return { pinId, state: "rejected" } }
    const event = this.#append(group, human, "pin.added", { pinId, text: proposal.text, confirmedBy: human })
    this.pins.set(id, [...(this.pins.get(id) ?? []), { pinId, text: proposal.text, addedSeq: event.seq, confirmedBy: human }])
    return { pinId, state: "added" }
  }
  async removeGroupPin(id: string, pinId: string): Promise<{ pinId: string; state: "removed" | "pending" }> {
    this.calls.push("removeGroupPin"); this.fail("removeGroupPin")
    const group = this.#group(id)
    const human = { kind: "human" as const, accountId: OWNER }
    if ((this.pins.get(id) ?? []).some((pin) => pin.pinId === pinId)) { this.#append(group, human, "pin.removed", { pinId, removedBy: human }); this.pins.set(id, (this.pins.get(id) ?? []).filter((pin) => pin.pinId !== pinId)) }
    return { pinId, state: "removed" }
  }
  async dreamReport(): Promise<DreamReport> { this.calls.push("dreamReport"); this.fail("dreamReport"); return this.dream ?? { night: null, groups: null } }
  async decideDream(_agent: AgentRef, input: DreamDecisionInput): Promise<DreamDecisionResult> {
    this.calls.push("decideDream"); this.fail("decideDream"); this.dreamDecisions.push(input)
    const results: DreamDecisionResult["results"] = []
    for (const decision of input.decisions) {
      const candidate = this.dream?.groups?.sections.flatMap((section) => section.candidates).find((item) => item.candidateId === decision.candidateId)
      if (candidate === undefined || candidate.state === "rejected" || candidate.state === "confirmed") { results.push({ ...decision, ok: false, error: "already_decided" } as never); continue }
      const state = decision.decision === "reject" ? "rejected" : candidate.state === "proposed" ? "probation" : "confirmed"
      candidate.state = state
      if (state !== "rejected") candidate.entryId = `entry-${candidate.candidateId}`
      results.push({ candidateId: decision.candidateId, decision: decision.decision, ok: true, state, entryId: candidate.entryId })
    }
    if (input.groupPolicy === "never") for (const section of this.dream?.groups?.sections ?? []) if (section.groupId === input.groupId) { section.promote = "never"; for (const candidate of section.candidates) if (candidate.state === "proposed") candidate.state = "rejected" }
    return { reportId: input.reportId, results, groups: [] }
  }
  async groupMemorySettings(agent: AgentRef, groupId: string): Promise<GroupMemorySettings> {
    this.calls.push("groupMemorySettings"); this.fail("groupMemorySettings")
    return { groupId, ...(this.memorySettings.get(`${agent.agentId}/${groupId}`) ?? { promote: "ask", onLeave: "archive_30d", lastPassAt: 0 }) }
  }
  async setGroupMemorySettings(agent: AgentRef, groupId: string, patch: Partial<Pick<GroupMemorySettings, "promote" | "onLeave">>): Promise<GroupMemorySettings> {
    this.calls.push("setGroupMemorySettings"); this.fail("setGroupMemorySettings")
    const next = { ...(await this.groupMemorySettings(agent, groupId)), ...patch }
    this.memorySettings.set(`${agent.agentId}/${groupId}`, { promote: next.promote, onLeave: next.onLeave, lastPassAt: next.lastPassAt })
    return next
  }
  async forgetGroupMemory(agent: AgentRef, groupId: string, alsoPromoted: boolean): Promise<{ notebook: boolean; candidates: number; promoted: number }> {
    this.calls.push("forgetGroupMemory"); this.fail("forgetGroupMemory"); this.forgotten.push({ agentId: agent.agentId, groupId, alsoPromoted })
    return { notebook: true, candidates: 2, promoted: alsoPromoted ? 1 : 0 }
  }
  async setMemoryShareable(agent: AgentRef, candidateId: string, shareable: string | null): Promise<{ candidateId: string; shareable: string | null }> {
    this.calls.push("setMemoryShareable"); this.fail("setMemoryShareable"); this.shared.push({ agentId: agent.agentId, candidateId, shareable })
    return { candidateId, shareable }
  }

  /** An Agent answers its granted turn: its message, then the turn's end. */
  agentSays(id: string, agentId: string, text: string): GroupEvent {
    const group = this.#group(id)
    const grant = [...group.events].reverse().find((event) => event.type === "turn.granted" && (event.body as { agent: AgentRef }).agent.agentId === agentId)!
    const agent = (grant.body as { agent: AgentRef }).agent
    const message = this.#append(group, { kind: "agent", ownerAccountId: agent.ownerAccountId, agentId }, "message.posted", { text, mentions: [] })
    this.#append(group, { kind: "system" }, "turn.ended", { agent, outcome: "replied", chainId: "chain-1", grantSeq: grant.seq, triggerSeq: grant.seq, messageSeq: message.seq })
    return message
  }
  /** A turn ends without a message. */
  endTurn(id: string, agentId: string, outcome: "silent" | "failed" | "unavailable" | "cancelled", reason?: string): void {
    const group = this.#group(id)
    const grant = [...group.events].reverse().find((event) => event.type === "turn.granted" && (event.body as { agent: AgentRef }).agent.agentId === agentId)!
    this.#append(group, { kind: "system" }, "turn.ended", { agent: (grant.body as { agent: AgentRef }).agent, outcome, chainId: "chain-1", grantSeq: grant.seq, triggerSeq: grant.seq, ...(reason === undefined ? {} : { reason }) })
  }
  /** The Agent's granted turn parks for its owner: `turn.waiting` in the log, and the run that decides it in the owner's `waiting` list. */
  parkTurn(id: string, agentId: string, kind: "approval" | "input", run: Partial<RunView> = {}): { runId: string; seq: number } {
    const group = this.#group(id)
    const grant = [...group.events].reverse().find((event) => event.type === "turn.granted" && (event.body as { agent: AgentRef }).agent.agentId === agentId)!
    const agent = (grant.body as { agent: AgentRef }).agent
    const runId = `run-wait-${++this.#n}`
    this.runs.set(runId, runView({ taskId: runId, status: kind === "approval" ? "waiting_for_approval" : "waiting_for_input", revision: 3, agent: { ref: `${agent.ownerAccountId}/${agent.agentId}`, ownerAccountId: agent.ownerAccountId, agentId: agent.agentId, revision: 1 }, ...run }))
    const event = this.#append(group, { kind: "system" }, "turn.waiting", { agent, chainId: "chain-1", grantSeq: grant.seq, kind })
    this.waits.set(id, [...(this.waits.get(id) ?? []), { agent, grantSeq: grant.seq, runId, kind, sinceSeq: event.seq }])
    return { runId, seq: event.seq }
  }
  /** The decided turn goes on: it is no longer in the owner's `waiting` list (the log shows nothing until `turn.ended`). */
  #resume(runId: string): void { for (const [group, list] of this.waits) this.waits.set(group, list.filter((wait) => wait.runId !== runId)) }
  override async getRun(id?: string): Promise<RunView> {
    this.calls.push("getRun"); this.fail("getRun")
    return (id === undefined ? undefined : this.runs.get(id)) ?? this.run
  }
  override async approve(id?: string, approvalId?: string, input?: { expectedRevision: number; decision: "approve" | "reject" }): Promise<RunView> {
    this.calls.push("approve"); this.fail("approve")
    const run = this.runs.get(id ?? "")
    if (run === undefined) return this.run
    if (input !== undefined && approvalId !== undefined) this.decided.push({ runId: id!, approvalId, expectedRevision: input.expectedRevision, decision: input.decision })
    const next = { ...run, status: "running", revision: run.revision + 1, approvals: [], selfApprovals: [], mcpApprovals: [] }
    this.runs.set(id!, next)
    this.#resume(id!)
    return next
  }
  override async reply(id?: string, input?: { expectedRevision: number; message: string }): Promise<RunView> {
    this.calls.push("reply"); this.fail("reply")
    const run = this.runs.get(id ?? "")
    if (run === undefined) return this.run
    if (input !== undefined) this.replied.push({ runId: id!, ...input })
    const next = { ...run, status: "running", revision: run.revision + 1, question: null }
    this.runs.set(id!, next)
    this.#resume(id!)
    return next
  }
  /** A live-only frame (typing, a streamed delta) to the open streams. */
  live(frame: GroupStreamMessage): void { this.#live.push(frame); this.#wake() }
  /** Ends every open stream with a transport error (the service then backs off and resumes). */
  breakStream(): void { this.#break = true; this.#wake() }

  async *groupEvents(id: string, options: GroupEventsOptions = {}): AsyncGenerator<GroupStreamMessage> {
    this.calls.push("groupEvents"); this.streamAfters.push(options.after ?? 0)
    const failure = this.streamFailures.shift()
    if (failure !== undefined) throw failure
    const group = this.#group(id)
    let cursor = options.after ?? 0
    if (cursor > group.events.length) throw new AgentApiError("not_found", "The resume position is ahead of this group's log.", 404)
    let liveAt = this.#live.length
    this.#break = false
    yield { type: "ready", groupId: id, seq: cursor }
    for (;;) {
      while (group.events.length > cursor) {
        const event = group.events[cursor]!
        cursor = event.seq
        yield event
        if (event.type === "group.deleted") return
      }
      while (this.#live.length > liveAt) yield this.#live[liveAt++]!
      if (options.signal?.aborted) throw new AgentApiError("unavailable", "aborted", 0)
      if (this.#break) { this.#break = false; throw new AgentApiError("unavailable", "the connection closed", 0) }
      await new Promise<void>((resolve) => {
        const wake = (): void => { this.#wakers.delete(wake); resolve() }
        this.#wakers.add(wake)
        options.signal?.addEventListener("abort", wake, { once: true })
        if (group.events.length > cursor || this.#live.length > liveAt || this.#break || options.signal?.aborted) wake()
      })
    }
  }
}
