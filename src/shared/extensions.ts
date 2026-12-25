// Shared types and pure helpers for App-level Skills & MCP management.
// Must remain free of Node and DOM APIs (bundled into preload and renderer).
import type { ChangeView, SecureOpenOutcome } from "./model.ts"

export type SkillLevel = "read" | "write" | "high"

export interface LibrarySkillDetailView {
  name: string
  description: string
  digest: string
  level: SkillLevel
  declaredLevel: SkillLevel | null
  detectedLevel: SkillLevel
  detectedReasons: string[]
  overrideLevel: SkillLevel | null
  files: string[]
  skillMarkdown: string
  truncated: boolean
}

export type SkillInspectOutcome =
  | { status: "ok"; skill: LibrarySkillDetailView }
  | { status: "unsupported"; reason: string }

export interface AgentInstalledSkillView {
  name: string
  description: string
  digest: string
  level: SkillLevel
  enabled: boolean
  source: string
  shadowsLibrary: boolean
  libraryDigestDiffers: boolean
}

export interface AgentInheritedLibrarySkillView {
  name: string
  description: string
  level: SkillLevel
  active: boolean
  shadowedByAgent: boolean
}

export interface AgentSkillsDetailView {
  agentId: string
  ref: string
  name: string
  revision: number
  installed: AgentInstalledSkillView[]
  library: AgentInheritedLibrarySkillView[]
}

export type AgentSkillsOutcome =
  | { status: "ok"; detail: AgentSkillsDetailView }
  | { status: "unsupported"; reason: string }

export type SkillInstallTarget = { scope: "library" } | { scope: "agent"; agentRef: string; enable?: boolean }

export type SkillInstallInput = {
  botId: string
  target: SkillInstallTarget
  force?: boolean
} & (
  | { kind: "source"; source: string; gitRef?: string; subdirectory?: string }
  | { kind: "fromAgent"; fromAgent: { ref: string; skill: string } }
  | { kind: "librarySkill"; librarySkill: string }
)

export type SkillInstallOutcome =
  | { status: "pending"; change: ChangeView }
  | { status: "applied"; change: ChangeView }

export type SkillPickLocalOutcome =
  | { status: "cancelled" }
  | { status: "pending"; change: ChangeView }
  | { status: "applied"; change: ChangeView }

export type SkillSourceHostsOutcome =
  | { status: "ok"; hosts: string[]; canManage: boolean }
  | { status: "unsupported"; reason: string }

export interface McpServerView {
  serverId: string
  label: string
  transport: "streamable-http" | "stdio"
  authKind: "none" | "bearer" | "headers" | "oauth"
  readOnly: boolean
  trusted: boolean
  timeoutMs: number
  credentialConfigured: boolean
  hasCredentials: boolean
  mountedAgents: string[]
  createdAt: string
  allowPrivate?: boolean
  host?: string
  path?: string
  headerNames?: string[]
  secretHeaderNames?: string[]
  command?: string
  args?: string[]
  envNames?: string[]
  secretEnvNames?: string[]
  secretFiles?: Array<{ name: string; env: string; configured: boolean }>
  oauth?: { status: string; configured: boolean; expiresAt?: number; error?: string }
}

export type McpListOutcome =
  | { status: "ok"; allowStdio: boolean; servers: McpServerView[] }
  | { status: "unsupported"; reason: string }

export interface McpTestedToolView {
  name: string
  level: string
  levelSource: string
  description: string
  /** Text arguments a grant to an outside caller can hold to fixed values. */
  textArguments?: string[]
}

export interface McpTestOutcome {
  serverId: string
  label: string
  readOnly: boolean
  tools: McpTestedToolView[]
}

export type McpAddInput = {
  botId: string
  serverId: string
  label: string
  readOnly: boolean
  timeoutMs?: number
} & (
  | {
      transport: "streamable-http"
      url: string
      allowPrivate?: boolean
      authKind: "none" | "bearer"
    }
  | {
      transport: "streamable-http"
      url: string
      allowPrivate?: boolean
      authKind: "headers"
      headers?: Record<string, string>
      secretHeaderNames: string[]
    }
  | {
      transport: "streamable-http"
      url: string
      allowPrivate?: boolean
      authKind: "oauth"
      clientId?: string
      scopes?: string[]
      resource?: string
      authorizationServer?: string
    }
  | {
      transport: "stdio"
      command: string
      args?: string[]
      cwd?: string
      env?: Record<string, string>
      secretEnvNames?: string[]
      secretFiles?: Array<{ name: string; env: string }>
    }
)

export type McpAddOutcome =
  | { status: "applied"; change: ChangeView }
  | { status: "pending"; change: ChangeView }
  | { status: "needs_secret"; change: ChangeView; secure: SecureOpenOutcome }

export interface McpUpdateInput {
  botId: string
  serverId: string
  label?: string
  readOnly?: boolean
  trusted?: boolean
  allowPrivate?: boolean
  timeoutMs?: number
}

export type McpUpdateOutcome =
  | { status: "applied"; change: ChangeView }
  | { status: "pending"; change: ChangeView }

export type McpRotateCredentialsOutcome =
  | { status: "opened"; changeId: string }
  | { status: "busy"; changeId: string; message: string }

export interface McpMountResult {
  updated: string[]
  failed: Array<{ ref: string; message: string }>
}

/** Parsed server draft from a pasted Claude/Cursor MCP JSON snippet; any secret values are stripped before returning. */
export interface ParsedMcpJsonDraft {
  serverId: string
  label: string
  transport: "streamable-http" | "stdio"
  url?: string
  authKind?: "none" | "bearer" | "headers" | "oauth"
  allowPrivate?: boolean
  headers?: Record<string, string>
  secretHeaderNames?: string[]
  command?: string
  args?: string[]
  cwd?: string
  env?: Record<string, string>
  secretEnvNames?: string[]
  strippedSecrets: string[]
}

const SECRET_KEY_RE = /(?:token|secret|password|passwd|api[_-]?key|auth|credential|private[_-]?key|bearer)/iu
const MCP_ID_CLEAN_RE = /[^a-z0-9-]+/gu

function slugServerId(raw: string): string {
  const cleaned = raw.trim().toLowerCase().replace(/[^a-z0-9]+/gu, "-").replace(MCP_ID_CLEAN_RE, "").replace(/^-+|-+$/gu, "").slice(0, 64)
  return cleaned === "" || !/^[a-z0-9]/u.test(cleaned) ? "mcp-server" : cleaned
}

function isLikelyPrivateUrl(rawUrl: string): boolean {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase()
    if (host === "localhost" || host === "127.0.0.1" || host === "::1" || host.endsWith(".local") || host.endsWith(".internal")) return true
    if (/^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/u.test(host)) return true
    return false
  } catch {
    return false
  }
}

/**
 * Parses standard Claude Desktop / Cursor / VS Code MCP JSON (`{ "mcpServers": { ... } }` or a single server entry)
 * into safe drafts. Any secret values detected in Authorization headers, secret header keys, or secret env vars
 * are immediately discarded and converted into `authKind: "bearer"`, `secretHeaderNames`, or `secretEnvNames`
 * so credentials never enter normal renderer form state or IPC.
 */
export function parseMcpServersJson(raw: string): { ok: true; drafts: ParsedMcpJsonDraft[] } | { ok: false; error: string } {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw.trim())
  } catch {
    return { ok: false, error: "Invalid JSON. Paste a valid MCP server object or { \"mcpServers\": { ... } } snippet." }
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { ok: false, error: "Expected a JSON object with mcpServers or a single server config." }
  }
  const root = parsed as Record<string, unknown>
  let entries: Array<[string, Record<string, unknown>]> = []
  if (typeof root.mcpServers === "object" && root.mcpServers !== null && !Array.isArray(root.mcpServers)) {
    for (const [key, val] of Object.entries(root.mcpServers as Record<string, unknown>)) {
      if (typeof val === "object" && val !== null && !Array.isArray(val)) entries.push([key, val as Record<string, unknown>])
    }
  } else if (typeof root.servers === "object" && root.servers !== null && !Array.isArray(root.servers)) {
    for (const [key, val] of Object.entries(root.servers as Record<string, unknown>)) {
      if (typeof val === "object" && val !== null && !Array.isArray(val)) entries.push([key, val as Record<string, unknown>])
    }
  } else if (typeof root.command === "string" || typeof root.url === "string" || typeof root.serverUrl === "string") {
    const id = typeof root.serverId === "string" ? root.serverId : typeof root.name === "string" ? root.name : "mcp-server"
    entries = [[id, root]]
  } else {
    // Allow top-level `{ "my-server": { command | url ... } }`
    for (const [key, val] of Object.entries(root)) {
      if (typeof val === "object" && val !== null && !Array.isArray(val)) {
        const rec = val as Record<string, unknown>
        if (typeof rec.command === "string" || typeof rec.url === "string" || typeof rec.serverUrl === "string") {
          entries.push([key, rec])
        }
      }
    }
  }
  if (entries.length === 0) {
    return { ok: false, error: "No MCP server entries with `url` or `command` were found in the JSON." }
  }
  const drafts: ParsedMcpJsonDraft[] = []
  for (const [rawName, cfg] of entries.slice(0, 16)) {
    const serverId = slugServerId(rawName)
    const label = typeof cfg.label === "string" && cfg.label.trim() !== "" ? cfg.label.trim().slice(0, 200) : rawName.trim().slice(0, 200) || serverId
    const strippedSecrets: string[] = []
    const rawUrl = typeof cfg.url === "string" ? cfg.url.trim() : typeof cfg.serverUrl === "string" ? cfg.serverUrl.trim() : ""
    if (rawUrl !== "") {
      const headers: Record<string, string> = {}
      const secretHeaderNames: string[] = []
      let hasBearer = false
      if (typeof cfg.headers === "object" && cfg.headers !== null && !Array.isArray(cfg.headers)) {
        for (const [hName, hVal] of Object.entries(cfg.headers as Record<string, unknown>)) {
          if (typeof hVal !== "string") continue
          const lower = hName.trim().toLowerCase()
          if (lower === "authorization") {
            hasBearer = true
            strippedSecrets.push("Authorization (Bearer token)")
            continue
          }
          if (SECRET_KEY_RE.test(hName) || hVal.trim().length >= 24) {
            secretHeaderNames.push(hName.trim())
            strippedSecrets.push(`Header ${hName.trim()}`)
          } else {
            headers[hName.trim()] = hVal
          }
        }
      }
      const authKind: "none" | "bearer" | "headers" = secretHeaderNames.length > 0 ? "headers" : hasBearer ? "bearer" : "none"
      drafts.push({
        serverId,
        label,
        transport: "streamable-http",
        url: rawUrl,
        authKind,
        allowPrivate: isLikelyPrivateUrl(rawUrl),
        ...(Object.keys(headers).length > 0 ? { headers } : {}),
        ...(secretHeaderNames.length > 0 ? { secretHeaderNames } : {}),
        strippedSecrets,
      })
    } else if (typeof cfg.command === "string" && cfg.command.trim() !== "") {
      const args = Array.isArray(cfg.args) ? cfg.args.filter((item): item is string => typeof item === "string") : []
      const env: Record<string, string> = {}
      const secretEnvNames: string[] = []
      if (typeof cfg.env === "object" && cfg.env !== null && !Array.isArray(cfg.env)) {
        for (const [k, v] of Object.entries(cfg.env as Record<string, unknown>)) {
          if (typeof v !== "string") continue
          const name = k.trim()
          if (name === "") continue
          if (SECRET_KEY_RE.test(name) || v.trim().length >= 24) {
            secretEnvNames.push(name)
            strippedSecrets.push(`Env ${name}`)
          } else {
            env[name] = v
          }
        }
      }
      drafts.push({
        serverId,
        label,
        transport: "stdio",
        command: cfg.command.trim(),
        args,
        ...(typeof cfg.cwd === "string" && cfg.cwd.trim() !== "" ? { cwd: cfg.cwd.trim() } : {}),
        ...(Object.keys(env).length > 0 ? { env } : {}),
        ...(secretEnvNames.length > 0 ? { secretEnvNames } : {}),
        strippedSecrets,
      })
    }
  }
  if (drafts.length === 0) {
    return { ok: false, error: "None of the entries had a valid `url` or `command`." }
  }
  return { ok: true, drafts }
}
