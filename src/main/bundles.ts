// Moving an Agent between machines as one `.vxagent` file, from the chat window. Everything that touches a file or a
// dialog is injected (`BundleFiles`), so the rules are tested without Electron:
//  - export: the server builds the file, then a native save dialog picks where it goes. The page gets the file's name,
//    size and checksum, never its bytes or its path.
//  - import: a native open dialog picks the file; its bytes stay HERE under a one-use handle that expires, the page gets
//    the plan (what would be created, what will be missing) and sends back the handle and the plan's digest to confirm.
//    A plan that no longer matches (the installation changed) is re-previewed and shown again, never imported blindly.
import { createHash, randomBytes } from "node:crypto"
import { basename } from "node:path"
import { AgentApiError, supportsBundles, type AgentBackend, type BundleImportResult, type BundlePlan } from "../../vendor/voxloom-agent-client/src/index.ts"
import { BUNDLE_CONFIRM } from "../shared/ipc.ts"
import type { BundleConfirmOutcome, BundleExportOutcome, BundleImportView, BundlePlanView, BundlePreviewOutcome } from "../shared/model.ts"
import type { BundleExportPayload } from "../shared/ipc.ts"
import type { BackendRegistry } from "./backends.ts"
import { BUNDLE_MAX_BYTES, suggestedBundleName, type ReadResult } from "./bundle-files.ts"
import { systemClock, type Clock } from "./sidecar.ts"

/** What the service needs from the desktop: native dialogs and the file system. `exists` is the state at the moment the dialog closed (the dialog itself asked to overwrite). */
export interface BundleFiles {
  chooseSavePath(defaultName: string): Promise<{ path: string; exists: boolean } | null>
  chooseOpenPath(): Promise<string | null>
  read(path: string, maxBytes: number): ReadResult
  write(path: string, bytes: Uint8Array, options: { overwrite: boolean }): void
}

export const noBundleFiles: BundleFiles = {
  chooseSavePath: async () => { throw new AgentApiError("unavailable", "This app has no file dialogs here.", 0) },
  chooseOpenPath: async () => { throw new AgentApiError("unavailable", "This app has no file dialogs here.", 0) },
  read: () => ({ ok: false, reason: "unreadable" }),
  write: () => { throw new AgentApiError("unavailable", "This app has no file dialogs here.", 0) },
}

/** How long a chosen file waits in memory for the person to confirm. */
export const IMPORT_TTL_MS = 10 * 60 * 1000

export interface BundleServiceOptions {
  registry: BackendRegistry
  files: BundleFiles
  clock?: Clock
  ttlMs?: number
  maxBytes?: number
  /** A fresh unguessable handle (tests inject a counter). */
  newHandle?: () => string
}

interface Pending { handle: string; botId: string; bytes: Uint8Array; confirm: string; fileName: string; expiry: unknown }

const mib = (bytes: number): string => `${(bytes / (1024 * 1024)).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)} MB`
const clip = (value: unknown, max: number): string => (typeof value === "string" ? value : String(value ?? "")).slice(0, max)
const NO_BUNDLES = "This VoxLoom cannot move Agents as files (it needs Agent API revision 3). Update VoxLoom (voxloom update)."
const GONE = "This import is no longer pending: it was closed, or the file waited more than 10 minutes. Choose the file again."

export class BundleService {
  readonly #registry: BackendRegistry
  readonly #files: BundleFiles
  readonly #clock: Clock
  readonly #ttl: number
  readonly #max: number
  readonly #newHandle: () => string
  #pending: Pending | null = null

  constructor(options: BundleServiceOptions) {
    this.#registry = options.registry
    this.#files = options.files
    this.#clock = options.clock ?? systemClock
    this.#ttl = options.ttlMs ?? IMPORT_TTL_MS
    this.#max = options.maxBytes ?? BUNDLE_MAX_BYTES
    this.#newHandle = options.newHandle ?? (() => randomBytes(16).toString("hex"))
  }

  /** Whether a file is waiting for confirmation (tests, and the quit path). */
  get pendingHandle(): string | null { return this.#pending?.handle ?? null }

  async export(payload: BundleExportPayload): Promise<BundleExportOutcome> {
    const built = await this.#registry.call(payload.botId, async (backend) => {
      await requireBundles(backend)
      return await backend.exportBundle!({ ownerAccountId: payload.agent.ownerAccountId, agentId: payload.agent.agentId }, { memory: payload.memory, knowledge: payload.knowledge })
    })
    const sha256 = createHash("sha256").update(built.bytes).digest("hex")
    if (built.bytes.length === 0 || sha256 !== built.sha256) throw new AgentApiError("internal_error", "The file VoxLoom sent did not match its checksum, so nothing was saved. Try again.", 0)
    const choice = await this.#files.chooseSavePath(suggestedBundleName(built.filename))
    if (choice === null) return { saved: false }
    try { this.#files.write(choice.path, built.bytes, { overwrite: choice.exists }) } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new AgentApiError("invalid_request", "A file with that name appeared while saving, so nothing was overwritten. Export again and choose another name.", 0)
      throw new AgentApiError("unavailable", `The file could not be written${(error as NodeJS.ErrnoException).code === undefined ? "" : ` (${(error as NodeJS.ErrnoException).code})`}. Choose another folder.`, 0)
    }
    return { saved: true, fileName: basename(choice.path), size: built.bytes.length, sha256 }
  }

  async importPreview(botId: string): Promise<BundlePreviewOutcome> {
    const path = await this.#files.chooseOpenPath()
    if (path === null) return { status: "cancelled" }
    const read = this.#files.read(path, this.#max)
    if (!read.ok) {
      if (read.reason === "too_large") throw new AgentApiError("payload_too_large", `This file is ${mib(read.size)}; Agent bundles can be at most ${mib(this.#max)}.`, 0)
      throw new AgentApiError("invalid_request", read.reason === "not_a_file" ? "That is not a file." : "The file could not be read.", 0)
    }
    // A bundle is a zip: refuse anything else here, in words, before it is sent anywhere.
    if (read.bytes.length < 4 || read.bytes[0] !== 0x50 || read.bytes[1] !== 0x4b) throw new AgentApiError("invalid_request", "This is not an Agent bundle: it is not a .vxagent file.", 0)
    return await this.#preview(botId, read.bytes, basename(path))
  }

  async importConfirm(payload: { handle: string; confirm: string }): Promise<BundleConfirmOutcome> {
    const pending = this.#take(payload.handle)
    // The page echoes the digest of the plan it showed; one that is not the plan held here is not the plan the person saw.
    if (payload.confirm !== pending.confirm) return await this.#replan(pending)
    let imported: BundleImportResult
    try {
      imported = await this.#registry.call(pending.botId, async (backend) => await requireBundles(backend).then(() => backend.importBundle!(pending.bytes, { confirm: pending.confirm })))
    } catch (error) {
      if (error instanceof AgentApiError && error.code === "confirmation_mismatch") return await this.#replan(pending)
      throw error
    }
    return { status: "imported", result: toImportView(imported) }
  }

  /** The dialog was closed: drop the bytes. Unknown handles are ignored (idempotent). */
  cancel(handle: string): void { if (this.#pending?.handle === handle) this.#drop() }

  dispose(): void { this.#drop() }

  // ---------------------------------------------------------------- internals

  async #preview(botId: string, bytes: Uint8Array, fileName: string): Promise<Extract<BundlePreviewOutcome, { status: "ready" }>> {
    const plan = await this.#registry.call(botId, async (backend) => { await requireBundles(backend); return await backend.previewBundle!(bytes) })
    const view = toPlanView(plan)
    this.#drop()
    const handle = this.#newHandle()
    const expiry = this.#clock.setTimeout(() => { if (this.#pending?.handle === handle) this.#drop() }, this.#ttl)
    ;(expiry as { unref?: () => void } | null)?.unref?.()
    this.#pending = { handle, botId, bytes, confirm: view.confirm, fileName, expiry }
    return { status: "ready", handle, fileName, size: bytes.length, plan: view }
  }

  /** The plan the server computes now is not the one that was shown: preview the same bytes again under a new handle. */
  async #replan(pending: Pending): Promise<BundleConfirmOutcome> {
    const again = await this.#preview(pending.botId, pending.bytes, pending.fileName)
    return { status: "plan_changed", handle: again.handle, fileName: again.fileName, size: again.size, plan: again.plan }
  }

  /** One use: the handle is gone as soon as it is looked up, whatever happens next. */
  #take(handle: string): Pending {
    const pending = this.#pending
    if (pending === null || pending.handle !== handle) throw new AgentApiError("not_found", GONE, 0)
    this.#pending = null
    this.#clock.clearTimeout(pending.expiry)
    return pending
  }

  #drop(): void {
    const pending = this.#pending
    if (pending === null) return
    this.#pending = null
    this.#clock.clearTimeout(pending.expiry)
    pending.bytes = new Uint8Array(0) // release the file's bytes now rather than at the next collection
  }
}

async function requireBundles(backend: AgentBackend): Promise<void> {
  if (backend.exportBundle === undefined || backend.previewBundle === undefined || backend.importBundle === undefined || !supportsBundles(await backend.meta())) throw new AgentApiError("unsupported", NO_BUNDLES, 0)
}

// ---------------------------------------------------------------- projections

function warningsOf(items: unknown): Array<{ code: string; detail: string }> {
  if (!Array.isArray(items)) return []
  return items.slice(0, 50).flatMap((item) => {
    if (typeof item !== "object" || item === null || typeof (item as { code?: unknown }).code !== "string") return []
    const { code, ...rest } = item as Record<string, unknown>
    const detail = Object.entries(rest).slice(0, 8).map(([key, value]) => `${clip(key, 40)}=${clip(typeof value === "object" ? JSON.stringify(value) : value, 120)}`).join(" ")
    return [{ code: clip(code, 80), detail: detail.slice(0, 400) }]
  })
}

/** The plan as the page may see it: whitelisted fields, bounded text. A plan without a usable digest cannot be confirmed, so it is refused here. */
export function toPlanView(plan: BundlePlan): BundlePlanView {
  const confirm = (plan as { confirm?: unknown }).confirm
  if (typeof confirm !== "string" || !BUNDLE_CONFIRM.test(confirm)) throw new AgentApiError("internal_error", "VoxLoom answered with a plan this app does not understand. Update the app or VoxLoom.", 0)
  const list = <T>(value: unknown): T[] => (Array.isArray(value) ? (value.slice(0, 200) as T[]) : [])
  const model = plan.model ?? ({} as BundlePlan["model"])
  return {
    agentName: clip(plan.agent?.displayName, 200),
    skills: list<{ name: unknown }>(plan.skills).map((skill) => ({ name: clip(skill?.name, 120) })),
    mcpServers: list<BundlePlan["mcpServers"][number]>(plan.mcpServers).map((server) => ({
      serverId: clip(server?.serverId, 120), url: clip(server?.url, 300), readOnly: server?.readOnly === true,
      credentialState: server?.credentialState === "none" ? "none" : "credential_missing",
      action: server?.action === "reuse" || server?.action === "rename" ? server.action : "create", localServerId: clip(server?.localServerId, 120),
    })),
    model: { requested: clip(model.requested, 200), effective: clip(model.effective, 200), resolution: model.resolution === "same" || model.resolution === "override" ? model.resolution : "substituted", backup: model.backup === null || model.backup === undefined ? null : clip(model.backup, 200) },
    memory: plan.memory === null || plan.memory === undefined ? null : { records: Number(plan.memory.records) || 0, agent: Number(plan.memory.layers?.agent) || 0, person: Number(plan.memory.layers?.person) || 0 },
    knowledge: list<BundlePlan["knowledge"][number]>(plan.knowledge).map((base, at) => ({ index: Number.isSafeInteger(base?.index) ? base.index : at, name: clip(base?.name, 200), source: clip(base?.source, 300) })),
    warnings: warningsOf(plan.warnings),
    integrity: clip(plan.integrity, 200),
    confirm,
  }
}

export function toImportView(result: BundleImportResult): BundleImportView {
  const agent = result.agent
  const memory = result.memory
  return {
    agent: { ownerAccountId: clip(agent.ownerAccountId, 128), agentId: clip(agent.agentId, 128), ref: clip(agent.ref, 256), name: clip(agent.name, 200) },
    skills: Array.isArray(result.skills) ? result.skills.length : 0,
    mcpServersWithoutCredential: (Array.isArray(result.mcpServers) ? result.mcpServers : []).filter((server) => server.credentialState === "credential_missing").map((server) => clip(server.serverId, 120)).slice(0, 100),
    memory: memory === null || memory === undefined ? null : { state: memory.state, created: Number(memory.created) || 0, alreadyPresent: Number(memory.alreadyPresent) || 0, refused: Array.isArray(memory.refused) ? memory.refused.length : 0 },
    knowledgeToBind: Array.isArray(result.knowledge) ? result.knowledge.length : 0,
    warnings: warningsOf(result.warnings),
  }
}
