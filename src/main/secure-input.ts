// The secure-input window's service (design D4), Electron-free. One pending Change with owner-typed fields is "open" at a time; the
// window reads what it shows (host-written facts only) and submits the typed values once. The values live in the call's own arguments
// and nowhere else: they go to `decideChange(approve, digest, fields)` and are dropped. They are never put in settings, a log, an event,
// a reply or an error message (errors are rebuilt without them and scrubbed of them).
//
// Choice for a second request while one is open: it is REFUSED with `busy` and the open window is brought forward. A queue would let a
// secret prompt appear later, on its own, for a Change the user has forgotten; the refused Change stays in the inbox and can be opened
// again once the window is closed.
//
// A field of kind `file` (a credential file, multi-line, up to 64 KiB) may also be filled from a file: the MAIN process opens the native
// dialog, reads at most 64 KiB, refuses anything that is not UTF-8 text, and holds the content in the pending request (this process's
// memory) under the same lifetime as typed values: it is dropped when the request ends (submit, cancel, expiry, window close, a settled
// Change). The page is told the file's base name and size only. A field has one source: typed text or the file, never both.
import { randomBytes } from "node:crypto"
import { AgentApiError, type ChangeInfo } from "../../vendor/voxloom-agent-client/src/index.ts"
import { FILE_VALUE_MAX_BYTES, isFileFieldName, isSafeFieldName, MAX_SECURE_FIELDS, utf8Bytes } from "../shared/ipc.ts"
import type { ChangeFieldView, LoadedFileView, ModelAddedView, SecureChooseFileOutcome, SecureEndedView, SecureOpenOutcome, SecureRequestView, SecureSubmitOutcome } from "../shared/model.ts"
import { KeyStoreError } from "./key-store.ts"
import type { ReadResult } from "./bundle-files.ts"
import { checkSecretFile, displayFileName, FILE_EMPTY, FILE_NOT_TEXT, FILE_TOO_LARGE, FILE_UNREADABLE } from "./secret-file.ts"
import { toChangeView, type ItemReading } from "./project.ts"
import type { BackendRegistry } from "./backends.ts"

const modelSetupFailures: Readonly<Record<string, string>> = {
  t_one_key_rejected: "T-One declined this API key. Check the key and try again.",
  t_one_discovery_failed: "Could not read the T-One model list. Check that the T-One gateway is reachable, then try again.",
  t_one_no_models: "T-One returned no chat models for this key. Check the key’s model access, then try again.",
  model_already_configured: "A default model or T-One is already configured. Review or edit providers in 设置 → 模型.",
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
  /** A native open dialog (over the secure window) and a bounded read, for `file` fields. Absent: no file can be chosen. */
  files?: { chooseOpenPath(): Promise<string | null>; read(path: string, maxBytes: number): ReadResult }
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
  /** A file dialog is open for this request. */
  choosing: boolean
  /** The content of `file` fields read by this process, by field name. Never leaves it except to `decideChange`. */
  files: Map<string, { name: string; content: string; bytes: number }>
  native?: NativeSecret
}

type NativeSecret =
  | { purpose: "qoder_pat"; validate(value: string): Promise<void>; store(value: string): void }
  | { purpose: "qca_connection"; submit(value: string, active: () => boolean): Promise<void> }
  | { purpose: "voice_key"; store(value: string): void }
  | { purpose: "account"; done: string; submit(values: Readonly<Record<string, string>>, active: () => boolean): Promise<void> }

const VOICE_KEY_UNSAVED = "这台电脑没有可用的安全存储，密钥没有保存。Linux 上需要先运行 GNOME Keyring 或 KWallet，再试一次。"
const nativeCancelled = "Secure entry closed. Reload the connections in Flybots to check their current state."

export const MESSAGES = {
  cancelled: "No key was entered. The Change is still waiting in 待确认; open it there when you are ready.",
  expired: "This request expired before it was finished. Nothing was changed. Start again.",
  gone: "VoxLoom no longer has this Change (it expired, or VoxLoom restarted). Nothing was changed. Start again.",
  noRequest: "This window has no request open any more. Close it and start again from Flybots.",
  busy: "Another secure-input window is already open. Finish or cancel it first; this Change waits in 待确认.",
  submitting: "The values are being sent. Wait a moment.",
  needsFields: (names: string[]) => `Fill in: ${names.join(", ")}.`,
  notAFileField: (name: string) => `${name} is not a file field of this Change.`,
  bothSources: (name: string) => `${name}: use either the pasted text or the chosen file, not both.`,
  noFileDialog: "This app cannot open a file dialog here. Paste the content into the box instead.",
  settled: (state: string) => `VoxLoom did not apply this Change (state: ${state}). Nothing was changed.`,
} as const

/** Replaces every occurrence of each secret in `text` (longest-first so substring secrets never leave fragments behind). */
export function scrub(text: string, values: Record<string, string>): string {
  const needles = new Set<string>()
  for (const value of Object.values(values)) {
    if (value.length > 0) needles.add(value)
    const trimmed = value.trim()
    if (trimmed !== "") needles.add(trimmed)
    // A multi-line value (a credential file) is also covered line by line: an error that quotes one line of it must not leak it.
    if (value.includes("\n")) for (const line of value.split(/\r?\n/u)) if (line.trim().length >= 8) needles.add(line.trim())
  }
  let out = text
  for (const needle of [...needles].sort((a, b) => b.length - a.length)) {
    out = out.split(needle).join("[redacted]")
  }
  return out
}

/** Everything secret about a request: what the page typed and what this process read from files. */
const secretsOf = (open: Open, values: Record<string, string>): Record<string, string> =>
  ({ ...values, ...Object.fromEntries([...open.files].map(([name, file]) => [`\u0000file:${name}`, file.content])) })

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
    return this.#viewOf(open)
  }

  /** The request as the window shows it: the file fields that hold a file are marked with the file's name and size, nothing more. */
  #viewOf(open: Open): SecureRequestView {
    if (open.files.size === 0) return open.view
    const loaded: Record<string, LoadedFileView> = {}
    for (const [name, file] of open.files) loaded[name] = { name: file.name, bytes: file.bytes }
    return { ...open.view, loaded }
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
    }, "other", {}, { purpose: "qoder_pat", validate, store })
  }
  openQcaConnection(botId: string, name: string, vaultLabel: string, region: "global" | "cn", submit: (value: string, active: () => boolean) => Promise<void>): SecureOpenOutcome {
    const now = this.#clock.now()
    return this.open(botId, {
      changeId: newRequestId(), origin: "app", tool: "add_vault_credential", tier: "confirm", state: "pending", digest: newRequestId(),
      summary: `Save ${name} in ${vaultLabel} (Qoder ${region === "cn" ? "China" : "Global"})`,
      items: [], fields: [{ name: "credential", label: "Credential value", secret: true }],
      createdAt: now, expiresAt: now + 600_000, undoable: false, undoneAt: null, outcome: null,
    }, "other", {}, { purpose: "qca_connection", submit })
  }

  /** A password of the person's own account (account.ts, account-host.ts). It is used once by `submit` and kept nowhere. */
  openPassword(input: { id: string; summary: string; done: string; fields: { name: string; label: string }[]; submit(values: Readonly<Record<string, string>>, active: () => boolean): Promise<void> }): SecureOpenOutcome {
    const now = this.#clock.now()
    return this.open("flybots-account", {
      changeId: input.id, origin: "app", tool: "account_password", tier: "confirm", state: "pending", digest: newRequestId(),
      summary: input.summary, items: [], fields: input.fields.map((field) => ({ ...field, secret: true as const })),
      createdAt: now, expiresAt: now + 600_000, undoable: false, undoneAt: null, outcome: null,
    }, "other", {}, { purpose: "account", done: input.done, submit: input.submit })
  }

  /** The key of a realtime voice provider (voice.ts): `store` keeps it in the system keyring. */
  openVoiceKey(input: { id: string; label: string; host: string; store(value: string): void }): SecureOpenOutcome {
    const now = this.#clock.now()
    return this.open("flybots-voice", {
      changeId: input.id, origin: "app", tool: "voice_provider_key", tier: "confirm", state: "pending", digest: newRequestId(),
      summary: `${input.label} 的 API 密钥。它只会发给 ${input.host}。`, items: [], fields: [{ name: "apiKey", label: "API 密钥", secret: true }],
      createdAt: now, expiresAt: now + 600_000, undoable: false, undoneAt: null, outcome: null,
    }, "other", {}, { purpose: "voice_key", store: input.store })
  }

  /** Resolves when the follow-up of the last applied request is done (tests; the app does not wait on it). */
  whenIdle(): Promise<void> { return this.#idle }

  /** Opens the window for a pending Change that has fields. `change` is the server's, fetched by the caller. */
  open(botId: string, change: ChangeInfo, kind: SecureKind, reading: ItemReading = {}, native?: NativeSecret): SecureOpenOutcome {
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
      ...(native && { native }),
      view: { requestId, summary: view.summary, items: view.items, fields, expiresAt, ...(native && { purpose: native.purpose }) }, expiresAt, timer: null, submitting: false, choosing: false, files: new Map(),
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
    if (open.choosing) throw new AgentApiError("conversation_busy", MESSAGES.submitting, 0)
    const declared = open.fields.map((field) => field.name)
    const given = Object.keys(values)
    const typed = (name: string): boolean => Object.hasOwn(values, name) && typeof values[name] === "string" && values[name].trim() !== ""
    const missing = declared.filter((name) => !typed(name) && !open.files.has(name))
    const unknown = given.filter((name) => !declared.includes(name))
    const both = declared.filter((name) => typed(name) && open.files.has(name))
    // Names only, never a value.
    if (missing.length > 0) throw new AgentApiError("invalid_request", MESSAGES.needsFields(missing), 0)
    if (unknown.length > 0) throw new AgentApiError("invalid_request", `${unknown.slice(0, 3).join(", ")} is not asked for by this Change.`, 0)
    if (both.length > 0) throw new AgentApiError("invalid_request", MESSAGES.bothSources(both[0]!), 0)
    for (const field of open.fields) {
      const value = values[field.name]
      if (value !== undefined && field.kind === "file" && (utf8Bytes(value) > FILE_VALUE_MAX_BYTES || value.includes("\0"))) throw new AgentApiError("invalid_request", `${field.name} must be text of at most ${FILE_VALUE_MAX_BYTES} bytes.`, 0)
    }
    // One value per field: typed text, or the content this process read from the chosen file. This object lives for this call only.
    const merged: Record<string, string> = { ...values }
    for (const [name, file] of open.files) merged[name] = file.content
    open.submitting = true
    if (open.native?.purpose === "qoder_pat") {
      try {
        const pat = values.pat!.trim()
        await open.native.validate(pat)
        if (this.#open !== open || this.#clock.now() >= open.expiresAt) throw new AgentApiError("not_found", MESSAGES.noRequest, 404)
        open.native.store(pat)
        this.#finish(open, "applied", "Qoder account connected.", { close: true })
        return { status: "done" }
      } catch (error) { throw clean(error, secretsOf(open, values)) }
      finally { open.submitting = false }
    }
    if (open.native?.purpose === "qca_connection") {
      try {
        await open.native.submit(values.credential!, () => this.#open === open && this.#clock.now() < open.expiresAt)
        if (this.#open === open) this.#finish(open, "applied", "Credential saved in the Qoder Vault. Access is unverified.", { close: true })
        return { status: "done" }
      } catch (error) { throw clean(error, secretsOf(open, values)) }
      finally { open.submitting = false }
    }
    if (open.native?.purpose === "voice_key") {
      try {
        open.native.store(values.apiKey!)
        this.#finish(open, "applied", "密钥已保存。", { close: true })
        return { status: "done" }
      } catch (error) { throw error instanceof KeyStoreError ? new AgentApiError("unavailable", VOICE_KEY_UNSAVED, 0) : clean(error, secretsOf(open, values)) }
      finally { open.submitting = false }
    }
    if (open.native?.purpose === "account") {
      try {
        await open.native.submit(values, () => this.#open === open && this.#clock.now() < open.expiresAt)
        if (this.#open === open) this.#finish(open, "applied", open.native.done, { close: true })
        return { status: "done" }
      } catch (error) { throw clean(error, secretsOf(open, values)) }
      finally { open.submitting = false }
    }
    let decided: ChangeInfo
    try {
      decided = await this.#deps.registry.call(open.botId, async (backend) => {
        if (backend.decideChange === undefined) throw new AgentApiError("unsupported", "This bot cannot decide Changes.", 0)
        return await backend.decideChange(open.changeId, { decision: "approve", digest: open.digest, fields: merged })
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
    this.#finish(open, "cancelled", cancelledText(open), { close: true })
  }

  /**
   * Opens the native file dialog for one `file` field and reads the chosen file HERE. Returns its name and size; the content stays in
   * this process. A file that is too large, binary or empty is refused and nothing is held. If the request ends while the dialog is
   * open, what was read is dropped.
   */
  async chooseFile(requestId: string, field: string): Promise<SecureChooseFileOutcome> {
    const open = this.#open
    if (open === null || open.requestId !== requestId) throw new AgentApiError("not_found", MESSAGES.noRequest, 404)
    if (this.#clock.now() >= open.expiresAt) { this.#finish(open, "expired", MESSAGES.expired, { close: true }); throw new AgentApiError("invalid_request", MESSAGES.expired, 0) }
    if (!open.fields.some((candidate) => candidate.name === field && candidate.kind === "file")) throw new AgentApiError("invalid_request", MESSAGES.notAFileField(field), 0)
    if (open.submitting || open.choosing) throw new AgentApiError("conversation_busy", MESSAGES.submitting, 0)
    const files = this.#deps.files
    if (files === undefined) throw new AgentApiError("unavailable", MESSAGES.noFileDialog, 0)
    open.choosing = true
    try {
      const path = await files.chooseOpenPath()
      if (path === null) return { status: "cancelled" }
      const read = files.read(path, FILE_VALUE_MAX_BYTES)
      if (this.#open !== open || this.#clock.now() >= open.expiresAt) throw new AgentApiError("not_found", MESSAGES.noRequest, 404)
      if (!read.ok) return read.reason === "too_large" ? { status: "too_large", message: FILE_TOO_LARGE } : { status: "unreadable", message: FILE_UNREADABLE }
      const checked = checkSecretFile(read.bytes)
      if (!checked.ok) return checked.reason === "too_large" ? { status: "too_large", message: FILE_TOO_LARGE } : { status: "not_text", message: checked.reason === "empty" ? FILE_EMPTY : FILE_NOT_TEXT }
      const name = displayFileName(path)
      open.files.set(field, { name, content: checked.content, bytes: checked.bytes })
      return { status: "loaded", name, bytes: checked.bytes }
    } finally { open.choosing = false }
  }

  /** The "Clear" button of a loaded file: the content is dropped. */
  clearFile(requestId: string, field: string): void {
    const open = this.#open
    if (open !== null && open.requestId === requestId && !open.submitting) open.files.delete(field)
  }

  /** The window was closed by the user (or the system) without answering. */
  windowClosed(): void {
    const open = this.#open
    if (open !== null) this.#finish(open, "cancelled", cancelledText(open), { close: false })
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
          // A file read for a field that is no longer a file field is dropped.
          for (const name of [...open.files.keys()]) if (!next.some((field) => field.name === name && field.kind === "file")) open.files.delete(name)
          open.view = { requestId: open.requestId, summary: view.summary, items: view.items, fields: next, expiresAt: open.expiresAt }
          return { status: "changed", request: this.#viewOf(open) }
        }
        const message = typeof current.outcome === "string" && current.outcome !== "" ? `${MESSAGES.settled(current.state)} VoxLoom says: ${current.outcome}` : MESSAGES.settled(current.state)
        this.#finish(open, "not_applied", message, { close: false })
        return { status: "not_applied", state: toChangeView(current, open.reading).state, message }
      } catch (inner) {
        if (inner instanceof AgentApiError && inner.code === "not_found") return this.#gone(open)
        throw clean(inner, secretsOf(open, values))
      }
    }
    if (code === "not_found") return this.#gone(open)
    this.#deps.log?.("secure submit failed", clean(error, secretsOf(open, values)))
    throw clean(error, secretsOf(open, values))
  }

  #gone(open: Open): never {
    this.#finish(open, "not_applied", MESSAGES.gone, { close: false })
    throw new AgentApiError("not_found", MESSAGES.gone, 404)
  }

  #finish(open: Open, status: SecureEndedView["status"], message: string, options: { close: boolean }): void {
    if (this.#open !== open) return
    this.#open = null
    open.files.clear()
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

const cancelledText = (open: Open): string => open.native?.purpose === "qca_connection" ? nativeCancelled : open.native?.purpose === "account" ? "已取消，没有输入密码。" : open.native?.purpose === "voice_key" ? "已取消，没有保存。" : MESSAGES.cancelled

/** The fields of a Change as the window needs them, or null when any is unreadable or exceeds the bound (never guessed or dropped). */
function fieldsOf(change: ChangeInfo): ChangeFieldView[] | null {
  const raw = (change as { fields?: unknown }).fields
  if (!Array.isArray(raw)) return []
  if (raw.length > MAX_SECURE_FIELDS) return null
  const out: ChangeFieldView[] = []
  const seen = new Set<string>()
  for (const entry of raw) {
    const field = (typeof entry === "object" && entry !== null ? entry : {}) as { name?: unknown; label?: unknown; kind?: unknown }
    if (typeof field.name !== "string" || !isSafeFieldName(field.name) || seen.has(field.name)) return null
    // A file field is named `file:<name>`; a kind this version does not know, or a file kind under another name, is unreadable (never guessed).
    if (field.kind !== undefined && field.kind !== "file") return null
    if ((field.kind === "file") !== isFileFieldName(field.name)) return null
    seen.add(field.name)
    out.push({ name: field.name, label: typeof field.label === "string" && field.label !== "" ? field.label.slice(0, 200) : field.name, secret: true, ...(field.kind === "file" ? { kind: "file" as const } : {}) })
  }
  return out
}
