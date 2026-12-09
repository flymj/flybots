// Native App-level Skills & MCP management page for VoxLoom bots (parallel to ModelsPage and NetworkPage).
// Enforces Flybots invariants:
//   - Never reads local files or paths in the renderer; local skill folder picking runs in the main process.
//   - Never sends secrets over normal IPC; credentialed MCP servers open the secure-input window automatically.
//   - Never displays callable MCP origins; shows host/path or command summaries only.
import { useCallback, useEffect, useMemo, useState } from "react"
import { MarketplaceSkills } from "../../agent-settings/MarketplaceSkills.tsx"
import {
  parseMcpServersJson,
  type AgentSkillsDetailView,
  type LibrarySkillDetailView,
  type McpAddInput,
  type McpServerView,
  type McpTestOutcome,
  type ParsedMcpJsonDraft,
  type SkillInstallTarget,
} from "../../shared/extensions.ts"
import type { AgentView, BotView, ChangeView, LibrarySkillView, Result } from "../../shared/model.ts"
import type { McpOAuthEntry } from "../hooks/use-mcp-oauth.ts"
import { Modal } from "./BundleDialogs.tsx"

async function unwrap<T>(call: Promise<Result<T>>): Promise<T> {
  const result = await call
  if (!result.ok) throw new Error(result.error.message)
  return result.value
}

const LEVEL_BADGE: Record<string, { label: string; warn?: boolean }> = {
  read: { label: "Read-only" },
  write: { label: "Write", warn: true },
  high: { label: "High risk", warn: true },
}

const AUTH_LABEL: Record<McpServerView["authKind"], string> = {
  none: "No auth",
  bearer: "Bearer token",
  headers: "Secret headers",
  oauth: "OAuth",
}

function parseLinesToMap(raw: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const line of raw.split(/\r?\n/u)) {
    const trimmed = line.trim()
    if (trimmed === "" || trimmed.startsWith("#")) continue
    const eq = trimmed.includes("=") ? trimmed.indexOf("=") : trimmed.indexOf(":")
    if (eq <= 0) continue
    const key = trimmed.slice(0, eq).trim()
    const val = trimmed.slice(eq + 1).trim()
    if (key !== "") out[key] = val
  }
  return out
}

function parseCsvList(raw: string): string[] {
  return [...new Set(raw.split(/[,\n]/u).map(s => s.trim()).filter(Boolean))]
}

function parseSecretFiles(raw: string): Array<{ name: string; env: string }> {
  const out: Array<{ name: string; env: string }> = []
  for (const line of raw.split(/\r?\n/u)) {
    const trimmed = line.trim()
    if (trimmed === "") continue
    const sep = trimmed.includes("=") ? trimmed.indexOf("=") : trimmed.indexOf(":")
    if (sep <= 0) continue
    const first = trimmed.slice(0, sep).trim()
    const second = trimmed.slice(sep + 1).trim()
    if (first !== "" && second !== "") out.push({ name: first, env: second })
  }
  return out
}

export interface McpServerControlsProps {
  server: McpServerView
  busy: boolean
  onToggleReadOnly(): void
  onToggleTrusted(): void
}

export function McpServerControls({ server, busy, onToggleReadOnly, onToggleTrusted }: McpServerControlsProps) {
  return (
    <>
      {server.trusted && !server.readOnly && <span className="chip">Trusted</span>}
      <button type="button" disabled={busy} onClick={onToggleReadOnly}>
        {server.readOnly ? "Allow writes…" : "Set read-only"}
      </button>
      {!server.readOnly && (
        <button type="button" disabled={busy} onClick={onToggleTrusted}>
          {server.trusted ? "Revoke trust" : "Trust this server…"}
        </button>
      )}
    </>
  )
}

export interface ExtensionsPageProps {
  bot: BotView | null
  agents: AgentView[]
  refreshKey?: number
  oauthEntries?: Readonly<Record<string, McpOAuthEntry>>
  onAuthorizeOAuth?: ((serverId: string) => void) | undefined
  onChanged(): void
}

export function ExtensionsPage({ bot, agents, refreshKey = 0, oauthEntries = {}, onAuthorizeOAuth, onChanged }: ExtensionsPageProps) {
  const [tab, setTab] = useState<"skills" | "mcp">("skills")
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  // Pending host-written Change awaiting owner decision right in this page.
  const [pendingChange, setPendingChange] = useState<ChangeView | null>(null)
  const [deciding, setDeciding] = useState(false)

  // ---- Skills state ----
  const [librarySkills, setLibrarySkills] = useState<LibrarySkillView[] | null>(null)
  const [skillsUnsupported, setSkillsUnsupported] = useState<string | null>(null)
  const [skillFilter, setSkillFilter] = useState("")
  const [skillBusy, setSkillBusy] = useState<string | null>(null)
  const [confirmRemoveSkill, setConfirmRemoveSkill] = useState<string | null>(null)
  const [inspectedSkill, setInspectedSkill] = useState<LibrarySkillDetailView | null>(null)

  // Install skill card state
  const [installMode, setInstallMode] = useState<"url" | "local" | "agent" | "market">("url")
  const [installTarget, setInstallTarget] = useState<string>("library")
  const [sourceUrl, setSourceUrl] = useState("")
  const [gitRef, setGitRef] = useState("")
  const [subdirectory, setSubdirectory] = useState("")
  const [installForce, setInstallForce] = useState(false)
  const [installing, setInstalling] = useState(false)

  // Copy-from-agent & per-agent skill inspection state
  const ownedLocalAgents = useMemo(
    () => agents.filter(agent => agent.owned && agent.kind === "local"),
    [agents],
  )
  const [inspectAgentRef, setInspectAgentRef] = useState<string>("")
  const [agentSkillDetail, setAgentSkillDetail] = useState<AgentSkillsDetailView | null>(null)
  const [agentSkillLoading, setAgentSkillLoading] = useState(false)
  const [copySourceRef, setCopySourceRef] = useState<string>("")
  const [copySourceSkills, setCopySourceSkills] = useState<AgentSkillsDetailView | null>(null)
  const [copySkillName, setCopySkillName] = useState("")
  const [confirmRemoveAgentSkill, setConfirmRemoveAgentSkill] = useState<string | null>(null)

  // Allowed skill source hosts
  const [sourceHosts, setSourceHosts] = useState<string[] | null>(null)
  const [canManageHosts, setCanManageHosts] = useState(false)
  const [newHostInput, setNewHostInput] = useState("")
  const [hostsBusy, setHostsBusy] = useState(false)

  // ---- MCP state ----
  const [mcpServers, setMcpServers] = useState<McpServerView[] | null>(null)
  const [allowStdio, setAllowStdio] = useState(false)
  const [mcpUnsupported, setMcpUnsupported] = useState<string | null>(null)
  const [mcpBusyId, setMcpBusyId] = useState<string | null>(null)
  const [confirmRemoveMcp, setConfirmRemoveMcp] = useState<string | null>(null)
  const [testResults, setTestResults] = useState<Record<string, { loading?: boolean; result?: McpTestOutcome; error?: string }>>({})
  const [mountingServerId, setMountingServerId] = useState<string | null>(null)
  const [mountSelection, setMountSelection] = useState<string[]>([])

  // Add MCP form state
  const [addMcpOpen, setAddMcpOpen] = useState(false)
  const [addMcpMode, setAddMcpMode] = useState<"http" | "stdio" | "json">("http")
  const [mcpId, setMcpId] = useState("")
  const [mcpLabel, setMcpLabel] = useState("")
  const [mcpUrl, setMcpUrl] = useState("")
  const [mcpAuthKind, setMcpAuthKind] = useState<"none" | "bearer" | "headers" | "oauth">("none")
  const [mcpReadOnly, setMcpReadOnly] = useState(true)
  const [mcpAllowPrivate, setMcpAllowPrivate] = useState(false)
  const [mcpHeadersText, setMcpHeadersText] = useState("")
  const [mcpSecretHeaderNames, setMcpSecretHeaderNames] = useState("")
  const [mcpOAuthClientId, setMcpOAuthClientId] = useState("")
  const [mcpOAuthScopes, setMcpOAuthScopes] = useState("")
  const [mcpCommand, setMcpCommand] = useState("")
  const [mcpArgsText, setMcpArgsText] = useState("")
  const [mcpCwd, setMcpCwd] = useState("")
  const [mcpEnvText, setMcpEnvText] = useState("")
  const [mcpSecretEnvNames, setMcpSecretEnvNames] = useState("")
  const [mcpSecretFilesText, setMcpSecretFilesText] = useState("")
  const [mcpJsonText, setMcpJsonText] = useState("")
  const [mcpJsonDrafts, setMcpJsonDrafts] = useState<ParsedMcpJsonDraft[] | null>(null)
  const [mcpJsonError, setMcpJsonError] = useState<string | null>(null)
  const [mcpJsonNotice, setMcpJsonNotice] = useState<string | null>(null)
  const [addingMcp, setAddingMcp] = useState(false)

  const botId = bot?.kind === "voxloom" ? bot.id : null
  const isHostEnv = bot?.hostEnvironment?.mode === "host"

  const refresh = useCallback(async (): Promise<void> => {
    if (botId === null) return
    setError(null)
    const [libRes, hostsRes, mcpRes] = await Promise.all([
      window.flybots.librarySkills(botId),
      typeof window.flybots.listSkillSourceHosts === "function" ? window.flybots.listSkillSourceHosts(botId) : Promise.resolve(null),
      typeof window.flybots.listMcpServers === "function" ? window.flybots.listMcpServers(botId) : Promise.resolve(null),
    ])
    if (!libRes.ok) {
      setError(`${libRes.error.message} (${libRes.error.code})`)
    } else if (libRes.value.status === "unsupported") {
      setSkillsUnsupported(libRes.value.reason)
      setLibrarySkills([])
    } else {
      setSkillsUnsupported(null)
      setLibrarySkills(libRes.value.skills)
    }

    if (hostsRes !== null && hostsRes.ok && hostsRes.value.status === "ok") {
      setSourceHosts(hostsRes.value.hosts)
      setCanManageHosts(hostsRes.value.canManage)
    } else {
      setSourceHosts(null)
      setCanManageHosts(false)
    }

    if (mcpRes !== null) {
      if (!mcpRes.ok) {
        setMcpUnsupported(`${mcpRes.error.message} (${mcpRes.error.code})`)
        setMcpServers(null)
      } else if (mcpRes.value.status === "unsupported") {
        setMcpUnsupported(mcpRes.value.reason)
        setMcpServers(null)
      } else {
        setMcpUnsupported(null)
        setAllowStdio(mcpRes.value.allowStdio)
        setMcpServers(mcpRes.value.servers)
      }
    }
  }, [botId])

  useEffect(() => { void refresh() }, [refresh, refreshKey])

  // Load selected Agent's private skills when inspecting per-agent section
  const loadAgentSkills = useCallback(async (agentRef: string, setter: (detail: AgentSkillsDetailView | null) => void, setLoading?: (v: boolean) => void) => {
    if (botId === null || agentRef === "") { setter(null); return }
    const target = ownedLocalAgents.find(a => a.ref === agentRef)
    if (target === undefined || typeof window.flybots.listAgentSkills !== "function") { setter(null); return }
    setLoading?.(true)
    try {
      const res = await window.flybots.listAgentSkills(botId, { ownerAccountId: target.ownerAccountId, agentId: target.agentId })
      if (res.ok && res.value.status === "ok") setter(res.value.detail)
      else setter(null)
    } finally {
      setLoading?.(false)
    }
  }, [botId, ownedLocalAgents])

  useEffect(() => {
    if (inspectAgentRef !== "") void loadAgentSkills(inspectAgentRef, setAgentSkillDetail, setAgentSkillLoading)
    else setAgentSkillDetail(null)
  }, [inspectAgentRef, loadAgentSkills, refreshKey])

  useEffect(() => {
    if (copySourceRef !== "") {
      void loadAgentSkills(copySourceRef, (detail) => {
        setCopySourceSkills(detail)
        setCopySkillName(detail?.installed[0]?.name ?? "")
      })
    } else {
      setCopySourceSkills(null)
      setCopySkillName("")
    }
  }, [copySourceRef, loadAgentSkills])

  const selectedTargetSpec = (): SkillInstallTarget => (
    installTarget === "library" ? { scope: "library" } : { scope: "agent", agentRef: installTarget, enable: true }
  )

  const decidePending = async (decision: "approve" | "reject"): Promise<void> => {
    if (botId === null || pendingChange === null) return
    setDeciding(true); setError(null); setNotice(null)
    const res = await window.flybots.decideChange(botId, pendingChange.changeId, { decision, digest: pendingChange.digest })
    setDeciding(false)
    if (!res.ok) { setError(`${res.error.message} (${res.error.code})`); return }
    if (decision === "reject") {
      setPendingChange(null)
      setNotice("Cancelled — nothing was changed.")
      return
    }
    const updated = res.value.change
    if (updated.state === "applied") {
      setPendingChange(null)
      setNotice(`Applied: ${updated.summary}`)
      setSourceUrl(""); setGitRef(""); setSubdirectory(""); setInstallForce(false)
      if (addMcpOpen && tab === "mcp") {
        resetMcpForm()
        setAddMcpOpen(false)
      }
      await refresh()
      onChanged()
    } else {
      setPendingChange(null)
      setError(`Change was not applied (state: ${updated.state})${updated.outcome ? `: ${updated.outcome}` : ""}`)
    }
  }

  // ---- Skill actions ----
  const handleInstallFromUrl = async (): Promise<void> => {
    if (botId === null || sourceUrl.trim() === "") return
    setInstalling(true); setError(null); setNotice(null)
    const res = await window.flybots.installSkill({
      botId,
      target: selectedTargetSpec(),
      kind: "source",
      source: sourceUrl.trim(),
      ...(gitRef.trim() === "" ? {} : { gitRef: gitRef.trim() }),
      ...(subdirectory.trim() === "" ? {} : { subdirectory: subdirectory.trim() }),
      ...(installForce ? { force: true } : {}),
    })
    setInstalling(false)
    if (!res.ok) { setError(`${res.error.message} (${res.error.code})`); return }
    if (res.value.status === "applied") {
      setNotice(`Installed: ${res.value.change.summary}`)
      setSourceUrl(""); setGitRef(""); setSubdirectory(""); setInstallForce(false)
      await refresh(); onChanged()
    } else {
      setPendingChange(res.value.change)
    }
  }

  const handlePickLocalFolder = async (): Promise<void> => {
    if (botId === null) return
    setInstalling(true); setError(null); setNotice(null)
    const res = await window.flybots.pickLocalSkillFolder(botId, selectedTargetSpec(), installForce)
    setInstalling(false)
    if (!res.ok) { setError(`${res.error.message} (${res.error.code})`); return }
    if (res.value.status === "cancelled") return
    if (res.value.status === "applied") {
      setNotice(`Installed: ${res.value.change.summary}`)
      await refresh(); onChanged()
    } else {
      setPendingChange(res.value.change)
    }
  }

  const handleCopyFromAgent = async (fromRef: string, skillName: string, targetOverride?: SkillInstallTarget): Promise<void> => {
    if (botId === null || fromRef === "" || skillName === "") return
    setInstalling(true); setError(null); setNotice(null)
    const res = await window.flybots.installSkill({
      botId,
      target: targetOverride ?? selectedTargetSpec(),
      kind: "fromAgent",
      fromAgent: { ref: fromRef, skill: skillName },
      ...(installForce ? { force: true } : {}),
    })
    setInstalling(false)
    if (!res.ok) { setError(`${res.error.message} (${res.error.code})`); return }
    if (res.value.status === "applied") {
      setNotice(`Copied skill “${skillName}”.`)
      await refresh(); onChanged()
    } else {
      setPendingChange(res.value.change)
    }
  }

  const handleInspectSkill = async (name: string): Promise<void> => {
    if (botId === null) return
    setSkillBusy(name); setError(null)
    const res = await window.flybots.inspectLibrarySkill(botId, name)
    setSkillBusy(null)
    if (!res.ok) { setError(`${res.error.message} (${res.error.code})`); return }
    if (res.value.status === "unsupported") { setError(res.value.reason); return }
    setInspectedSkill(res.value.skill)
  }

  const handleUpdateSkill = async (name: string): Promise<void> => {
    if (botId === null) return
    setSkillBusy(name); setError(null); setNotice(null)
    const res = await window.flybots.updateLibrarySkill(botId, name)
    setSkillBusy(null)
    if (!res.ok) { setError(`${res.error.message} (${res.error.code})`); return }
    if (res.value.status === "applied") {
      setNotice(`Updated skill “${name}”.`)
      await refresh(); onChanged()
    } else {
      setPendingChange(res.value.change)
    }
  }

  const handleRemoveSkill = async (name: string): Promise<void> => {
    if (botId === null) return
    setSkillBusy(name); setConfirmRemoveSkill(null); setError(null); setNotice(null)
    const res = await window.flybots.removeLibrarySkill(botId, name)
    setSkillBusy(null)
    if (!res.ok) { setError(`${res.error.message} (${res.error.code})`); return }
    setNotice(`Removed “${name}” from the skill library.`)
    await refresh(); onChanged()
  }

  const handleDetachAgentSkill = async (ref: string, name: string): Promise<void> => {
    if (botId === null) return
    setSkillBusy(`agent:${name}`); setError(null); setNotice(null)
    const res = await window.flybots.detachAgentSkills(botId, ref, [name])
    setSkillBusy(null)
    if (!res.ok) { setError(`${res.error.message} (${res.error.code})`); return }
    setNotice(`Detached “${name}” from Agent.`)
    await loadAgentSkills(ref, setAgentSkillDetail)
    onChanged()
  }

  const handleRemoveAgentSkill = async (ref: string, name: string): Promise<void> => {
    if (botId === null) return
    setSkillBusy(`agent:${name}`); setConfirmRemoveAgentSkill(null); setError(null); setNotice(null)
    const res = await window.flybots.removeAgentSkill(botId, ref, name)
    setSkillBusy(null)
    if (!res.ok) { setError(`${res.error.message} (${res.error.code})`); return }
    setNotice(`Removed private skill “${name}” from Agent.`)
    await loadAgentSkills(ref, setAgentSkillDetail)
    onChanged()
  }

  const saveSourceHosts = async (nextHosts: string[]): Promise<void> => {
    if (botId === null) return
    setHostsBusy(true); setError(null); setNotice(null)
    const res = await window.flybots.setSkillSourceHosts(botId, nextHosts)
    setHostsBusy(false)
    if (!res.ok) { setError(`${res.error.message} (${res.error.code})`); return }
    if (res.value.status === "unsupported") { setError(res.value.reason); return }
    setSourceHosts(res.value.hosts)
    setNewHostInput("")
    setNotice("Updated allowed skill source hosts.")
  }

  // ---- MCP actions ----
  const resetMcpForm = (): void => {
    setMcpId(""); setMcpLabel(""); setMcpUrl(""); setMcpAuthKind("none")
    setMcpReadOnly(true); setMcpAllowPrivate(false); setMcpHeadersText(""); setMcpSecretHeaderNames("")
    setMcpOAuthClientId(""); setMcpOAuthScopes("")
    setMcpCommand(""); setMcpArgsText(""); setMcpCwd(""); setMcpEnvText(""); setMcpSecretEnvNames(""); setMcpSecretFilesText("")
    setMcpJsonText(""); setMcpJsonDrafts(null); setMcpJsonError(null); setMcpJsonNotice(null)
  }

  const applyJsonDraft = (draft: ParsedMcpJsonDraft): void => {
    setMcpId(draft.serverId)
    setMcpLabel(draft.label)
    if (draft.transport === "stdio") {
      setAddMcpMode("stdio")
      setMcpCommand(draft.command ?? "")
      setMcpArgsText((draft.args ?? []).join("\n"))
      setMcpCwd(draft.cwd ?? "")
      setMcpEnvText(Object.entries(draft.env ?? {}).map(([k, v]) => `${k}=${v}`).join("\n"))
      setMcpSecretEnvNames((draft.secretEnvNames ?? []).join(", "))
      setMcpSecretFilesText("")
    } else {
      setAddMcpMode("http")
      setMcpUrl(draft.url ?? "")
      setMcpAuthKind(draft.authKind ?? "none")
      setMcpAllowPrivate(draft.allowPrivate === true)
      setMcpHeadersText(Object.entries(draft.headers ?? {}).map(([k, v]) => `${k}: ${v}`).join("\n"))
      setMcpSecretHeaderNames((draft.secretHeaderNames ?? []).join(", "))
    }
    setMcpJsonNotice(draft.strippedSecrets.length > 0
      ? `Filled form for “${draft.label}”. Removed secret values (${draft.strippedSecrets.join(", ")}) — you will enter them safely in the secure window after clicking Add.`
      : `Filled form for “${draft.label}”. Review settings and click Add MCP Server.`)
  }

  const handleAddMcp = async (): Promise<void> => {
    if (botId === null) return
    const id = mcpId.trim().toLowerCase()
    const label = mcpLabel.trim() || id
    if (id === "") { setError("Server ID is required (lowercase letters, digits, hyphens)."); return }
    let payload: McpAddInput
    if (addMcpMode === "stdio") {
      if (mcpCommand.trim() === "") { setError("Command is required for a stdio MCP server."); return }
      const args = mcpArgsText.split(/\r?\n/u).map(s => s.trim()).filter(Boolean)
      const env = parseLinesToMap(mcpEnvText)
      const secretEnvNames = parseCsvList(mcpSecretEnvNames)
      const secretFiles = parseSecretFiles(mcpSecretFilesText)
      payload = {
        botId, serverId: id, label, transport: "stdio", readOnly: mcpReadOnly,
        command: mcpCommand.trim(),
        ...(args.length > 0 ? { args } : {}),
        ...(mcpCwd.trim() !== "" ? { cwd: mcpCwd.trim() } : {}),
        ...(Object.keys(env).length > 0 ? { env } : {}),
        ...(secretEnvNames.length > 0 ? { secretEnvNames } : {}),
        ...(secretFiles.length > 0 ? { secretFiles } : {}),
      }
    } else {
      if (mcpUrl.trim() === "") { setError("Server URL is required."); return }
      if (mcpAuthKind === "headers") {
        const secretNames = parseCsvList(mcpSecretHeaderNames)
        if (secretNames.length === 0) { setError("Specify at least one secret header name (e.g. X-API-Key)."); return }
        const headers = parseLinesToMap(mcpHeadersText)
        payload = {
          botId, serverId: id, label, transport: "streamable-http", url: mcpUrl.trim(),
          authKind: "headers", readOnly: mcpReadOnly, allowPrivate: mcpAllowPrivate,
          ...(Object.keys(headers).length > 0 ? { headers } : {}),
          secretHeaderNames: secretNames,
        }
      } else if (mcpAuthKind === "oauth") {
        const scopes = parseCsvList(mcpOAuthScopes)
        payload = {
          botId, serverId: id, label, transport: "streamable-http", url: mcpUrl.trim(),
          authKind: "oauth", readOnly: mcpReadOnly, allowPrivate: mcpAllowPrivate,
          ...(mcpOAuthClientId.trim() !== "" ? { clientId: mcpOAuthClientId.trim() } : {}),
          ...(scopes.length > 0 ? { scopes } : {}),
        }
      } else {
        payload = {
          botId, serverId: id, label, transport: "streamable-http", url: mcpUrl.trim(),
          authKind: mcpAuthKind, readOnly: mcpReadOnly, allowPrivate: mcpAllowPrivate,
        }
      }
    }
    setAddingMcp(true); setError(null); setNotice(null)
    const res = await window.flybots.addMcpServer(payload)
    setAddingMcp(false)
    if (!res.ok) { setError(`${res.error.message} (${res.error.code})`); return }
    if (res.value.status === "applied") {
      setNotice(`Added MCP server “${label}”. Mount it to Agents below to start using its tools.`)
      resetMcpForm(); setAddMcpOpen(false)
      await refresh(); onChanged()
    } else if (res.value.status === "needs_secret") {
      if (res.value.secure.status === "busy") setError(res.value.secure.message)
      else setNotice(`Enter the secret credentials for “${label}” in the secure window to finish setup.`)
      resetMcpForm(); setAddMcpOpen(false)
    } else {
      setPendingChange(res.value.change)
    }
  }

  const handleTestMcp = async (serverId: string): Promise<void> => {
    if (botId === null) return
    setTestResults(prev => ({ ...prev, [serverId]: { loading: true } }))
    const res = await window.flybots.testMcpServer(botId, serverId)
    if (!res.ok) {
      setTestResults(prev => ({ ...prev, [serverId]: { error: res.error.message } }))
      return
    }
    setTestResults(prev => ({ ...prev, [serverId]: { result: res.value } }))
  }

  const handleToggleMcpReadOnly = async (server: McpServerView): Promise<void> => {
    if (botId === null) return
    setMcpBusyId(server.serverId); setError(null); setNotice(null)
    const res = await window.flybots.updateMcpServer({ botId, serverId: server.serverId, readOnly: !server.readOnly })
    setMcpBusyId(null)
    if (!res.ok) { setError(`${res.error.message} (${res.error.code})`); return }
    if (res.value.status === "applied") {
      setNotice(`Updated “${server.label}” to ${!server.readOnly ? "Read-only" : "Read & Write"}.`)
      await refresh(); onChanged()
    } else {
      setPendingChange(res.value.change)
    }
  }

  const handleToggleMcpTrusted = async (server: McpServerView): Promise<void> => {
    if (botId === null) return
    setMcpBusyId(server.serverId); setError(null); setNotice(null)
    const res = await window.flybots.updateMcpServer({ botId, serverId: server.serverId, trusted: !server.trusted })
    setMcpBusyId(null)
    if (!res.ok) { setError(`${res.error.message} (${res.error.code})`); return }
    if (res.value.status === "applied") {
      setNotice(!server.trusted
        ? `Trusted “${server.label}”. Its tools now run without per-call approval.`
        : `Revoked trust for “${server.label}”. Tool calls need approval again.`)
      await refresh(); onChanged()
    } else {
      setPendingChange(res.value.change)
    }
  }

  const handleRotateMcp = async (server: McpServerView): Promise<void> => {
    if (botId === null) return
    setMcpBusyId(server.serverId); setError(null); setNotice(null)
    const res = await window.flybots.rotateMcpCredentials(botId, server.serverId)
    setMcpBusyId(null)
    if (!res.ok) { setError(`${res.error.message} (${res.error.code})`); return }
    if (res.value.status === "busy") setError(res.value.message)
    else setNotice(`Enter the new credentials for “${server.label}” in the secure window.`)
  }

  const handleRemoveMcp = async (server: McpServerView): Promise<void> => {
    if (botId === null) return
    setMcpBusyId(server.serverId); setConfirmRemoveMcp(null); setError(null); setNotice(null)
    const res = await window.flybots.removeMcpServer(botId, server.serverId)
    setMcpBusyId(null)
    if (!res.ok) { setError(`${res.error.message} (${res.error.code})`); return }
    setNotice(`Removed MCP server “${server.label}”.`)
    await refresh(); onChanged()
  }

  const openMountEditor = (server: McpServerView): void => {
    if (mountingServerId === server.serverId) { setMountingServerId(null); return }
    setMountingServerId(server.serverId)
    setMountSelection([...server.mountedAgents])
  }

  const saveMounts = async (server: McpServerView): Promise<void> => {
    if (botId === null) return
    setMcpBusyId(server.serverId); setError(null); setNotice(null)
    const res = await window.flybots.setMcpAgentMounts(botId, server.serverId, mountSelection)
    setMcpBusyId(null)
    if (!res.ok) { setError(`${res.error.message} (${res.error.code})`); return }
    if (res.value.failed.length > 0) {
      setError(`Some Agents could not be updated: ${res.value.failed.map(f => `${f.ref}: ${f.message}`).join("; ")}`)
    } else {
      setNotice(res.value.updated.length === 0
        ? "Agent mounts unchanged."
        : `Updated “${server.label}” mounts on ${res.value.updated.length} Agent${res.value.updated.length === 1 ? "" : "s"}.`)
      setMountingServerId(null)
    }
    await refresh(); onChanged()
  }

  if (bot === null || bot.kind !== "voxloom") {
    return (
      <div className="page">
        <h1>Skills &amp; MCP</h1>
        <p className="muted">Select a VoxLoom bot in the left panel to manage its Skills and MCP servers.</p>
      </div>
    )
  }

  const filteredSkills = (librarySkills ?? []).filter(skill => {
    const q = skillFilter.trim().toLowerCase()
    if (q === "") return true
    return skill.name.toLowerCase().includes(q) || skill.description.toLowerCase().includes(q)
  })

  return (
    <div className="page">
      <div className="ext-header">
        <div>
          <h1>Skills &amp; MCP</h1>
          <p className="muted">Manage reusable skills and MCP tool servers natively for {bot.name}.</p>
        </div>
        <button type="button" onClick={() => { void refresh() }}>Refresh</button>
      </div>

      <div className="ext-tabs" role="tablist" aria-label="Extensions">
        <button type="button" role="tab" aria-selected={tab === "skills"} className={tab === "skills" ? "primary" : ""} onClick={() => setTab("skills")}>
          Skills {librarySkills !== null ? `(${librarySkills.length})` : ""}
        </button>
        <button type="button" role="tab" aria-selected={tab === "mcp"} className={tab === "mcp" ? "primary" : ""} onClick={() => setTab("mcp")}>
          MCP Servers {mcpServers !== null ? `(${mcpServers.length})` : ""}
        </button>
      </div>

      {error !== null && <p className="note warn" role="alert">{error}</p>}
      {notice !== null && <p className="note" role="status">{notice}</p>}

      {pendingChange !== null && (
        <section className="card change change-confirm" role="region" aria-label="Approval required">
          <p className="card-title">Confirm change: {pendingChange.summary}</p>
          {pendingChange.items.length > 0 && (
            <ul className="bot-list ext-change-items">
              {pendingChange.items.map((item, idx) => (
                <li key={`${idx}-${item.label}`}>
                  <strong>{item.label}</strong>
                  <span className="muted"> {item.before ? `${item.before} → ` : ""}{item.after}</span>
                </li>
              ))}
            </ul>
          )}
          <div className="choices">
            <button type="button" className="primary" disabled={deciding} onClick={() => { void decidePending("approve") }}>
              {deciding ? "Applying…" : "Approve & Apply"}
            </button>
            <button type="button" className="quiet" disabled={deciding} onClick={() => { void decidePending("reject") }}>
              Cancel
            </button>
          </div>
        </section>
      )}

      {tab === "skills" && (
        <>
          {skillsUnsupported !== null && <p className="note" role="status">{skillsUnsupported}</p>}

          <section className="card" aria-label="Install skill">
            <p className="card-title">Install Skill</p>
            <div className="form">
              <label className="field">
                <span>Install to</span>
                <select value={installTarget} onChange={e => setInstallTarget(e.target.value)}>
                  <option value="library">All Agents — Account Skill Library (recommended)</option>
                  {ownedLocalAgents.map(agent => (
                    <option key={agent.ref} value={agent.ref}>Only Agent: {agent.name}</option>
                  ))}
                </select>
                <span className="muted">
                  {installTarget === "library"
                    ? "Skills in your Account Skill Library are automatically active on all of your Agents."
                    : "Installs and enables a private copy on this specific Agent only."}
                </span>
              </label>

              <div className="choices" role="tablist" aria-label="Skill source">
                <button type="button" className={installMode === "url" ? "primary" : ""} onClick={() => setInstallMode("url")}>Git / URL</button>
                <button type="button" className={installMode === "local" ? "primary" : ""} onClick={() => setInstallMode("local")}>Local Folder</button>
                <button type="button" className={installMode === "agent" ? "primary" : ""} onClick={() => setInstallMode("agent")}>From Agent</button>
                {typeof window !== "undefined" && typeof window.flybots?.marketplaceSearch === "function" && (
                  <button type="button" className={installMode === "market" ? "primary" : ""} onClick={() => setInstallMode("market")}>Marketplace</button>
                )}
              </div>

              {installMode === "url" && (
                <div className="form">
                  <label className="field">
                    <span>Repository, GitHub/GitLab link, archive (.zip/.tar.gz), or raw SKILL.md URL</span>
                    <input
                      type="text"
                      value={sourceUrl}
                      disabled={installing}
                      spellCheck={false}
                      placeholder="https://github.com/org/repo/tree/main/skills or git@host:org/repo"
                      onChange={e => setSourceUrl(e.target.value)}
                    />
                  </label>
                  <div className="choices">
                    <label className="field" style={{ flex: 1 }}>
                      <span>Subdirectory (optional)</span>
                      <input type="text" value={subdirectory} disabled={installing} spellCheck={false} placeholder="e.g. skills/my-skill or plugins/pack/skills" onChange={e => setSubdirectory(e.target.value)} />
                    </label>
                    <label className="field" style={{ flex: 1 }}>
                      <span>Git branch / tag / commit (optional)</span>
                      <input type="text" value={gitRef} disabled={installing} spellCheck={false} placeholder="e.g. main" onChange={e => setGitRef(e.target.value)} />
                    </label>
                  </div>
                  <label className="toggle">
                    <input type="checkbox" checked={installForce} disabled={installing} onChange={e => setInstallForce(e.target.checked)} />
                    <span>Replace existing skill with the same name (force)</span>
                  </label>
                  <div className="choices">
                    <button type="button" className="primary" disabled={installing || sourceUrl.trim() === ""} onClick={() => { void handleInstallFromUrl() }}>
                      {installing ? "Scanning skill source…" : "Preview & Install"}
                    </button>
                  </div>
                </div>
              )}

              {installMode === "local" && (
                <div className="form">
                  <p className="muted">
                    {isHostEnv
                      ? "Choose a local folder containing SKILL.md (or multiple skill folders). Flybots previews the skills and access levels before installing."
                      : "Local folder import requires VoxLoom in personal host-env mode. In isolated mode, use Git/URL or Marketplace."}
                  </p>
                  <label className="toggle">
                    <input type="checkbox" checked={installForce} disabled={installing} onChange={e => setInstallForce(e.target.checked)} />
                    <span>Replace existing skill with the same name (force)</span>
                  </label>
                  <div className="choices">
                    <button type="button" className="primary" disabled={installing} onClick={() => { void handlePickLocalFolder() }}>
                      {installing ? "Reading folder…" : "Choose Local Folder…"}
                    </button>
                  </div>
                </div>
              )}

              {installMode === "agent" && (
                <div className="form">
                  <p className="muted">Promote a skill an Agent built or installed locally into your shared Account Skill Library, or copy it to another Agent.</p>
                  <label className="field">
                    <span>Source Agent</span>
                    <select value={copySourceRef} onChange={e => setCopySourceRef(e.target.value)}>
                      <option value="">Select an owned Agent…</option>
                      {ownedLocalAgents.map(agent => <option key={agent.ref} value={agent.ref}>{agent.name}</option>)}
                    </select>
                  </label>
                  {copySourceSkills !== null && copySourceSkills.installed.length === 0 && (
                    <p className="muted">This Agent has no privately installed skills.</p>
                  )}
                  {copySourceSkills !== null && copySourceSkills.installed.length > 0 && (
                    <>
                      <label className="field">
                        <span>Skill to copy</span>
                        <select value={copySkillName} onChange={e => setCopySkillName(e.target.value)}>
                          {copySourceSkills.installed.map(s => (
                            <option key={s.name} value={s.name}>{s.name} ({s.level})</option>
                          ))}
                        </select>
                      </label>
                      <label className="toggle">
                        <input type="checkbox" checked={installForce} disabled={installing} onChange={e => setInstallForce(e.target.checked)} />
                        <span>Replace existing skill with the same name (force)</span>
                      </label>
                      <div className="choices">
                        <button type="button" className="primary" disabled={installing || copySkillName === ""} onClick={() => { void handleCopyFromAgent(copySourceRef, copySkillName) }}>
                          {installing ? "Preparing…" : "Preview & Copy"}
                        </button>
                      </div>
                    </>
                  )}
                </div>
              )}

              {installMode === "market" && botId !== null && typeof window !== "undefined" && typeof window.flybots?.marketplaceSearch === "function" && typeof window.flybots?.marketplaceApply === "function" && (
                <MarketplaceSkills
                  key={JSON.stringify([botId, installTarget])}
                  market={{
                    search: (query, doRefresh) => unwrap(window.flybots.marketplaceSearch({ target: { botId, ref: installTarget }, query, refresh: doRefresh })),
                    apply: (rev, packageId, entryId, enable) => unwrap(window.flybots.marketplaceApply({ target: { botId, ref: installTarget }, revision: rev, packageId, entryId, enable })),
                  }}
                  onChanged={async () => { await refresh(); onChanged() }}
                />
              )}
            </div>
          </section>

          <section className="card" aria-label="Account skill library">
            <div className="ext-row-between">
              <p className="card-title">Account Skill Library ({librarySkills?.length ?? 0})</p>
              {(librarySkills?.length ?? 0) > 3 && (
                <input type="search" value={skillFilter} placeholder="Filter skills…" onChange={e => setSkillFilter(e.target.value)} style={{ maxWidth: "200px" }} />
              )}
            </div>
            <p className="muted">Automatically visible to every local Agent you own — no manual per-Agent attachment needed.</p>
            {librarySkills === null && <p className="muted">Loading skills…</p>}
            {librarySkills !== null && filteredSkills.length === 0 && (
              <p className="muted">{librarySkills.length === 0 ? "No skills in your library yet. Install one above." : "No skills match your filter."}</p>
            )}
            {filteredSkills.length > 0 && (
              <ul className="bot-list">
                {filteredSkills.map(skill => {
                  const badge = LEVEL_BADGE[skill.level] ?? LEVEL_BADGE.read!
                  const busy = skillBusy === skill.name
                  return (
                    <li className="card" key={skill.name}>
                      <p className="card-title">
                        {skill.name}
                        <span className={`chip${badge.warn ? " chip-bad" : ""}`}>{badge.label}</span>
                        <span className="chip">Active on all Agents</span>
                      </p>
                      {skill.description !== "" && <p className="muted">{skill.description}</p>}
                      <div className="choices">
                        {bot.capabilities?.skillInspect !== false && (
                          <button type="button" disabled={busy} onClick={() => { void handleInspectSkill(skill.name) }}>Inspect</button>
                        )}
                        <button type="button" disabled={busy} onClick={() => { void handleUpdateSkill(skill.name) }}>Update</button>
                        {confirmRemoveSkill === skill.name ? (
                          <>
                            <button type="button" className="danger" disabled={busy} onClick={() => { void handleRemoveSkill(skill.name) }}>Confirm remove</button>
                            <button type="button" disabled={busy} onClick={() => setConfirmRemoveSkill(null)}>Cancel</button>
                          </>
                        ) : (
                          <button type="button" className="quiet" disabled={busy} onClick={() => setConfirmRemoveSkill(skill.name)}>Remove</button>
                        )}
                      </div>
                    </li>
                  )
                })}
              </ul>
            )}
          </section>

          {ownedLocalAgents.length > 0 && (
            <section className="card" aria-label="Agent private skills">
              <p className="card-title">Per-Agent Private Skills</p>
              <p className="muted">Inspect skills installed privately on an individual Agent, promote them to the shared library, or clear stale private copies shadowing the library.</p>
              <label className="field">
                <span>Select Agent</span>
                <select value={inspectAgentRef} onChange={e => setInspectAgentRef(e.target.value)}>
                  <option value="">Choose an Agent to inspect…</option>
                  {ownedLocalAgents.map(agent => <option key={agent.ref} value={agent.ref}>{agent.name}</option>)}
                </select>
              </label>
              {agentSkillLoading && <p className="muted">Loading Agent skills…</p>}
              {agentSkillDetail !== null && !agentSkillLoading && (
                agentSkillDetail.installed.length === 0 ? (
                  <p className="muted">{agentSkillDetail.name} has no private skills (uses {agentSkillDetail.library.length} Account Library skill{agentSkillDetail.library.length === 1 ? "" : "s"} directly).</p>
                ) : (
                  <ul className="bot-list">
                    {agentSkillDetail.installed.map(item => {
                      const busy = skillBusy === `agent:${item.name}`
                      return (
                        <li className="card" key={item.name}>
                          <p className="card-title">
                            {item.name}
                            <span className="chip">{item.level}</span>
                            <span className="chip">{item.enabled ? "Enabled" : "Installed (not enabled)"}</span>
                            {item.libraryDigestDiffers && <span className="chip chip-bad">Shadows newer library version</span>}
                          </p>
                          {item.description !== "" && <p className="muted">{item.description}</p>}
                          <p className="muted">Source: {item.source}</p>
                          <div className="choices">
                            {!item.shadowsLibrary && (
                              <button type="button" disabled={busy || installing} onClick={() => { void handleCopyFromAgent(agentSkillDetail.ref, item.name, { scope: "library" }) }}>
                                Promote to Library
                              </button>
                            )}
                            {item.enabled && (
                              <button type="button" disabled={busy} onClick={() => { void handleDetachAgentSkill(agentSkillDetail.ref, item.name) }}>Detach</button>
                            )}
                            {confirmRemoveAgentSkill === item.name ? (
                              <>
                                <button type="button" className="danger" disabled={busy} onClick={() => { void handleRemoveAgentSkill(agentSkillDetail.ref, item.name) }}>Confirm delete private copy</button>
                                <button type="button" disabled={busy} onClick={() => setConfirmRemoveAgentSkill(null)}>Cancel</button>
                              </>
                            ) : (
                              <button type="button" className="quiet" disabled={busy} onClick={() => setConfirmRemoveAgentSkill(item.name)}>
                                {item.shadowsLibrary ? "Remove shadow copy" : "Remove"}
                              </button>
                            )}
                          </div>
                        </li>
                      )
                    })}
                  </ul>
                )
              )}
            </section>
          )}

          {sourceHosts !== null && (
            <details className="card">
              <summary className="card-title" style={{ cursor: "pointer" }}>Allowed Remote Skill Hosts ({sourceHosts.length})</summary>
              <p className="muted" style={{ marginTop: "6px" }}>Git/HTTPS hostnames allowed when importing skills by URL (e.g. GitHub, GitLab, internal corporate GitLab).</p>
              <div className="choices">
                {sourceHosts.map(host => (
                  <span key={host} className="chip ext-host-chip">
                    {host}
                    {canManageHosts && (
                      <button type="button" className="quiet ext-host-remove" aria-label={`Remove ${host}`} disabled={hostsBusy} onClick={() => { void saveSourceHosts(sourceHosts.filter(h => h !== host)) }}>×</button>
                    )}
                  </span>
                ))}
              </div>
              {canManageHosts && (
                <div className="choices" style={{ marginTop: "8px" }}>
                  <input
                    type="text"
                    value={newHostInput}
                    disabled={hostsBusy}
                    spellCheck={false}
                    placeholder="e.g. gitlab.internal.company.com"
                    onChange={e => setNewHostInput(e.target.value)}
                  />
                  <button
                    type="button"
                    disabled={hostsBusy || newHostInput.trim() === ""}
                    onClick={() => {
                      const next = newHostInput.trim().toLowerCase()
                      if (sourceHosts.includes(next)) { setNewHostInput(""); return }
                      void saveSourceHosts([...sourceHosts, next])
                    }}
                  >
                    {hostsBusy ? "Saving…" : "Add host"}
                  </button>
                </div>
              )}
            </details>
          )}
        </>
      )}

      {tab === "mcp" && (
        <>
          {mcpUnsupported !== null && <p className="note" role="status">{mcpUnsupported}</p>}

          <section className="card" aria-label="Add MCP server">
            <div className="ext-row-between">
              <div>
                <p className="card-title">MCP Tool Servers ({mcpServers?.length ?? 0})</p>
                <p className="muted">Configure HTTP or local stdio MCP servers once, test their tools, and mount them onto any Agent.</p>
              </div>
              <button type="button" className={addMcpOpen ? "" : "primary"} onClick={() => { setAddMcpOpen(open => !open); setMcpJsonError(null); setMcpJsonNotice(null) }}>
                {addMcpOpen ? "Close form" : "Add MCP Server…"}
              </button>
            </div>

            {addMcpOpen && (
              <div className="form" style={{ marginTop: "12px" }}>
                <div className="choices" role="tablist" aria-label="MCP server type">
                  <button type="button" className={addMcpMode === "http" ? "primary" : ""} onClick={() => setAddMcpMode("http")}>HTTP Server</button>
                  <button type="button" className={addMcpMode === "stdio" ? "primary" : ""} disabled={!allowStdio} title={allowStdio ? undefined : "Stdio MCP requires personal host-env mode"} onClick={() => setAddMcpMode("stdio")}>Local Stdio</button>
                  <button type="button" className={addMcpMode === "json" ? "primary" : ""} onClick={() => setAddMcpMode("json")}>Paste MCP JSON</button>
                </div>

                {mcpJsonNotice !== null && <p className="note" role="status">{mcpJsonNotice}</p>}

                {addMcpMode === "json" ? (
                  <div className="form">
                    <label className="field">
                      <span>Paste Claude Desktop / Cursor / VS Code <code>mcpServers</code> JSON</span>
                      <textarea
                        rows={7}
                        value={mcpJsonText}
                        spellCheck={false}
                        placeholder={'{\n  "mcpServers": {\n    "github": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-github"], "env": { "GITHUB_PERSONAL_ACCESS_TOKEN": "..." } }\n  }\n}'}
                        onChange={e => setMcpJsonText(e.target.value)}
                      />
                    </label>
                    <p className="muted">Any token/key values in the JSON are automatically stripped here and entered safely in Flybots’ secure window.</p>
                    {mcpJsonError !== null && <p className="note warn" role="alert">{mcpJsonError}</p>}
                    <div className="choices">
                      <button type="button" className="primary" disabled={mcpJsonText.trim() === ""} onClick={() => {
                        const parsed = parseMcpServersJson(mcpJsonText)
                        if (!parsed.ok) { setMcpJsonError(parsed.error); setMcpJsonDrafts(null); return }
                        setMcpJsonError(null)
                        if (parsed.drafts.length === 1) { applyJsonDraft(parsed.drafts[0]!); setMcpJsonDrafts(null) }
                        else setMcpJsonDrafts(parsed.drafts)
                      }}>Parse JSON</button>
                    </div>
                    {mcpJsonDrafts !== null && mcpJsonDrafts.length > 1 && (
                      <ul className="bot-list">
                        {mcpJsonDrafts.map(draft => (
                          <li className="card" key={draft.serverId}>
                            <p className="card-title">{draft.label} <span className="chip">{draft.transport}</span></p>
                            {draft.strippedSecrets.length > 0 && <p className="muted">Will prompt securely for: {draft.strippedSecrets.join(", ")}</p>}
                            <button type="button" onClick={() => applyJsonDraft(draft)}>Use this server</button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                ) : (
                  <div className="form">
                    <div className="choices">
                      <label className="field" style={{ flex: 1 }}>
                        <span>Server ID (lowercase slug)</span>
                        <input type="text" value={mcpId} disabled={addingMcp} spellCheck={false} placeholder="e.g. github-mcp" onChange={e => setMcpId(e.target.value)} />
                      </label>
                      <label className="field" style={{ flex: 1 }}>
                        <span>Display label</span>
                        <input type="text" value={mcpLabel} disabled={addingMcp} placeholder="e.g. GitHub" onChange={e => setMcpLabel(e.target.value)} />
                      </label>
                    </div>

                    {addMcpMode === "http" ? (
                      <>
                        <label className="field">
                          <span>Streamable HTTP endpoint URL</span>
                          <input type="text" value={mcpUrl} disabled={addingMcp} spellCheck={false} placeholder="https://mcp.example.com/mcp" onChange={e => setMcpUrl(e.target.value)} />
                        </label>
                        <label className="field">
                          <span>Authentication</span>
                          <select value={mcpAuthKind} disabled={addingMcp} onChange={e => setMcpAuthKind(e.target.value as typeof mcpAuthKind)}>
                            <option value="none">None</option>
                            <option value="bearer">Bearer Token / API Key (entered in secure window)</option>
                            <option value="headers">Secret HTTP Headers (entered in secure window)</option>
                            <option value="oauth">OAuth 2.0 (browser sign-in)</option>
                          </select>
                        </label>
                        {mcpAuthKind === "headers" && (
                          <>
                            <label className="field">
                              <span>Secret header names (comma-separated; values entered in secure window)</span>
                              <input type="text" value={mcpSecretHeaderNames} disabled={addingMcp} spellCheck={false} placeholder="X-API-Key, X-Tenant-Secret" onChange={e => setMcpSecretHeaderNames(e.target.value)} />
                            </label>
                            <label className="field">
                              <span>Non-secret headers (optional, one per line: Name: Value)</span>
                              <textarea rows={2} value={mcpHeadersText} disabled={addingMcp} spellCheck={false} placeholder="X-Workspace: default" onChange={e => setMcpHeadersText(e.target.value)} />
                            </label>
                          </>
                        )}
                        {mcpAuthKind === "oauth" && (
                          <div className="choices">
                            <label className="field" style={{ flex: 1 }}>
                              <span>Client ID (optional)</span>
                              <input type="text" value={mcpOAuthClientId} disabled={addingMcp} spellCheck={false} onChange={e => setMcpOAuthClientId(e.target.value)} />
                            </label>
                            <label className="field" style={{ flex: 1 }}>
                              <span>Scopes (optional, comma-separated)</span>
                              <input type="text" value={mcpOAuthScopes} disabled={addingMcp} spellCheck={false} onChange={e => setMcpOAuthScopes(e.target.value)} />
                            </label>
                          </div>
                        )}
                        <label className="toggle">
                          <input type="checkbox" checked={mcpAllowPrivate} disabled={addingMcp} onChange={e => setMcpAllowPrivate(e.target.checked)} />
                          <span>Allow private / loopback address (localhost, LAN)</span>
                        </label>
                      </>
                    ) : (
                      <>
                        <label className="field">
                          <span>Command</span>
                          <input type="text" value={mcpCommand} disabled={addingMcp} spellCheck={false} placeholder="e.g. npx or uvx" onChange={e => setMcpCommand(e.target.value)} />
                        </label>
                        <label className="field">
                          <span>Arguments (one per line)</span>
                          <textarea rows={3} value={mcpArgsText} disabled={addingMcp} spellCheck={false} placeholder={"-y\n@modelcontextprotocol/server-filesystem\n/path"} onChange={e => setMcpArgsText(e.target.value)} />
                        </label>
                        <label className="field">
                          <span>Working directory (optional; leave blank for per-server default)</span>
                          <input type="text" value={mcpCwd} disabled={addingMcp} spellCheck={false} onChange={e => setMcpCwd(e.target.value)} />
                        </label>
                        <label className="field">
                          <span>Secret environment variable names (comma-separated; values entered in secure window)</span>
                          <input type="text" value={mcpSecretEnvNames} disabled={addingMcp} spellCheck={false} placeholder="GITHUB_TOKEN, OPENAI_API_KEY" onChange={e => setMcpSecretEnvNames(e.target.value)} />
                        </label>
                        <label className="field">
                          <span>Non-secret environment variables (optional, one per line: KEY=VALUE)</span>
                          <textarea rows={2} value={mcpEnvText} disabled={addingMcp} spellCheck={false} placeholder="LOG_LEVEL=info" onChange={e => setMcpEnvText(e.target.value)} />
                        </label>
                        <label className="field">
                          <span>Credential files (optional, one per line: file.json=ENV_VAR; picked in secure window)</span>
                          <textarea rows={2} value={mcpSecretFilesText} disabled={addingMcp} spellCheck={false} placeholder="gcp.json=GOOGLE_APPLICATION_CREDENTIALS" onChange={e => setMcpSecretFilesText(e.target.value)} />
                        </label>
                      </>
                    )}

                    <label className="toggle">
                      <input type="checkbox" checked={mcpReadOnly} disabled={addingMcp} onChange={e => setMcpReadOnly(e.target.checked)} />
                      <span>Read-only mode (safer; uncheck to allow write tool calls with approval)</span>
                    </label>
                    <div className="choices">
                      <button type="button" className="primary" disabled={addingMcp} onClick={() => { void handleAddMcp() }}>
                        {addingMcp ? "Adding…" : "Add MCP Server"}
                      </button>
                      <button type="button" className="quiet" disabled={addingMcp} onClick={() => { resetMcpForm(); setAddMcpOpen(false) }}>Cancel</button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </section>

          {mcpServers !== null && mcpServers.length === 0 && (
            <section className="card">
              <p className="muted">No MCP servers configured yet. Click “Add MCP Server…” above or paste a Claude/Cursor MCP JSON config.</p>
            </section>
          )}

          {mcpServers !== null && mcpServers.length > 0 && (
            <ul className="bot-list">
              {mcpServers.map(server => {
                const busy = mcpBusyId === server.serverId
                const tested = testResults[server.serverId]
                const oauthEntry = oauthEntries[server.serverId]
                const oauthConfigured = oauthEntry?.status?.configured ?? server.oauth?.configured ?? false
                const isMounting = mountingServerId === server.serverId
                return (
                  <li className="card" key={server.serverId}>
                    <p className="card-title">
                      {server.label}
                      <span className="chip">{server.transport === "stdio" ? "Stdio" : "HTTP"}</span>
                      <span className="chip">{AUTH_LABEL[server.authKind]}</span>
                      <span className={`chip${server.readOnly ? "" : " chip-bad"}`}>{server.readOnly ? "Read-only" : "Read & Write"}</span>
                      {server.authKind === "oauth" && (
                        <span className={`chip${oauthConfigured ? "" : " chip-bad"}`}>{oauthConfigured ? "OAuth connected" : "OAuth required"}</span>
                      )}
                      {server.hasCredentials && server.authKind !== "oauth" && (
                        <span className={`chip${server.credentialConfigured ? "" : " chip-bad"}`}>{server.credentialConfigured ? "Credentials saved" : "Needs credentials"}</span>
                      )}
                    </p>
                    <p className="muted">
                      <code>{server.serverId}</code>
                      {server.transport === "streamable-http" && server.host ? ` · ${server.host}${server.path ?? ""}` : ""}
                      {server.transport === "stdio" && server.command ? ` · ${server.command}${(server.args?.length ?? 0) > 0 ? ` ${server.args!.join(" ")}` : ""}` : ""}
                      {server.allowPrivate ? " · private/LAN" : ""}
                    </p>
                    <p className="muted">
                      Mounted on {server.mountedAgents.length} Agent{server.mountedAgents.length === 1 ? "" : "s"}
                      {server.mountedAgents.length > 0 ? `: ${server.mountedAgents.map(ref => ownedLocalAgents.find(a => a.ref === ref)?.name ?? ref).join(", ")}` : ""}
                    </p>

                    <div className="choices">
                      <button type="button" disabled={busy || tested?.loading === true} onClick={() => { void handleTestMcp(server.serverId) }}>
                        {tested?.loading ? "Testing…" : "Test & Tools"}
                      </button>
                      <button type="button" disabled={busy} onClick={() => openMountEditor(server)}>
                        {isMounting ? "Close mounts" : `Mount to Agents (${server.mountedAgents.length})`}
                      </button>
                      {server.authKind === "oauth" && onAuthorizeOAuth !== undefined && (
                        <button type="button" disabled={busy || oauthEntry?.busy === true} onClick={() => onAuthorizeOAuth(server.serverId)}>
                          {oauthConfigured ? "Reauthorize OAuth" : "Authorize OAuth…"}
                        </button>
                      )}
                      {server.hasCredentials && server.authKind !== "oauth" && (
                        <button type="button" disabled={busy} onClick={() => { void handleRotateMcp(server) }}>Rotate credentials…</button>
                      )}
                      <McpServerControls
                        server={server}
                        busy={busy}
                        onToggleReadOnly={() => { void handleToggleMcpReadOnly(server) }}
                        onToggleTrusted={() => { void handleToggleMcpTrusted(server) }}
                      />
                      {confirmRemoveMcp === server.serverId ? (
                        <>
                          <button type="button" className="danger" disabled={busy} onClick={() => { void handleRemoveMcp(server) }}>Confirm remove</button>
                          <button type="button" disabled={busy} onClick={() => setConfirmRemoveMcp(null)}>Cancel</button>
                        </>
                      ) : (
                        <button type="button" className="quiet" disabled={busy} onClick={() => setConfirmRemoveMcp(server.serverId)}>Remove</button>
                      )}
                    </div>

                    {tested?.error && <p className="note warn" role="alert">Test failed: {tested.error}</p>}
                    {tested?.result && (
                      <div className="ext-tool-list">
                        <p className="muted">Connected — {tested.result.tools.length} tool{tested.result.tools.length === 1 ? "" : "s"} available:</p>
                        {tested.result.tools.length > 0 && (
                          <ul>
                            {tested.result.tools.map(tool => (
                              <li key={tool.name}>
                                <code>{tool.name}</code> <span className="chip">{tool.level}</span>
                                {tool.description !== "" && <span className="muted"> — {tool.description}</span>}
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    )}

                    {isMounting && (
                      <div className="form" style={{ marginTop: "8px" }}>
                        <p className="muted">Choose which Agents can call tools from “{server.label}”:</p>
                        {ownedLocalAgents.length === 0 ? (
                          <p className="muted">No local Agents available.</p>
                        ) : (
                          <>
                            <div className="choices">
                              <button type="button" className="quiet" disabled={busy} onClick={() => setMountSelection(ownedLocalAgents.map(a => a.ref))}>Select all</button>
                              <button type="button" className="quiet" disabled={busy} onClick={() => setMountSelection([])}>Clear</button>
                            </div>
                            <div className="choices">
                              {ownedLocalAgents.map(agent => {
                                const checked = mountSelection.includes(agent.ref)
                                return (
                                  <label key={agent.ref} className="toggle">
                                    <input
                                      type="checkbox"
                                      checked={checked}
                                      disabled={busy}
                                      onChange={() => setMountSelection(prev => checked ? prev.filter(r => r !== agent.ref) : [...prev, agent.ref])}
                                    />
                                    <span>{agent.name}</span>
                                  </label>
                                )
                              })}
                            </div>
                            <div className="choices">
                              <button type="button" className="primary" disabled={busy} onClick={() => { void saveMounts(server) }}>
                                {busy ? "Saving…" : "Save mounts"}
                              </button>
                            </div>
                          </>
                        )}
                      </div>
                    )}
                  </li>
                )
              })}
            </ul>
          )}
        </>
      )}

      {inspectedSkill !== null && (
        <Modal title={`Skill: ${inspectedSkill.name}`} busy={false} onClose={() => setInspectedSkill(null)}>
          <p className="muted">{inspectedSkill.description}</p>
          <p className="muted">
            Effective level: <strong>{inspectedSkill.level}</strong>
            {inspectedSkill.declaredLevel ? ` · Declared: ${inspectedSkill.declaredLevel}` : ""}
            {` · Detected: ${inspectedSkill.detectedLevel}`}
            {` · Digest: ${inspectedSkill.digest.slice(0, 12)}`}
          </p>
          {inspectedSkill.detectedReasons.length > 0 && (
            <p className="muted">Detection notes: {inspectedSkill.detectedReasons.join("; ")}</p>
          )}
          {inspectedSkill.files.length > 0 && (
            <p className="muted">Files ({inspectedSkill.files.length}): {inspectedSkill.files.join(", ")}</p>
          )}
          <pre className="ext-code-preview">{inspectedSkill.skillMarkdown}</pre>
          <div className="choices">
            <button type="button" onClick={() => setInspectedSkill(null)}>Close</button>
          </div>
        </Modal>
      )}
    </div>
  )
}
