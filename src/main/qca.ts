import { QCA_SETTINGS_SKILL_ID, QCA_SETTINGS_SKILL_VERSION, type AgentSessionModelOverride } from "../shared/agent-settings.ts"
import { createHmac } from "node:crypto"
import { isDeepStrictEqual } from "node:util"
import { AgentApiError, openForwardSession, resumeForwardSession } from "../../vendor/voxloom-agent-client/src/index.ts"
import type { QcaCatalog, QcaRegion, QcaSetup } from "../shared/ipc.ts"
import type { QcaEnvironmentCreate, QcaEnvironmentView } from "../shared/qca-environment.ts"
import { qcaEnvironmentBody } from "./qca-environment.ts"
import { QCA_CLIENT_GUIDANCE } from "../shared/qca-client-guidance.ts"
import { QCA_COLLABORATION_TOOLS } from "../shared/qca-collaboration-tools.ts"
import { isQcaCard, qcaCardIdentity } from "../shared/agent-url.ts"
import type { BotKeyStore } from "./key-store.ts"
import type { BotRecord } from "./settings.ts"
import type { BotsService } from "./a2a-bots.ts"
import { qcaConnectionApi } from "./qca-connections.ts"
import type { QcaSkillFile } from "./qca-marketplace-package.ts"
import { forwardAgentSettings } from "./qca-settings-api.ts"

type Env = Readonly<Record<string, string | undefined>>
const invalid = (message: string) => new AgentApiError("invalid_request", message, 0)
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid("Qoder returned an unreadable response. Reload to try again.")
  return value as Record<string, unknown>
}

function schemaShape(value: unknown): unknown {
  if (Array.isArray(value)) return value.every(item => typeof item === "string") ? [...value].sort() : value.map(schemaShape)
  if (value === null || typeof value !== "object") return value
  return Object.fromEntries(Object.entries(value)
    .filter(([key]) => !["description", "title", "$comment", "examples"].includes(key))
    .map(([key, entry]) => [key, schemaShape(entry)]))
}

function hasCollaborationTools(tools: unknown): boolean {
  if (!Array.isArray(tools)) return false
  return QCA_COLLABORATION_TOOLS.every(tool => {
    if (tool.type !== "custom") return true
    const matches = tools.filter(actual => actual?.type === "custom" && actual.name === tool.name)
    return matches.length === 1 && isDeepStrictEqual(schemaShape(matches[0].input_schema), schemaShape(tool.input_schema))
  })
}

export function qcaOrigin(region: QcaRegion): string {
  return region === "cn" ? "https://api.qoder.com.cn" : "https://api.qoder.com"
}

export function qcaCardAddress(origin: string, templateId: string, identityId: string): string {
  return `${origin}/api/v1/forward/templates/${templateId}/a2a/agent-card.json?identity_id=${identityId}`
}

export function qcaProfile(env: Env, keys: BotKeyStore | undefined, bots: readonly BotRecord[], choice?: QcaRegion, options?: QcaApiOptions) {
  const endpoint = env.VOXLOOM_QCA_ENDPOINT?.trim().replace(/\/+$/u, "") || "https://api.qoder.com/api/v1/cloud"
  const match = /^(https:\/\/api\.qoder\.com(?:\.cn)?)(?:\/api\/v1\/(?:cloud|forward))?$/u.exec(endpoint)
  if (!match) throw invalid("Set VOXLOOM_QCA_ENDPOINT to the official Qoder global or China gateway for your token and restart Flybots.")
  const envRegion = match[1]!.endsWith(".cn") ? "cn" : "global"
  const region = choice ?? (!env.VOXLOOM_QCA_ENDPOINT && !env.VOXLOOM_QCA_PAT && keys?.has("qoder-account-cn") && !keys.has("qoder-account-global") ? "cn" : envRegion)
  const origin = qcaOrigin(region)
  const slot = "qoder-account-" + region
  const connection = (pat: string) => qcaApi(origin, pat, options)
  function current() {
    let key = keys?.get(slot) ?? (envRegion === region ? env.VOXLOOM_QCA_PAT?.trim() : undefined)
    if (!key && keys) {
      const legacy = new Set<string>()
      for (const bot of bots) {
        const url = new URL(bot.agentUrl)
        if (isQcaCard(url) && url.origin === origin) {
          const saved = keys.get(bot.id)
          if (saved) legacy.add(saved)
        }
      }
      if (legacy.size === 1) key = [...legacy][0]
    }
    if (!key) throw new AgentApiError("qca_credential_required", "Connect your Qoder account using the secure token window.", 0)
    return connection(key)
  }
  return { region, slot, current, connection }
}

export interface QcaApiOptions {
  /** Injected wait for the bounded 503 Retry-After loop (tests). */
  sleep?: (ms: number) => Promise<void>
  /** Connect-phase deadline for opening the SSE tail (tests); the established stream itself has no timeout. */
  connectTimeoutMs?: number | undefined
  /** Per-request HTTP timeout for Forward JSON/multipart calls (tests). */
  requestTimeoutMs?: number | undefined
}

const defaultSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

export function qcaApi(origin: string, key: string, options: QcaApiOptions = {}) {
  if (origin !== "https://api.qoder.com" && origin !== "https://api.qoder.com.cn") throw invalid("Choose an official Qoder region.")
  const base = origin + "/api/v1/forward"
  const sleep = options.sleep ?? defaultSleep
  /**
   * Maps a refused response to this app's words, following the documented Forward
   * error envelope `{type:"error",error:{type,code?,message}}`. A 409 without an
   * error code is the documented "a Turn is already running" conflict; a stream
   * cursor that expired is its own recoverable case, never a deleted session.
   */
  async function failureOf(response: Response): Promise<AgentApiError> {
    const body = await response.json().catch(() => undefined) as { error?: { code?: unknown; message?: unknown } } | undefined
    const code = typeof body?.error?.code === "string" ? body.error.code : undefined
    const message = typeof body?.error?.message === "string" && body.error.message.trim() !== "" ? body.error.message : undefined
    const status = response.status
    if (status === 401) return new AgentApiError("qca_credential_required", "Qoder refused the token. Reconnect your Qoder account using the secure token window.", 401)
    if (status === 503) return new AgentApiError("qca_busy", "Qoder is still preparing this session and did not accept the request in time. Wait a moment, then try again.", 503)
    if (status === 409) {
      if (code === "identity_disabled") return new AgentApiError("identity_disabled", "This Qoder identity is disabled. Enable it in Qoder, or choose another identity.", 409)
      if (code === "session_archived") return new AgentApiError("session_archived", "This session is archived. Start a new session to continue.", 409)
      if (code === undefined) return new AgentApiError("turn_active", "Qoder is still working on the previous message. Wait for it to finish or cancel the turn, then send again.", 409)
      return new AgentApiError("conflict", message ?? "Qoder refused this because the session moved on. Refresh it and try again.", 409)
    }
    if (status === 404 && code === "event_cursor_not_found") return new AgentApiError("event_cursor_not_found", "The stream position expired. Flybots rebuilds the conversation from history and reconnects.", 404)
    if (status === 400 && code === "invalid_event_cursor") return new AgentApiError("invalid_event_cursor", "The event cursor is not valid. Flybots rebuilds the conversation from history.", 400)
    if (status === 404) return new AgentApiError("not_found", message ?? "Qoder no longer has this session or template. Refresh the list.", 404)
    if (status === 403) return new AgentApiError("not_granted", message ?? "Qoder denied access. Check the token's region and the template's access, then reload.", 403)
    return new AgentApiError("unavailable", `Qoder returned HTTP ${status}. Check the selected region, token access and template name, then reload.`, status)
  }
  /** Retry-After is seconds; the documented busy answer asks for one second. Bounded so a stuck server cannot hold a send forever. */
  function retryAfterMs(response: Response): number {
    const seconds = Number(response.headers.get("retry-after"))
    return Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds, 30) * 1000 : 1000
  }
  async function request(path: string, init?: { body?: unknown; submission: string; beforeSend?: (() => void) | undefined }, settings = false, retryBusy = true) {
    const multipart = init?.body instanceof FormData
    // A 503 (session materialization busy) is retried with the SAME body and the
    // SAME idempotency key — an uncertain retry never mints a new key.
    for (let attempt = 0; ; attempt++) {
      init?.beforeSend?.()
      const response = await fetch(base + path, {
        method: init ? "POST" : "GET", redirect: "error", signal: AbortSignal.timeout(options.requestTimeoutMs ?? 35000),
        headers: {
          authorization: `Bearer ${key}`,
          ...(init && { "idempotency-key": "flybots-" + init.submission }),
          ...(!multipart && init?.body !== undefined && { "content-type": "application/json" }),
        },
        ...(init?.body !== undefined && { body: multipart ? init.body as FormData : JSON.stringify(init.body) }),
      }).catch(() => { throw new AgentApiError("unavailable", settings && init
        ? "Qoder did not confirm the change. Reload settings to check whether it was applied before trying again."
        : "Qoder did not respond. Check the network, then retry.", 0) })
      if (response.ok) {
        const body: unknown = await response.json().catch(() => undefined)
        if (settings && init && (!body || typeof body !== "object" || Array.isArray(body))) {
          throw new AgentApiError("unavailable", "Qoder returned an unreadable confirmation. Reload settings to confirm whether the change was applied.", 0)
        }
        return object(body)
      }
      if (retryBusy && response.status === 503 && attempt < 2) { await sleep(retryAfterMs(response)); continue }
      if (settings) {
        const status = response.status
        if (status === 401) throw new AgentApiError("qca_credential_required", "Qoder refused the token. Reconnect your Qoder account using the secure token window.", status)
        if (status === 403) throw new AgentApiError("not_granted", "Qoder denied access to these settings. Check access in Qoder and reload.", status)
        if (status === 404) throw new AgentApiError("not_found", "Qoder could not find this configuration or resource. Check it in Qoder and reload.", status)
        if (status === 409 || status === 412) throw new AgentApiError("conflict", "Qoder reported a settings conflict. Reload the current settings before selecting your change again.", status)
        throw new AgentApiError("unavailable", `Qoder returned HTTP ${status}. Review these settings in Qoder and reload before trying again.`, status)
      }
      throw await failureOf(response)
    }
  }
  const settingsRequest = (path: string, init?: { body?: unknown; submission: string }) => request(path, init, true)
  const settings = forwardAgentSettings(settingsRequest)
  async function createMarketplaceSkill(target: { identityId: string; templateId: string }, files: readonly QcaSkillFile[], submission: string) {
    // The Identity-scoped list accepts a PAT for this selected Identity. A SAT
    // is refused when the explicit ownership parameter is present.
    const before = await settings.readMarketplaceSkills(target, [])
    if (!before.skills.action.available) throw invalid(before.skills.action.reason)
    const body = new FormData()
    body.set("type", "custom")
    for (const file of files) body.append("files", new Blob([new Uint8Array(file.bytes)]), file.path)
    const query = new URLSearchParams({ identity_id: target.identityId })
    const receipt = await settingsRequest("/skills?" + query, { body, submission }).catch(error => {
      if (error instanceof AgentApiError && error.status === 403) {
        throw new AgentApiError("not_granted", "Qoder denied uploads to this Identity. Ask the Identity administrator to import the Skill and configure its mapping.", 403)
      }
      throw error
    })
    if (receipt.identity_id !== target.identityId || receipt.source !== "custom"
      || typeof receipt.id !== "string" || !QCA_SETTINGS_SKILL_ID.test(receipt.id)
      || typeof receipt.latest_version !== "string" || !QCA_SETTINGS_SKILL_VERSION.test(receipt.latest_version)) {
      throw new AgentApiError("unavailable", "Qoder did not confirm an imported Skill for this Identity. Check the Qoder library before retrying.", 0)
    }
    const native = { id: receipt.id, version: receipt.latest_version }
    const observed = await settings.readMarketplaceSkills(target, [native])
    if (!observed.available.some(pair => pair.id === native.id && pair.version === native.version)) {
      throw new AgentApiError("unavailable", "Qoder accepted the Skill import but has not listed that version yet. Refresh and retry the same import.", 0)
    }
    return native
  }
  async function list(resource: keyof QcaCatalog, settingsRead = false): Promise<QcaCatalog["templates"]> {
    const rows: QcaCatalog["templates"] = []
    const cursors = new Set<string>()
    let cursor = ""
    for (;;) {
      const page = await request("/" + resource + "?limit=100" + (cursor ? "&after_id=" + encodeURIComponent(cursor) : ""), undefined, settingsRead)
      if (!Array.isArray(page?.data)) throw invalid("Qoder returned an unreadable catalog. Reload to try again.")
      for (const row of page.data) {
        if (typeof row?.id !== "string" || typeof row.name !== "string" || row.enabled === false || row.archived_at || (resource === "templates" && row.a2a?.enabled !== true)) continue
        const advertised = row.a2a?.description
        const description = typeof advertised === "string" ? advertised : row.description
        rows.push({
          id: row.id,
          name: row.name,
          ...(resource === "templates" && typeof description === "string" && description.trim()
            ? { description: description.trim().slice(0, 2048) } : {}),
        })
      }
      if (!page.has_more) return rows
      if (typeof page.last_id !== "string" || !page.last_id || cursors.has(page.last_id) ||
        (settingsRead && (cursors.size >= 19 || page.last_id.length > 256))) {
        throw invalid("Qoder returned an incomplete catalog. Reload to try again.")
      }
      cursor = page.last_id
      cursors.add(cursor)
    }
  }
  async function catalog(): Promise<QcaCatalog> {
    const [templates, identities, environments] = await Promise.all([list("templates"), list("identities"), list("environments")])
    return { templates, identities, environments }
  }
  const connectionIdentities = () => list("identities", true)
  async function setup(input: QcaSetup, bots: Pick<BotsService, "keyStorageAvailable" | "connectQca">) {
    if (!bots.keyStorageAvailable()) throw invalid("Unlock the system keyring and try again so Flybots can save this connection.")
    const choices = await catalog()
    if (!choices.identities.some(row => row.id === input.identity)) throw invalid("The Qoder identity is unavailable. Reload and choose an enabled identity.")
    let selected
    if ("template" in input) {
      selected = choices.templates.find(row => row.id === input.template)
      if (!selected) throw invalid("The template is unavailable. Enable A2A for it in Qoder and reload.")
    } else {
      if (!choices.environments.some(row => row.id === input.environment)) throw invalid("The Qoder environment is unavailable. Reload and choose an environment.")
      selected = await request("/templates", { submission: input.submission, body: {
        name: input.name, environment_id: input.environment, model: "auto", system: QCA_CLIENT_GUIDANCE,
        ...(input.managedQca ? { tools: QCA_COLLABORATION_TOOLS } : {}),
        a2a: {
          enabled: true,
          ...(input.purpose ? {
            description: input.purpose,
            skills: [{ id: "primary", name: input.name, description: input.purpose, ...(input.example ? { examples: [input.example] } : {}) }],
          } : {}),
        },
      } })
    }
    if (typeof selected.id !== "string" || !TEMPLATE_ID.test(selected.id) || !/^idn_[\w-]{1,128}$/u.test(input.identity)) throw invalid("Qoder did not return a valid template and identity. Reload the list before retrying.")
    const template = await request("/templates/" + selected.id)
    if (template.id !== selected.id) throw invalid("Qoder returned a different template. Refresh the catalog and choose the intended assistant.")
    if (typeof template.name !== "string" || !template.name.trim() || (template.status !== undefined && template.status !== "active") || template.enabled === false || template.archived_at || (template.a2a as { enabled?: unknown } | null)?.enabled !== true) {
      throw invalid("The selected Qoder template no longer has an active A2A card. Enable it in Qoder and refresh the list.")
    }
    return bots.connectQca({
      name: template.name.trim().slice(0, 80), agentUrl: qcaCardAddress(origin, selected.id, input.identity), key,
      enroll: input.managedQca === true, privateTools: hasCollaborationTools(template.tools),
    })
  }
  // A2A context IDs are opaque. Bind callbacks only to a Forward session we
  // created for this identity and template, never to an account-wide event list.
  function sessionAddress(cardAddress: string) {
    const card = new URL(cardAddress)
    const identity = qcaCardIdentity(card)
    if (!identity || card.origin !== origin) throw invalid("Choose a Qoder assistant in the current region.")
    return { identity: identity.identityId, template: identity.templateId }
  }
  function openSession(cardAddress: string, submission: string) {
    const { identity, template } = sessionAddress(cardAddress)
    return openForwardSession(request, identity, template, submission)
  }
  function resumeSession(cardAddress: string, id: string, after?: string) {
    const { identity, template } = sessionAddress(cardAddress)
    return resumeForwardSession(request, identity, template, id, after)
  }
  // ------------------------------------------------------------ desktop Forward gateway ops (Task 2)

  const SESSION_ID = /^sess_[\w-]{1,128}$/u
  const EVENT_ID = /^evt_[\w-]{1,128}$/u
  const TEMPLATE_ID = /^tmpl_[\w-]{1,128}$/u
  /** Bounded paging: a server that keeps saying has_more cannot spin this loop forever. */
  const MAX_PAGES = 5

  function sessionId(value: unknown): string {
    if (typeof value !== "string" || !SESSION_ID.test(value)) throw invalid("Qoder returned an unreadable session id. Reload the list before retrying.")
    return value
  }

  async function createEnvironment(input: QcaEnvironmentCreate): Promise<QcaEnvironmentView> {
    try {
      const created = await request("/environments", { submission: input.submission, body: qcaEnvironmentBody(input) })
      if (typeof created.id !== "string" || !/^env_[\w-]{1,128}$/u.test(created.id) || created.name !== input.name) {
        throw invalid("Qoder returned an unexpected environment. Refresh the catalog to check for it before retrying.")
      }
      return { id: created.id, name: input.name }
    } catch (error) {
      if (!(error instanceof AgentApiError)) throw error
      switch (error.status) {
        case 400: throw invalid("Qoder refused the environment configuration. Review the name and package choices, then try again.")
        case 403: throw new AgentApiError("not_granted", "Qoder denied environment creation. Ask your Qoder administrator for permission, or select an existing environment.", 403)
        case 404: throw new AgentApiError("not_found", "Qoder could not find the environment resource. Check your Qoder region and account access, then refresh.", 404)
        case 409: throw new AgentApiError("conflict", "Qoder could not confirm this environment creation. Refresh the catalog and check Qoder before retrying.", 409)
        case 429: throw new AgentApiError("unavailable", "Qoder limited environment creation requests. Wait a moment and retry with the same choices.", 429)
        case 503: throw new AgentApiError("qca_busy", "Qoder is busy. Refresh to look for the environment, then retry with the same choices.", 503)
        default: throw error
      }
    }
  }

  /** Creates a template and reads back the A2A card and any explicit starting model. */
  async function createTemplate(input: { name: string; purpose: string; environmentId: string; submission: string; startingModel?: AgentSessionModelOverride }, beforeCreate?: () => void): Promise<{ id: string; name: string; description: string }> {
    const model = input.startingModel === undefined ? undefined : await settings.validateModelChoice(input.startingModel)
    const created = await request("/templates", { submission: input.submission, beforeSend: beforeCreate, body: {
      name: input.name, environment_id: input.environmentId, model: model ?? "auto", system: QCA_CLIENT_GUIDANCE,
      a2a: { enabled: true, description: input.purpose, skills: [{ id: "primary", name: input.name, description: input.purpose }] },
    } }, model !== undefined)
    const id = created.id
    if (typeof id !== "string" || !TEMPLATE_ID.test(id)) throw invalid("Qoder did not return a template id. Reload the list before retrying.")
    const readBack = await request("/templates/" + id, undefined, model !== undefined)
    if (model) {
      const confirmed = typeof readBack.model === "string" ? { id: readBack.model } : readBack.model as { id?: unknown; effort?: unknown } | undefined
      if (readBack.id !== id || confirmed?.id !== model.id || (model.effort !== undefined && confirmed.effort !== model.effort)) {
        throw invalid("Qoder created the template but did not confirm its starting model. Check its configuration in Qoder and refresh the Bot list.")
      }
    }
    const a2a = readBack.a2a as { enabled?: unknown; description?: unknown } | undefined
    if (a2a?.enabled !== true) throw invalid("Qoder created the template but its A2A card is not enabled. Enable A2A for it in Qoder, then reload.")
    const advertised = a2a?.description
    return {
      id,
      name: typeof readBack.name === "string" ? readBack.name : input.name,
      description: typeof advertised === "string" && advertised.trim() !== "" ? advertised.trim().slice(0, 2048) : input.purpose,
    }
  }

  /** One bot's sessions: newest first, filtered to its template and identity, bounded to a few pages. */
  async function listSessions(input: { templateId: string; identityId: string }): Promise<Record<string, unknown>[]> {
    const rows: Record<string, unknown>[] = []
    const seen = new Set<string>()
    let cursor = ""
    for (let page = 0; page < MAX_PAGES; page++) {
      const answer = await request("/sessions?limit=100&order=desc&template_id=" + encodeURIComponent(input.templateId) + "&identity_ids=" + encodeURIComponent(input.identityId) + (cursor ? "&after_id=" + encodeURIComponent(cursor) : ""))
      if (!Array.isArray(answer.data)) throw invalid("Qoder returned an unreadable session list. Reload to try again.")
      for (const row of answer.data) rows.push(object(row))
      if (answer.has_more !== true) return rows
      if (typeof answer.last_id !== "string" || !answer.last_id || seen.has(answer.last_id)) throw invalid("Qoder returned an incomplete session list. Reload to try again.")
      cursor = answer.last_id
      seen.add(cursor)
    }
    return rows
  }

  // Bind the cached grant to the connection without persisting a PAT or a caller id.
  function workspaceOwner(botId: string, id: string, caller: string) {
    return createHmac("sha256", key).update(JSON.stringify(["workspace", botId, id, caller])).digest("hex")
  }

  const FILE_ID = /^file_[\w-]{1,128}$/u
  async function sessionFiles(id: string, identity: string) {
    sessionId(id)
    if (!/^idn_[\w-]{1,128}$/u.test(identity)) throw invalid("Invalid Qoder identity.")
    const query = new URLSearchParams({ scope_id: id, identity_id: identity, limit: "100" })
    const files: { fileId: string; name: string; size: number; mediaType: string; downloadable: boolean }[] = []
    const seen = new Set<string>()
    for (let page = 0; page < MAX_PAGES; page++) {
      const answer = await request("/files?" + query)
      if (!Array.isArray(answer.data) || answer.data.length > 100) throw invalid("Invalid Qoder file list. Reload the session.")
      for (const value of answer.data) {
        const row = object(value)
        if (!row.scope || object(row.scope).type !== "session" || object(row.scope).id !== id || row.identity_id !== identity) continue
        const { id: fileId, filename: name, size_bytes: size, mime_type: mime } = row
        if (typeof fileId !== "string" || !FILE_ID.test(fileId) || typeof name !== "string" || !name.trim() || name.length > 255
          || /[\\/:\x00-\x1f\x7f]/u.test(name) || /^\.{1,2}$/u.test(name.trim())
          || typeof size !== "number" || !Number.isSafeInteger(size) || size < 0) continue
        const mediaType = typeof mime === "string" && /^[\w.+-]{1,64}\/[\w.+-]{1,128}$/u.test(mime) ? mime : "application/octet-stream"
        files.push({ fileId, name, size, mediaType, downloadable: row.downloadable === true })
      }
      if (answer.has_more !== true && !answer.next_page) return files
      const cursor = answer.next_page
      if (typeof cursor !== "string" || !cursor || cursor.length > 1024 || seen.has(cursor)) break
      seen.add(cursor)
      query.set("page", cursor)
    }
    throw invalid("Incomplete Qoder file list. Reload the session.")
  }

  async function downloadSessionFile(id: string, identity: string, fileId: string) {
    if (!FILE_ID.test(fileId)) throw invalid("Invalid Qoder file id.")
    const file = (await sessionFiles(id, identity)).find(f => f.fileId === fileId)
    if (!file?.downloadable) throw Error("permission_denied")
    if (file.size > 20 * 1024 * 1024) throw Error("file_too_large")
    const { url } = await request(`/files/${fileId}/content?identity_id=${identity}`)
    const link = typeof url === "string" && url.length <= 8192 && URL.canParse(url) ? new URL(url) : undefined
    if (!link || link.protocol !== "https:" || link.username || link.password || link.port || link.hash
      || !/^(?:[a-z0-9-]+\.)+(?:qoder\.com(?:\.cn)?|oss-[a-z0-9-]+\.aliyuncs\.com)$/u.test(link.hostname)) throw Error("unsafe_download_url")
    // The signed object request must never inherit Forward authorization or expose its URL in errors.
    const response = await fetch(link.href, { method: "GET", credentials: "omit", redirect: "error", signal: AbortSignal.timeout(30000) })
      .catch(() => { throw Error("download_failed") })
    const length = response.headers.get("content-length")
    if (response.status !== 200 || !response.body || (length !== null && Number(length) !== file.size)) {
      await response.body?.cancel().catch(() => undefined)
      throw Error("download_failed")
    }
    const reader = response.body.getReader()
    const bytes = new Uint8Array(file.size)
    let offset = 0
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        if (value.length > bytes.length - offset) throw Error("download_failed")
        bytes.set(value, offset)
        offset += value.length
      }
      if (offset !== file.size) throw Error("download_failed")
    } catch {
      await reader.cancel().catch(() => undefined)
      throw Error("download_failed")
    }
    return { name: file.name, mediaType: file.mediaType, bytes }
  }

  async function getSession(id: string): Promise<Record<string, unknown>> {
    if (!SESSION_ID.test(id)) throw invalid("Invalid Qoder session id.")
    const row = await request("/sessions/" + id)
    if (row.id !== id) throw invalid("Qoder returned an unexpected session. Reload the list before retrying.")
    return row
  }

  async function createSession(input: { identityId: string; templateId: string; title?: string; submission: string; modelOverride?: AgentSessionModelOverride }): Promise<Record<string, unknown>> {
    const model = input.modelOverride === undefined ? undefined : await settings.validateModelChoice(input.modelOverride)
    const row = await request("/sessions", { submission: input.submission, body: {
      identity_id: input.identityId, template_id: input.templateId,
      ...(model === undefined ? {} : { config: { model } }),
      ...(input.title !== undefined && input.title !== "" ? { title: input.title } : {}),
    } })
    sessionId(row.id)
    if (row.identity_id !== input.identityId || object(row.template).id !== input.templateId) {
      throw invalid("Qoder returned a session for an unexpected identity or template. Nothing was opened; reload the catalog and try again.")
    }
    return row
  }

  /** One ascending history page after the durable cursor; delta stream frames never appear here. */
  async function events(id: string, after?: string): Promise<{ data: Record<string, unknown>[]; lastId?: string; hasMore: boolean }> {
    if (!SESSION_ID.test(id) || (after !== undefined && !EVENT_ID.test(after))) throw invalid("Invalid Qoder session checkpoint.")
    const page = await request("/sessions/" + id + "/events?order=asc&limit=100&include_thinking=false" + (after ? "&after_id=" + encodeURIComponent(after) : ""))
    if (!Array.isArray(page.data)) throw invalid("Qoder returned an unreadable event page. Reload to try again.")
    const data = page.data.map(object)
    const last = data[data.length - 1]
    // Only a well-formed Event ID may become a cursor: a malformed lastId would
    // poison the durable checkpoint and every later history/stream resume.
    return { data, ...(typeof last?.id === "string" && EVENT_ID.test(last.id) ? { lastId: last.id } : {}), hasMore: page.has_more === true }
  }

  /** Submits user events (a message or a tool confirmation) under the caller's submission key. */
  async function send(id: string, submitted: readonly Record<string, unknown>[], submission: string): Promise<Record<string, unknown>[]> {
    if (!SESSION_ID.test(id)) throw invalid("Invalid Qoder session id.")
    const answer = await request("/sessions/" + id + "/events", { submission, body: { events: submitted } })
    if (!Array.isArray(answer.data)) throw invalid("Qoder returned an unreadable send receipt. Refresh the session before retrying.")
    return answer.data.map(object)
  }

  async function cancel(id: string, submission: string): Promise<Record<string, unknown>> {
    if (!SESSION_ID.test(id)) throw invalid("Invalid Qoder session id.")
    const row = await request("/sessions/" + id + "/cancel", { submission })
    if (row.id !== id) throw invalid("Qoder returned cancellation for an unexpected session.")
    return row
  }

  /**
   * Opens the SSE tail. The connect phase (until response headers arrive) has a
   * deadline so a stalled handshake recovers through the caller's bounded retry;
   * once established, the stream lives on the caller's signal alone — a long
   * quiet tail is never cut by the connect timeout. `after` becomes
   * Last-Event-ID (absent: tail only, no replay).
   */
  async function stream(id: string, after: string | undefined, signal: AbortSignal): Promise<Response> {
    if (!SESSION_ID.test(id) || (after !== undefined && !EVENT_ID.test(after))) throw invalid("Invalid Qoder session checkpoint.")
    const connect = new AbortController()
    const deadline = setTimeout(() => {
      connect.abort(new AgentApiError("unavailable", "Qoder did not open the event stream in time. Check the network; Flybots reconnects automatically.", 0))
    }, options.connectTimeoutMs ?? 30000)
    // One abort forward per connection, removed when the body settles: a
    // long-lived caller signal must not accumulate a listener per reconnect.
    const forward = () => { connect.abort(signal.reason) }
    let listening = false
    if (signal.aborted) forward()
    else { signal.addEventListener("abort", forward, { once: true }); listening = true }
    const unforward = () => { if (listening) { signal.removeEventListener("abort", forward); listening = false } }
    let response: Response
    try {
      response = await fetch(base + "/sessions/" + id + "/events/stream?event_deltas%5B%5D=agent.message&include_thinking=false", {
        method: "GET", redirect: "error", signal: connect.signal,
        headers: {
          authorization: `Bearer ${key}`, accept: "text/event-stream",
          ...(after !== undefined ? { "last-event-id": after } : {}),
        },
      })
    } catch (error) {
      unforward()
      if (error instanceof AgentApiError) throw error
      if (connect.signal.aborted && connect.signal.reason instanceof AgentApiError) throw connect.signal.reason
      throw new AgentApiError("unavailable", "Qoder did not respond. Check the network; Flybots reconnects automatically.", 0)
    } finally {
      clearTimeout(deadline) // headers settled: the established stream must outlive the connect deadline
    }
    if (!response.ok) { unforward(); throw await failureOf(response) }
    const source = response.body
    if (source === null) { unforward(); return response }
    // The caller's abort keeps governing the body for the whole stream lifetime.
    // The wrapped body removes the forward exactly once: on end, cancel or error.
    const reader = source.getReader()
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const { done, value } = await reader.read()
          if (done) { unforward(); controller.close() } else controller.enqueue(value)
        } catch (error) {
          unforward()
          try { controller.error(error) } catch { /* the consumer already cancelled */ }
        }
      },
      async cancel(reason) {
        unforward()
        await reader.cancel(reason).catch(() => undefined)
      },
    })
    return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers })
  }

  return { catalog, connectionIdentities, setup, openSession, resumeSession, createTemplate, createEnvironment, listSessions, workspaceOwner, sessionFiles, downloadSessionFile, getSession, createSession, events, send, cancel, stream, ...settings, createMarketplaceSkill, ...qcaConnectionApi((path, init) => request(path, init, true, init === undefined)) }
}
