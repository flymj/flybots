import { createHash } from "node:crypto"
import { AgentApiError } from "../../vendor/voxloom-agent-client/src/index.ts"
import { validQcaSecretName, type AgentSettingsSection, type QcaConnectionHelp } from "../shared/agent-settings.ts"

type ForwardRequest = (path: string, init?: { body?: unknown; submission: string }) => Promise<Record<string, unknown>>
const identityPattern = /^idn_[a-zA-Z0-9_-]{1,128}$/u
const vaultPattern = /^vault_[a-zA-Z0-9_-]{1,128}$/u
const credentialPattern = /^vcred_[a-zA-Z0-9_-]{1,128}$/u
const maxPages = 10
const maxVaults = 100
const maxCredentials = 1000
const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined
const unreadable = () => new AgentApiError("unavailable", "Qoder returned an incomplete or unreadable Vault response. Reload the connections or manage the Vault in Qoder.", 0)
const handle = (identityId: string, id: string): string =>
  createHash("sha256").update(identityId).update("\0").update(id).digest("hex").slice(0, 32)

interface Vault { id: string; handle: string; name: string }
interface Credential { id: string; name: string; secretName?: string; detail: string }

function identityQuery(id: string): string {
  if (!identityPattern.test(id)) throw new AgentApiError("invalid_request", "Reload the Qoder catalog and select an enabled Identity.", 0)
  return "identity_id=" + encodeURIComponent(id)
}

function credentialPath(identityId: string, vault: Vault): string {
  if (!vaultPattern.test(vault.id)) throw unreadable()
  return "/vaults/" + vault.id + "/credentials?" + identityQuery(identityId)
}

function credential(row: Record<string, unknown>, vault: Vault): Credential | undefined {
  if (row.type !== "vault_credential" || row.vault_id !== vault.id || typeof row.id !== "string" || !credentialPattern.test(row.id)) throw unreadable()
  if (row.archived_at != null) return
  const auth = record(row.auth)
  switch (auth?.type) {
    case "environment_variable":
      if (!validQcaSecretName(auth.secret_name)) throw unreadable()
      return { id: row.id, name: auth.secret_name, secretName: auth.secret_name, detail: "Environment variable" }
    case "static_bearer":
    case "mcp_oauth":
      return { id: row.id, name: auth.type === "mcp_oauth" ? "MCP OAuth credential" : "MCP bearer credential", detail: "MCP server access" }
    default:
      return { id: row.id, name: "Vault credential", detail: "Credential type not reported" }
  }
}

export function qcaConnectionApi(request: ForwardRequest) {
  async function list(path: string): Promise<Record<string, unknown>[]> {
    const rows: Record<string, unknown>[] = []
    const seen = new Set<string>()
    let cursor = ""
    for (let count = 0; count < maxPages; count++) {
      const page = await request(path + "&limit=100" + (cursor ? "&page=" + encodeURIComponent(cursor) : ""))
      if (!Array.isArray(page.data) || page.data.length > 100 || typeof page.has_more !== "boolean") throw unreadable()
      for (const row of page.data) {
        const entry = record(row)
        if (!entry) throw unreadable()
        rows.push(entry)
      }
      if (!page.has_more) return rows
      if (typeof page.next_page !== "string" || !page.next_page || page.next_page.length > 2048 || seen.has(page.next_page)) throw unreadable()
      cursor = page.next_page
      seen.add(cursor)
    }
    throw unreadable()
  }

  async function connectionVaults(identityId: string): Promise<Vault[]> {
    const rows = await list("/vaults?" + identityQuery(identityId))
    const vaults: Vault[] = []
    for (const row of rows) {
      if (row.identity_id !== identityId || row.archived_at != null) continue
      if (row.type !== "vault" || typeof row.id !== "string" || !vaultPattern.test(row.id)) throw unreadable()
      // Display names are free text. Drop anything resembling a URL or a path.
      const name = typeof row.display_name === "string" && !/[:/@\\\p{C}]/u.test(row.display_name)
        ? row.display_name.trim().slice(0, 80) : ""
      vaults.push({ id: row.id, handle: handle(identityId, row.id), name: name || "Identity Vault " + (vaults.length + 1) })
    }
    return vaults
  }

  async function connectionCredentials(identityId: string, vault: Vault): Promise<Credential[]> {
    const rows = await list(credentialPath(identityId, vault))
    return rows.flatMap(row => {
      const projected = credential(row, vault)
      return projected ? [projected] : []
    })
  }

  async function createConnectionCredential(identityId: string, vault: Vault, name: string, value: string, submission: string): Promise<void> {
    if (!validQcaSecretName(name) || !value.trim() || Buffer.byteLength(value, "utf8") > 8192 || value.includes("\0")) {
      throw new AgentApiError("invalid_request", "Enter a non-empty credential of at most 8 KiB for the named environment variable.", 0)
    }
    const row = await request(credentialPath(identityId, vault), {
      submission,
      body: { auth: { type: "environment_variable", secret_name: name, secret_value: value } },
    })
    if (credential(row, vault)?.secretName !== name) throw unreadable()
  }

  return { connectionVaults, connectionCredentials, createConnectionCredential }
}

interface VaultBindingState { reported: boolean; boundIds: readonly string[]; overrideIds: readonly string[]; excludedIds: readonly string[] }

export async function readQcaConnections(
  api: ReturnType<typeof qcaConnectionApi>,
  identityId: string,
  binding?: VaultBindingState,
): Promise<AgentSettingsSection> {
  try {
    const vaults = await api.connectionVaults(identityId)
    if (vaults.length > maxVaults) throw unreadable()
    const items: AgentSettingsSection["items"] = []
    for (const vault of vaults) {
      const credentials = await api.connectionCredentials(identityId, vault)
      if (items.length + credentials.length > maxCredentials) throw unreadable()
      for (const row of credentials) {
        items.push({
          id: handle(identityId, row.id),
          name: row.name,
          detail: row.detail + " · " + vault.name + " · Access unverified",
          state: "Configured",
          ...(binding?.reported && { bound: binding.boundIds.includes(vault.id) }),
        })
      }
    }
    return {
      state: "reported", items,
      vaults: vaults.map(vault => {
        if (binding === undefined) return { id: vault.handle, name: vault.name, state: "Identity Vault" }
        const bound = binding.reported ? binding.boundIds.includes(vault.id) : undefined
        return {
          id: vault.handle,
          name: vault.name,
          state: bound === undefined ? "Binding unavailable" : bound
            ? binding.overrideIds.includes(vault.id) ? "Identity override" : "Template"
            : binding.excludedIds.includes(vault.id) ? "Disabled" : "Unbound",
          ...(bound !== undefined && { bound }),
          detail: "Vault binding applies to new sessions.",
          action: binding.reported ? { available: true } : { available: false, reason: "Qoder did not report Vault bindings. Reload or check the Bot in Qoder." },
        }
      }),
      action: vaults.length > 0 ? { available: true } : { available: false, reason: "Create a Vault for this Identity in Qoder, then reload." },
    }
  } catch (error) {
    if (error instanceof AgentApiError && error.status === 401) throw error
    const reason = "Could not read this Identity’s Vault. Check its access in Qoder, then reload."
    return { state: "failed", items: [], reason, action: { available: false, reason } }
  }
}

export function qcaConnectionHelp(region: "global" | "cn", destination: QcaConnectionHelp): string {
  switch (destination) {
    case "qoder": return region === "cn" ? "https://qoder.cn/cloud/quickstart" : "https://qoder.com/cloud/quickstart"
    case "cursor": return "https://cursor.com/docs/origin/cli"
    case "github": return "https://cli.github.com/manual/gh_auth_login"
  }
}
