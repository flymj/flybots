import { AgentApiError } from "../../vendor/voxloom-agent-client/src/index.ts"
import type { QcaCatalog, QcaRegion, QcaSetup } from "../shared/ipc.ts"
import { isQcaCard } from "../shared/agent-url.ts"
import type { BotKeyStore } from "./key-store.ts"
import type { BotRecord } from "./settings.ts"
import type { BotsService } from "./a2a-bots.ts"

type Env = Readonly<Record<string, string | undefined>>
const invalid = (message: string) => new AgentApiError("invalid_request", message, 0)
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid("Qoder returned an unreadable response. Reload to try again.")
  return value as Record<string, unknown>
}

export function qcaProfile(env: Env, keys: BotKeyStore | undefined, bots: readonly BotRecord[], choice?: QcaRegion) {
  const endpoint = env.VOXLOOM_QCA_ENDPOINT?.trim().replace(/\/+$/u, "") || "https://api.qoder.com/api/v1/cloud"
  const match = /^(https:\/\/api\.qoder\.com(?:\.cn)?)(?:\/api\/v1\/(?:cloud|forward))?$/u.exec(endpoint)
  if (!match) throw invalid("Set VOXLOOM_QCA_ENDPOINT to the official Qoder global or China gateway for your token and restart Flybots.")
  const envRegion = match[1]!.endsWith(".cn") ? "cn" : "global"
  const region = choice ?? (!env.VOXLOOM_QCA_ENDPOINT && !env.VOXLOOM_QCA_PAT && keys?.has("qoder-account-cn") && !keys.has("qoder-account-global") ? "cn" : envRegion)
  const origin = region === "cn" ? "https://api.qoder.com.cn" : "https://api.qoder.com"
  const slot = "qoder-account-" + region
  const connection = (pat: string) => qcaApi(origin, pat)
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

function qcaApi(origin: string, key: string) {
  const base = origin + "/api/v1/forward"
  async function request(path: string, init?: { body: unknown; submission: string }) {
    const response = await fetch(base + path, {
      method: init ? "POST" : "GET", redirect: "error", signal: AbortSignal.timeout(15000),
      headers: { authorization: `Bearer ${key}`, ...(init && { "content-type": "application/json", "idempotency-key": "flybots-" + init.submission }) },
      ...(init && { body: JSON.stringify(init.body) }),
    }).catch(() => { throw new AgentApiError("unavailable", "Qoder did not respond. Reload its templates before retrying.", 0) })
    if (!response.ok) throw new AgentApiError(response.status === 401 ? "qca_credential_required" : "unavailable", `Qoder returned HTTP ${response.status}. Check the selected region, token access and template name, then reload.`, response.status)
    return object(await response.json())
  }
  async function list(resource: keyof QcaCatalog): Promise<QcaCatalog["templates"]> {
    const rows: QcaCatalog["templates"] = []
    const cursors = new Set<string>()
    let cursor = ""
    for (;;) {
      const page = await request("/" + resource + "?limit=100" + (cursor ? "&after_id=" + encodeURIComponent(cursor) : ""))
      if (!Array.isArray(page?.data)) throw invalid("Qoder returned an unreadable catalog. Reload to try again.")
      for (const row of page.data) {
        if (typeof row?.id !== "string" || typeof row.name !== "string" || row.enabled === false || row.archived_at || (resource === "templates" && row.a2a?.enabled !== true)) continue
        rows.push({ id: row.id, name: row.name })
      }
      if (!page.has_more) return rows
      if (typeof page.last_id !== "string" || !page.last_id || cursors.has(page.last_id)) throw invalid("Qoder returned an incomplete catalog. Reload to try again.")
      cursor = page.last_id
      cursors.add(cursor)
    }
  }
  async function catalog(): Promise<QcaCatalog> {
    const [templates, identities, environments] = await Promise.all([list("templates"), list("identities"), list("environments")])
    return { templates, identities, environments }
  }
  async function setup(input: QcaSetup, bots: BotsService) {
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
        name: input.name, environment_id: input.environment, model: "auto", a2a: { enabled: true },
      } })
    }
    if (typeof selected.id !== "string" || !/^tmpl_[\w-]+$/u.test(selected.id) || typeof selected.name !== "string") throw invalid("Qoder did not return a template. Reload the list before retrying.")
    const agentUrl = `${base}/templates/${selected.id}/a2a/agent-card.json?identity_id=${input.identity}`
    const checked = await bots.test({ agentUrl, key })
    if (!checked.ok) throw invalid(`The template exists in Qoder. Reconnect it after checking its access. ${checked.message}`)
    return bots.add({ agentUrl, key, name: selected.name.slice(0, 80) })
  }
  return { catalog, setup }
}
