// The secure-input window's service (design D4), Electron-free. One pending Change with owner-typed fields is "open" at a time; the
// window reads what it shows (host-written facts only) and submits the typed values once. The values live in the call's own arguments
// and nowhere else: they go to `decideChange(approve, digest, fields)` and are dropped. They are never put in settings, a log, an event,
// a reply or an error message (errors are rebuilt without them and scrubbed of them).
//
// Choice for a second request while one is open: it is REFUSED with `busy` and the open window is brought forward. A queue would let a
// secret prompt appear later, on its own, for a Change the user has forgotten; the refused Change stays in the inbox and can be opened
// again once the window is closed.
import { randomBytes } from "node:crypto"
import { AgentApiError, type ChangeInfo } from "../../vendor/voxloom-agent-client/src/index.ts"
import { isSafeFieldName, MAX_SECURE_FIELDS } from "../shared/ipc.ts"
import type { ChangeFieldView, ModelAddedView, SecureEndedView, SecureOpenOutcome, SecureRequestView, SecureSubmitOutcome } from "../shared/model.ts"
import { toChangeView, type ItemReading } from "./project.ts"
import type { BackendRegistry } from "./backends.ts"

const modelSetupFailures: Readonly<Record<string, string>> = {
  t_one_key_rejected: "T-One declined this API key. Check the key and try again.",
  t_one_discovery_failed: "Could not read the T-One model list. Check that the T-One gateway is reachable, then try again.",
  t_one_no_models: "T-One returned no chat models for this key. Check the key’s model access, then try again.",
  model_already_configured: "A default model or T-One is already configured. Review or edit providers in Models settings.",
}

/** What it was for: the Add a model Change gets its follow-up (refresh, restart); anything else is only decided. */
export type SecureKind = "add_model" | "other"

export interface SecureShell {
  /** Shows the window (creating it) and tells it to read its request; brings an open one forward. */
  show(): void
  /** Closes the window. */
  close(): void
  /** Tells the chat window how it ended. */
  ended(view: SecureEndedView): void
}

export interface SecureInputDeps {
  registry: BackendRegistry
  shell: SecureShell
  /** What to do after an Add a model Change applied; its answer is said in the chat window. */
  afterModelAdded(botId: string): Promise<ModelAddedView>
  clock?: { now(): number; setTimeout(handler: () => void, ms: number): unknown; clearTimeout(handle: unknown): void }
  /** Failures with a name only; never a value. */
  log?: (message: string, error: unknown) => void
}

const systemClock = { now: () => Date.now(), setTimeout: (handler: () => void, ms: number): unknown => { const handle = setTimeout(handler, ms); (handle as { unref?: () => void }).unref?.(); return handle }, clearTimeout: (handle: unknown): void => clearTimeout(handle as ReturnType<typeof setTimeout>) }

interface Open {
  requestId: string
  botId: string
  changeId: string
  digest: string
  kind: SecureKind
  reading: ItemReading
  fields: ChangeFieldView[]
  view: SecureRequestView
  expiresAt: number
  timer: unknown
  submitting: boolean
  qoder?: { validate(value: string): Promise<void>; store(value: string): void }
}

export const MESSAGES = {
  cancelled: "No key was entered. The Change is still waiting in Changes; open it there when you are ready.",
  expired: "This request expired before it was finished. Nothing was changed. Start again.",
  gone: "VoxLoom no longer has this Change (it expired, or VoxLoom restarted). Nothing was changed. Start again.",
  noRequest: "This window has no request open any more. Close it and start again from Flybots.",
  busy: "Another secure-input window is already open. Finish or cancel it first; this Change waits in Changes.",
  submitting: "The values are being sent. Wait a moment.",
  needsFields: (names: string[]) => `Fill in: ${names.join(", ")}.`,
  settled: (state: string) => `VoxLoom did not apply this Change (state: ${state}). Nothing was changed.`,
} as const

/** Replaces every occurrence of each secret in `text` (longest-first so substring secrets never leave fragments behind). */
export function scrub(text: string, values: Record<string, string>): string {
  const needles = new Set<string>()
  for (const value of Object.values(values)) {
    if (value.length > 0) needles.add(value)
    const trimmed = value.trim()
    if (trimmed !== "") needles.add(trimmed)
  }
  let out = text
  for (const needle of [...needles].sort((a, b) => b.length - a.length)) {
    out = out.split(needle).join("[redacted]")
  }
  return out
}

/** An error that is safe to show: an AgentApiError keeps its code and its (scrubbed) sentence; anything else becomes a generic one. */
function clean(error: unknown, values: Record<string, string>): AgentApiError {
  if (error instanceof AgentApiError) return new AgentApiError(error.code, scrub(error.message, values), error.status)
  return new AgentApiError("internal_error", "Something went wrong inside the app. Nothing was sent twice; you can try again.", 0)
}

const newRequestId = (): string => randomBytes(16).toString("hex")

export class SecureInput {
  readonly #deps: SecureInputDeps
  readonly #clock: NonNullable<SecureInputDeps["clock"]>
  #open: Open | null = null
  /** The request that ended without closing its window (settled, not applied): the window's Close button names it. */
  #finishedId: string | null = null
  #idle: Promise<void> = Promise.resolve()

  constructor(deps: SecureInputDeps) { this.#deps = deps; this.#clock = deps.clock ?? systemClock }

  /** The request the window should show, or null when none is open (answered, cancelled or expired). */
  view(): SecureRequestView | null {
    const open = this.#open
    if (open === null) return null
    if (this.#clock.now() >= open.expiresAt) { this.#finish(open, "expired", MESSAGES.expired, { close: true }); return null }
    return open.view
  }

  get isOpen(): boolean { return this.#open !== null }

  openQoder(region: "global" | "cn", validate: (value: string) => Promise<void>, store: (value: string) => void): SecureOpenOutcome {
    const requestId = newRequestId()
    const now = this.#clock.now()
    return this.open("flybots-qca", {
      changeId: `qca-pat-${region}`, origin: "app", tool: "connect_qoder", tier: "confirm", state: "pending", digest: requestId,
      summary: `Connect your Qoder ${region === "cn" ? "China" : "Global"} account to Flybots`,
      items: [], fields: [{ name: "pat", label: "Qoder personal access token (PAT)", secret: true }],
      createdAt: now, expiresAt: now + 600_000, undoable: false, undoneAt: null, outcome: null,
    }, "other", {}, { validate, store })
  }
  /** Resolves when the follow-up of the last applied request is done (tests; the app does not wait on it). */
  whenIdle(): Promise<void> { return this.#idle }

  /** Opens the window for a pending Change that has fields. `change` is the server's, fetched by the caller. */
  open(botId: string, change: ChangeInfo, kind: SecureKind, reading: ItemReading = {}, qoder?: Open["qoder"]): SecureOpenOutcome {
    const open = this.#open
    if (open !== null && this.#clock.now() < open.expiresAt) {
      this.#deps.shell.show()
      return open.changeId === change.changeId && open.botId === botId ? { status: "opened" } : { status: "busy", message: MESSAGES.busy }
    }
    if (open !== null) this.#finish(open, "expired", MESSAGES.expired, { close: false })
    if (change.state !== "pending") throw new AgentApiError("invalid_request", `This Change is ${change.state}; there is nothing to enter a value for.`, 0)
    if (this.#clock.now() >= change.expiresAt && change.expiresAt > 0) throw new AgentApiError("invalid_request", MESSAGES.expired, 0)
    const fields = fieldsOf(change)
    if (fields === null || fields.length === 0) throw new AgentApiError("invalid_request", "This Change does not ask for a value, or VoxLoom described its fields in a form this version cannot read. Update VoxLoom or ask the Agent to propose it again.", 0)
    const view = toChangeView(change, reading)
    const requestId = newRequestId()
    const expiresAt = change.expiresAt > 0 ? change.expiresAt : this.#clock.now() + 10 * 60_000
    const next: Open = {
      requestId, botId, changeId: change.changeId, digest: change.digest, kind, reading, fields,
      ...(qoder && { qoder }),
      view: { requestId, summary: view.summary, items: view.items, fields, expiresAt, ...(qoder && { purpose: "qoder_pat" }) }, expiresAt, timer: null, submitting: false,
    }
    next.timer = this.#clock.setTimeout(() => { if (this.#open === next) this.#finish(next, "expired", MESSAGES.expired, { close: true }) }, Math.max(0, expiresAt - this.#clock.now()))
    this.#open = next
    this.#deps.shell.show()
    return { status: "opened" }
  }

  /** The typed values, once. They are used for this one call and dropped when it returns, whatever it returns. */
  async submit(requestId: string, values: Record<string, string>): Promise<SecureSubmitOutcome> {
    const open = this.#open
    if (open === null || open.requestId !== requestId) throw new AgentApiError("not_found", MESSAGES.noRequest, 404)
    if (this.#clock.now() >= open.expiresAt) { this.#finish(open, "expired", MESSAGES.expired, { close: true }); return { status: "expired", message: MESSAGES.expired } }
    if (open.submitting) throw new AgentApiError("conversation_busy", MESSAGES.submitting, 0)
    const declared = open.fields.map((field) => field.name)
    const given = Object.keys(values)
    const missing = declared.filter((name) => !Object.hasOwn(values, name) || typeof values[name] !== "string" || values[name].trim() === "")
    const unknown = given.filter((name) => !declared.includes(name))
    // Names only, never a value.
    if (missing.length > 0) throw new AgentApiError("invalid_request", MESSAGES.needsFields(missing), 0)
    if (unknown.length > 0) throw new AgentApiError("invalid_request", `${unknown.slice(0, 3).join(", ")} is not asked for by this Change.`, 0)
    open.submitting = true
    if (open.qoder) {
      try {
        const pat = values.pat!.trim()
        await open.qoder.validate(pat)
        if (this.#open !== open || this.#clock.now() >= open.expiresAt) throw new AgentApiError("not_found", MESSAGES.noRequest, 404)
        open.qoder.store(pat)
        this.#finish(open, "applied", "Qoder account connected.", { close: true })
        return { status: "done" }
      } catch (error) { throw clean(error, values) }
      finally { open.submitting = false }
    }
    let decided: ChangeInfo
    try {
      decided = await this.#deps.registry.call(open.botId, async (backend) => {
        if (backend.decideChange === undefined) throw new AgentApiError("unsupported", "This bot cannot decide Changes.", 0)
        return await backend.decideChange(open.changeId, { decision: "approve", digest: open.digest, fields: values })
      })
    } catch (error) {
      open.submitting = false
      return await this.#failed(open, error, values)
    }
    open.submitting = false
    const state = decided.state
    if (state === "applied") {
      this.#finish(open, "applied", "Applied.", { close: true })
      return { status: "done" }
    }
    const code = decided.failure?.code
    const reason = code !== undefined && Object.hasOwn(modelSetupFailures, code) ? modelSetupFailures[code] : undefined
    const message = reason ?? (typeof decided.outcome === "string" && decided.outcome !== "" ? `${MESSAGES.settled(state)} VoxLoom says: ${decided.outcome}` : MESSAGES.settled(state))
    // Settled without being applied: nothing to retry. The window shows why and is closed by the user.
    this.#finish(open, "not_applied", message, { close: false })
    return { status: "not_applied", state: toChangeView(decided, open.reading).state, message }
  }

  /** The user cancelled in the window: nothing is sent; the Change stays pending in the inbox. */
  cancel(requestId: string): void {
    const open = this.#open
    if (open === null || open.requestId !== requestId) {
      // The window's own Close button after a request that settled without applying: nothing is pending, the window just goes.
      if (requestId === this.#finishedId) { this.#finishedId = null; this.#deps.shell.close() }
      return
    }
    this.#finish(open, "cancelled", MESSAGES.cancelled, { close: true })
  }

  /** The window was closed by the user (or the system) without answering. */
  windowClosed(): void {
    const open = this.#open
    if (open !== null) this.#finish(open, "cancelled", MESSAGES.cancelled, { close: false })
  }

  async #failed(open: Open, error: unknown, values: Record<string, string>): Promise<SecureSubmitOutcome> {
    const code = error instanceof AgentApiError ? error.code : null
    if (code === "confirmation_mismatch" || code === "revision_conflict") {
      // The Change moved on since the window opened: say what it is now. Nothing was applied; the typed values stay in the window.
      try {
        const current = await this.#deps.registry.call(open.botId, async (backend) => await backend.getChange!(open.changeId))
        if (current.state === "pending") {
          const next = fieldsOf(current)
          if (next === null || next.length === 0) throw new AgentApiError("invalid_request", "VoxLoom changed this Change so that it no longer asks for a value.", 0)
          const view = toChangeView(current, open.reading)
          open.digest = current.digest
          open.fields = next
          open.view = { requestId: open.requestId, summary: view.summary, items: view.items, fields: next, expiresAt: open.expiresAt }
          return { status: "changed", request: open.view }
        }
        const message = typeof current.outcome === "string" && current.outcome !== "" ? `${MESSAGES.settled(current.state)} VoxLoom says: ${current.outcome}` : MESSAGES.settled(current.state)
        this.#finish(open, "not_applied", message, { close: false })
        return { status: "not_applied", state: toChangeView(current, open.reading).state, message }
      } catch (inner) {
        if (inner instanceof AgentApiError && inner.code === "not_found") return this.#gone(open)
        throw clean(inner, values)
      }
    }
    if (code === "not_found") return this.#gone(open)
    this.#deps.log?.("secure submit failed", clean(error, values))
    throw clean(error, values)
  }

  #gone(open: Open): never {
    this.#finish(open, "not_applied", MESSAGES.gone, { close: false })
    throw new AgentApiError("not_found", MESSAGES.gone, 404)
  }

  #finish(open: Open, status: SecureEndedView["status"], message: string, options: { close: boolean }): void {
    if (this.#open !== open) return
    this.#open = null
    this.#finishedId = options.close ? null : open.requestId
    this.#clock.clearTimeout(open.timer)
    if (options.close) this.#deps.shell.close()
    const base = { botId: open.botId, changeId: open.changeId, status, message }
    if (status === "applied" && open.kind === "add_model") {
      this.#idle = (async () => {
        let model: ModelAddedView
        try { model = await this.#deps.afterModelAdded(open.botId) } catch (error) {
          this.#deps.log?.("model follow-up failed", error)
          model = { restart: "manual", message: "The model was added, but Flybots could not check VoxLoom afterwards. If an Agent still says it has no model, restart VoxLoom." }
        }
        this.#deps.shell.ended({ ...base, message: "The model was added.", model })
      })()
      return
    }
    this.#deps.shell.ended(base)
  }
}

/** The fields of a Change as the window needs them, or null when any is unreadable or exceeds the bound (never guessed or dropped). */
function fieldsOf(change: ChangeInfo): ChangeFieldView[] | null {
  const raw = (change as { fields?: unknown }).fields
  if (!Array.isArray(raw)) return []
  if (raw.length > MAX_SECURE_FIELDS) return null
  const out: ChangeFieldView[] = []
  const seen = new Set<string>()
  for (const entry of raw) {
    const field = (typeof entry === "object" && entry !== null ? entry : {}) as { name?: unknown; label?: unknown }
    if (typeof field.name !== "string" || !isSafeFieldName(field.name) || seen.has(field.name)) return null
    seen.add(field.name)
    out.push({ name: field.name, label: typeof field.label === "string" && field.label !== "" ? field.label.slice(0, 200) : field.name, secret: true })
  }
  return out
}
