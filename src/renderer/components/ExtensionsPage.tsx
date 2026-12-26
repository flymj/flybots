// Native App-level Skills & MCP management page for VoxLoom bots (parallel to ModelsPage and NetworkPage).
// Enforces Flybots invariants:
//   - Never reads local files or paths in the renderer; local skill folder picking runs in the main process.
//   - Never sends secrets over normal IPC; credentialed MCP servers open the secure-input window automatically.
//   - Never displays callable MCP origins; shows host/path or command summaries only.
import { useCallback, useEffect, useMemo, useState } from "react"
import { MarketplaceSkills } from "../../agent-settings/MarketplaceSkills.tsx"
import { MARKETPLACE_WORDS } from "../state/marketplace-words.ts"
import {
  parseMcpServersJson,
  type AgentSkillsDetailView,
  type LibrarySkillDetailView,
  type McpAddInput,
  type McpServerView,
  type McpTestOutcome,
  type ParsedMcpJsonDraft,
  type SkillInstallTarget,
  type SkillLevel,
} from "../../shared/extensions.ts"
import type { AgentView, BotView, ChangeView, LibrarySkillView, Result } from "../../shared/model.ts"
import type { McpOAuthEntry } from "../hooks/use-mcp-oauth.ts"
import { Modal } from "./BundleDialogs.tsx"
import { EnginePicker, FeedbackLine, Pill, RemoveButton, Segments, SettingsFold, SettingsFrame, SettingsGroup, SettingsRow, SettingsSwitch, type Feedback } from "./SettingsKit.tsx"

async function unwrap<T>(call: Promise<Result<T>>): Promise<T> {
  const result = await call
  if (!result.ok) throw new Error(result.error.message)
  return result.value
}

const LEVEL_TEXT: Record<SkillLevel, string> = { read: "只读", write: "可写入", high: "高风险" }
const LevelPill = ({ level }: { level: string }) => <Pill {...(level === "read" ? {} : { tone: "warn" as const })}>{LEVEL_TEXT[level as SkillLevel] ?? level}</Pill>

const AUTH_LABEL: Record<McpServerView["authKind"], string> = { none: "不需要登录", bearer: "API 密钥", headers: "自定义请求头", oauth: "OAuth 登录" }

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
      <SettingsSwitch title="只读" detail="只能用它查询，不能改动任何东西。" checked={server.readOnly} disabled={busy} onChange={onToggleReadOnly} />
      {!server.readOnly && <SettingsSwitch title="信任这个工具" detail="打开后，Agent 用它时不再逐次问你。" checked={server.trusted} disabled={busy} onChange={onToggleTrusted} />}
    </>
  )
}

export interface ExtensionsPageProps {
  /** The engine the page is about. */
  bot: BotView | null
  engines?: readonly BotView[]
  onEngine?(id: string): void
  agents: AgentView[]
  refreshKey?: number
  oauthEntries?: Readonly<Record<string, McpOAuthEntry>>
  onAuthorizeOAuth?: ((serverId: string) => void) | undefined
  onChanged(): void
}

export function ExtensionsPage({ bot, engines = [], onEngine, agents, refreshKey = 0, oauthEntries = {}, onAuthorizeOAuth, onChanged }: ExtensionsPageProps) {
  const [tab, setTab] = useState<"skills" | "mcp">("skills")
  const [feedback, setFeedback] = useState<Feedback | null>(null)
  const setError = (text: string | null): void => setFeedback(text === null ? null : { tone: "warn", text })
  const setNotice = (text: string | null): void => setFeedback(text === null ? null : { tone: "ok", text })

  // Pending host-written Change awaiting owner decision right in this page.
  const [pendingChange, setPendingChange] = useState<ChangeView | null>(null)
  const [deciding, setDeciding] = useState(false)

  // ---- Skills state ----
  const [addSkillOpen, setAddSkillOpen] = useState(false)
  /** The skill or tool that is open: one at a time. */
  const [open, setOpen] = useState<string | null>(null)
  const toggle = (id: string): void => setOpen((current) => current === id ? null : id)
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
  /** Agents ticked for the open tool but not saved yet. */
  const [mounts, setMounts] = useState<{ serverId: string; refs: string[] } | null>(null)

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
    setDeciding(true); setFeedback(null)
    const res = await window.flybots.decideChange(botId, pendingChange.changeId, { decision, digest: pendingChange.digest })
    setDeciding(false)
    if (!res.ok) { setError(`${res.error.message} (${res.error.code})`); return }
    if (decision === "reject") {
      setPendingChange(null)
      setNotice("已取消，什么都没有改。")
      return
    }
    const updated = res.value.change
    if (updated.state === "applied") {
      setPendingChange(null)
      setNotice(`已完成：${updated.summary}`)
      setSourceUrl(""); setGitRef(""); setSubdirectory(""); setInstallForce(false)
      setAddSkillOpen(false)
      if (addMcpOpen) {
        resetMcpForm()
        setAddMcpOpen(false)
      }
      await refresh()
      onChanged()
    } else {
      setPendingChange(null)
      setError(`没有完成（${updated.state}）${updated.outcome ? `：${updated.outcome}` : ""}`)
    }
  }

  // ---- Skill actions ----
  const handleInstallFromUrl = async (): Promise<void> => {
    if (botId === null || sourceUrl.trim() === "") return
    setInstalling(true); setFeedback(null)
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
      setNotice(`已安装：${res.value.change.summary}`)
      setAddSkillOpen(false)
      setSourceUrl(""); setGitRef(""); setSubdirectory(""); setInstallForce(false)
      await refresh(); onChanged()
    } else {
      setPendingChange(res.value.change)
    }
  }

  const handlePickLocalFolder = async (): Promise<void> => {
    if (botId === null) return
    setInstalling(true); setFeedback(null)
    const res = await window.flybots.pickLocalSkillFolder(botId, selectedTargetSpec(), installForce)
    setInstalling(false)
    if (!res.ok) { setError(`${res.error.message} (${res.error.code})`); return }
    if (res.value.status === "cancelled") return
    if (res.value.status === "applied") {
      setNotice(`已安装：${res.value.change.summary}`)
      setAddSkillOpen(false)
      await refresh(); onChanged()
    } else {
      setPendingChange(res.value.change)
    }
  }

  const handleCopyFromAgent = async (fromRef: string, skillName: string, targetOverride?: SkillInstallTarget): Promise<void> => {
    if (botId === null || fromRef === "" || skillName === "") return
    setInstalling(true); setFeedback(null)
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
      setNotice(`已复制技能“${skillName}”。`)
      setAddSkillOpen(false)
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
    setSkillBusy(name); setFeedback(null)
    const res = await window.flybots.updateLibrarySkill(botId, name)
    setSkillBusy(null)
    if (!res.ok) { setError(`${res.error.message} (${res.error.code})`); return }
    if (res.value.status === "applied") {
      setNotice(`技能“${name}”已更新。`)
      await refresh(); onChanged()
    } else {
      setPendingChange(res.value.change)
    }
  }

  const handleRemoveSkill = async (name: string): Promise<void> => {
    if (botId === null) return
    setSkillBusy(name); setConfirmRemoveSkill(null); setFeedback(null)
    const res = await window.flybots.removeLibrarySkill(botId, name)
    setSkillBusy(null)
    if (!res.ok) { setError(`${res.error.message} (${res.error.code})`); return }
    setNotice(`技能“${name}”已删除。`)
    await refresh(); onChanged()
  }

  const handleDetachAgentSkill = async (ref: string, name: string): Promise<void> => {
    if (botId === null) return
    setSkillBusy(`agent:${name}`); setFeedback(null)
    const res = await window.flybots.detachAgentSkills(botId, ref, [name])
    setSkillBusy(null)
    if (!res.ok) { setError(`${res.error.message} (${res.error.code})`); return }
    setNotice(`这个 Agent 不再使用“${name}”。`)
    await loadAgentSkills(ref, setAgentSkillDetail)
    onChanged()
  }

  const handleRemoveAgentSkill = async (ref: string, name: string): Promise<void> => {
    if (botId === null) return
    setSkillBusy(`agent:${name}`); setConfirmRemoveAgentSkill(null); setFeedback(null)
    const res = await window.flybots.removeAgentSkill(botId, ref, name)
    setSkillBusy(null)
    if (!res.ok) { setError(`${res.error.message} (${res.error.code})`); return }
    setNotice(`已从这个 Agent 删除“${name}”。`)
    await loadAgentSkills(ref, setAgentSkillDetail)
    onChanged()
  }

  const saveSourceHosts = async (nextHosts: string[]): Promise<void> => {
    if (botId === null) return
    setHostsBusy(true); setFeedback(null)
    const res = await window.flybots.setSkillSourceHosts(botId, nextHosts)
    setHostsBusy(false)
    if (!res.ok) { setError(`${res.error.message} (${res.error.code})`); return }
    if (res.value.status === "unsupported") { setError(res.value.reason); return }
    setSourceHosts(res.value.hosts)
    setNewHostInput("")
    setNotice("允许的下载来源已更新。")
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
      ? `已填好“${draft.label}”。里面的密钥（${draft.strippedSecrets.join("、")}）没有保留，点“添加”后在安全窗口里输入。`
      : `已填好“${draft.label}”。检查一下，再点“添加”。`)
  }

  const handleAddMcp = async (): Promise<void> => {
    if (botId === null) return
    const id = mcpId.trim().toLowerCase()
    const label = mcpLabel.trim() || id
    if (id === "") { setError("请填写 ID，只能用小写字母、数字和连字符。"); return }
    let payload: McpAddInput
    if (addMcpMode === "stdio") {
      if (mcpCommand.trim() === "") { setError("请填写要运行的命令。"); return }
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
      if (mcpUrl.trim() === "") { setError("请填写地址。"); return }
      if (mcpAuthKind === "headers") {
        const secretNames = parseCsvList(mcpSecretHeaderNames)
        if (secretNames.length === 0) { setError("请至少填写一个保密的请求头名称，比如 X-API-Key。"); return }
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
    setAddingMcp(true); setFeedback(null)
    const res = await window.flybots.addMcpServer(payload)
    setAddingMcp(false)
    if (!res.ok) { setError(`${res.error.message} (${res.error.code})`); return }
    if (res.value.status === "applied") {
      setNotice(`已添加“${label}”。打开它，选择哪些 Agent 可以用。`)
      resetMcpForm(); setAddMcpOpen(false)
      await refresh(); onChanged()
    } else if (res.value.status === "needs_secret") {
      if (res.value.secure.status === "busy") setError(res.value.secure.message)
      else setNotice(`请在弹出的安全窗口里输入“${label}”的密钥，完成添加。`)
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
    setMcpBusyId(server.serverId); setFeedback(null)
    const res = await window.flybots.updateMcpServer({ botId, serverId: server.serverId, readOnly: !server.readOnly })
    setMcpBusyId(null)
    if (!res.ok) { setError(`${res.error.message} (${res.error.code})`); return }
    if (res.value.status === "applied") {
      setNotice(!server.readOnly ? `“${server.label}”现在是只读的。` : `“${server.label}”现在可以写入。`)
      await refresh(); onChanged()
    } else {
      setPendingChange(res.value.change)
    }
  }

  const handleToggleMcpTrusted = async (server: McpServerView): Promise<void> => {
    if (botId === null) return
    setMcpBusyId(server.serverId); setFeedback(null)
    const res = await window.flybots.updateMcpServer({ botId, serverId: server.serverId, trusted: !server.trusted })
    setMcpBusyId(null)
    if (!res.ok) { setError(`${res.error.message} (${res.error.code})`); return }
    if (res.value.status === "applied") {
      setNotice(!server.trusted
        ? `已信任“${server.label}”，Agent 用它时不再逐次问你。`
        : `不再信任“${server.label}”，Agent 用它时会先问你。`)
      await refresh(); onChanged()
    } else {
      setPendingChange(res.value.change)
    }
  }

  const handleRotateMcp = async (server: McpServerView): Promise<void> => {
    if (botId === null) return
    setMcpBusyId(server.serverId); setFeedback(null)
    const res = await window.flybots.rotateMcpCredentials(botId, server.serverId)
    setMcpBusyId(null)
    if (!res.ok) { setError(`${res.error.message} (${res.error.code})`); return }
    if (res.value.status === "busy") setError(res.value.message)
    else setNotice(`请在弹出的安全窗口里输入“${server.label}”的新密钥。`)
  }

  const handleRemoveMcp = async (server: McpServerView): Promise<void> => {
    if (botId === null) return
    setMcpBusyId(server.serverId); setConfirmRemoveMcp(null); setFeedback(null)
    const res = await window.flybots.removeMcpServer(botId, server.serverId)
    setMcpBusyId(null)
    if (!res.ok) { setError(`${res.error.message} (${res.error.code})`); return }
    setNotice(`“${server.label}”已删除。`)
    await refresh(); onChanged()
  }

  const saveMounts = async (server: McpServerView, refs: string[]): Promise<void> => {
    if (botId === null) return
    setMcpBusyId(server.serverId); setFeedback(null)
    const res = await window.flybots.setMcpAgentMounts(botId, server.serverId, refs)
    setMcpBusyId(null)
    if (!res.ok) { setError(`${res.error.message} (${res.error.code})`); return }
    if (res.value.failed.length > 0) {
      setError(`有些 Agent 没有更新成功：${res.value.failed.map(f => `${f.ref}: ${f.message}`).join("; ")}`)
    } else {
      setNotice(`能使用“${server.label}”的 Agent 已更新。`)
      setMounts(null)
    }
    await refresh(); onChanged()
  }

  if (bot === null || bot.kind !== "voxloom") {
    return <SettingsFrame title="技能与工具" intro="还没有可以管理技能和工具的引擎。">{null}</SettingsFrame>
  }

  const skills = librarySkills ?? []
  const servers = mcpServers ?? []
  const query = skillFilter.trim().toLowerCase()
  const filteredSkills = skills.filter(skill => query === "" || skill.name.toLowerCase().includes(query) || skill.description.toLowerCase().includes(query))
  const nameOf = (ref: string): string => ownedLocalAgents.find(agent => agent.ref === ref)?.name ?? ref
  const hasMarket = typeof window !== "undefined" && typeof window.flybots?.marketplaceSearch === "function" && typeof window.flybots?.marketplaceApply === "function"
  // What happened is said where the person is looking: in the dialog while one is open, else on the page.
  const inDialog = pendingChange !== null || addSkillOpen || addMcpOpen || inspectedSkill !== null
  const replaceToggle = <label className="toggle">
    <input type="checkbox" checked={installForce} disabled={installing} onChange={e => setInstallForce(e.target.checked)} />
    <span>已有同名技能时，替换它</span>
  </label>
  const closeAddSkill = (): void => { setAddSkillOpen(false); setFeedback(null) }
  const closeAddMcp = (): void => { resetMcpForm(); setAddMcpOpen(false); setFeedback(null) }

  return (
    <SettingsFrame title="技能与工具" intro="技能教 Agent 怎么做一件事，工具让它连上别的服务。" action={<>
      {onEngine !== undefined && <EnginePicker engines={engines} value={bot.id} onPick={onEngine} />}
      {tab === "skills"
      ? skillsUnsupported === null && <button type="button" className="primary" onClick={() => { setFeedback(null); setAddSkillOpen(true) }}>添加技能…</button>
      : mcpUnsupported === null && <button type="button" className="primary" onClick={() => { setFeedback(null); setAddMcpOpen(true) }}>添加工具…</button>}
    </>}>
      <Segments label="技能或工具" value={tab} onChange={(next) => { setTab(next); setFeedback(null) }} options={[
        { value: "skills", label: librarySkills === null ? "技能" : `技能 ${skills.length}` },
        { value: "mcp", label: mcpServers === null ? "工具" : `工具 ${servers.length}` },
      ]} />
      {!inDialog && <FeedbackLine feedback={feedback} />}

      {tab === "skills" && <>
        <SettingsGroup title="所有 Agent 都能用" hint="装在这里的技能，你的每个 Agent 都会自动用上。"
          action={skills.length > 6 ? <input type="search" aria-label="筛选技能" value={skillFilter} placeholder="查找技能" onChange={e => setSkillFilter(e.target.value)} /> : undefined}>
          {skillsUnsupported !== null && <p className="settings-note" role="status">{skillsUnsupported}</p>}
          {librarySkills === null && (feedback?.tone === "warn"
            ? <SettingsRow title="没有读取到技能" control={<button type="button" onClick={() => { setFeedback(null); void refresh() }}>重试</button>} />
            : <p className="settings-note">正在读取…</p>)}
          {librarySkills !== null && skillsUnsupported === null && filteredSkills.length === 0 && <p className="settings-note">{skills.length === 0 ? "还没有技能。" : "没有匹配的技能。"}</p>}
          {filteredSkills.map(skill => {
            const busy = skillBusy === skill.name
            const id = `skill:${skill.name}`
            return <SettingsFold key={skill.name} open={open === id} onToggle={() => toggle(id)} title={<>{skill.name}<LevelPill level={skill.level} /></>} detail={skill.description}>
              <div className="settings-foot">
                <span className="settings-actions"><RemoveButton label="删除" confirm="确认删除" asking={confirmRemoveSkill === skill.name} busy={busy} onAsk={(asking) => setConfirmRemoveSkill(asking ? skill.name : null)} onRemove={() => { void handleRemoveSkill(skill.name) }} /></span>
                <span className="settings-actions">
                  {bot.capabilities?.skillInspect !== false && <button type="button" disabled={busy} onClick={() => { void handleInspectSkill(skill.name) }}>查看内容</button>}
                  <button type="button" disabled={busy} onClick={() => { void handleUpdateSkill(skill.name) }}>{busy ? "请稍等…" : "更新"}</button>
                </span>
              </div>
            </SettingsFold>
          })}
        </SettingsGroup>

        {ownedLocalAgents.length > 0 && <SettingsGroup title="只给一个 Agent 用">
          <SettingsRow title="Agent" detail="查看单独装在某个 Agent 上的技能。" control={
            <select aria-label="选择 Agent" value={inspectAgentRef} onChange={e => setInspectAgentRef(e.target.value)}>
              <option value="">请选择…</option>
              {ownedLocalAgents.map(agent => <option key={agent.ref} value={agent.ref}>{agent.name}</option>)}
            </select>} />
          {agentSkillLoading && <p className="settings-note">正在读取…</p>}
          {agentSkillDetail !== null && !agentSkillLoading && agentSkillDetail.installed.length === 0 && <p className="settings-note">{agentSkillDetail.name} 没有单独安装的技能。</p>}
          {agentSkillDetail !== null && !agentSkillLoading && agentSkillDetail.installed.map(item => {
            const busy = skillBusy === `agent:${item.name}`
            const id = `agent-skill:${item.name}`
            return <SettingsFold key={item.name} open={open === id} onToggle={() => toggle(id)}
              title={<>{item.name}<LevelPill level={item.level} />{!item.enabled && <Pill>没有启用</Pill>}{item.libraryDigestDiffers && <Pill tone="warn">和共用版本不同</Pill>}</>} detail={item.description}>
              {item.shadowsLibrary && <p className="settings-item-detail">共用技能里也有它，这个 Agent 用的是自己这一份。删除后会改用共用的。</p>}
              <p className="settings-item-detail">来源：{item.source}</p>
              <div className="settings-foot">
                <span className="settings-actions"><RemoveButton label="删除" confirm="确认删除" asking={confirmRemoveAgentSkill === item.name} busy={busy} onAsk={(asking) => setConfirmRemoveAgentSkill(asking ? item.name : null)} onRemove={() => { void handleRemoveAgentSkill(agentSkillDetail.ref, item.name) }} /></span>
                <span className="settings-actions">
                  {item.enabled && <button type="button" disabled={busy} onClick={() => { void handleDetachAgentSkill(agentSkillDetail.ref, item.name) }}>停用</button>}
                  {!item.shadowsLibrary && <button type="button" disabled={busy || installing} onClick={() => { void handleCopyFromAgent(agentSkillDetail.ref, item.name, { scope: "library" }) }}>给所有 Agent 用</button>}
                </span>
              </div>
            </SettingsFold>
          })}
        </SettingsGroup>}

        {sourceHosts !== null && <SettingsGroup title="高级">
          <SettingsFold title="允许的下载来源" detail={`从网址安装技能时，只能用这 ${sourceHosts.length} 个网站。`} open={open === "hosts"} onToggle={() => toggle("hosts")}>
            <div className="settings-rows">
              {sourceHosts.map(host => <SettingsRow key={host} title={host} control={canManageHosts
                ? <button type="button" aria-label={`移除 ${host}`} disabled={hostsBusy} onClick={() => { void saveSourceHosts(sourceHosts.filter(h => h !== host)) }}>移除</button> : undefined} />)}
              {canManageHosts && <form className="model-line settings-inline" onSubmit={(event) => {
                event.preventDefault()
                const next = newHostInput.trim().toLowerCase()
                if (sourceHosts.includes(next)) { setNewHostInput(""); return }
                void saveSourceHosts([...sourceHosts, next])
              }}>
                <input type="text" aria-label="网站域名" value={newHostInput} disabled={hostsBusy} spellCheck={false} placeholder="gitlab.example.com" onChange={e => setNewHostInput(e.target.value)} />
                <button type="submit" disabled={hostsBusy || newHostInput.trim() === ""}>添加</button>
              </form>}
            </div>
          </SettingsFold>
        </SettingsGroup>}
      </>}

      {tab === "mcp" && <SettingsGroup title="MCP 工具" hint="工具添加一次，就可以分给多个 Agent。">
        {mcpUnsupported !== null && <p className="settings-note" role="status">{mcpUnsupported}</p>}
        {mcpServers === null && mcpUnsupported === null && <p className="settings-note">正在读取…</p>}
        {mcpServers !== null && servers.length === 0 && <p className="settings-note">还没有工具。可以填写地址添加，也可以直接粘贴 Claude 或 Cursor 的 MCP 配置。</p>}
        {servers.map(server => {
          const busy = mcpBusyId === server.serverId
          const tested = testResults[server.serverId]
          const oauthEntry = oauthEntries[server.serverId]
          const oauthConfigured = oauthEntry?.status?.configured ?? server.oauth?.configured ?? false
          const needsKey = server.authKind === "oauth" ? !oauthConfigured : server.hasCredentials && !server.credentialConfigured
          const id = `mcp:${server.serverId}`
          const chosen = mounts?.serverId === server.serverId ? mounts.refs : server.mountedAgents
          const mountsChanged = chosen.length !== server.mountedAgents.length || chosen.some(ref => !server.mountedAgents.includes(ref))
          return <SettingsFold key={server.serverId} open={open === id} onToggle={() => toggle(id)}
            title={<>{server.label}<Pill {...(server.readOnly ? {} : { tone: "warn" as const })}>{server.readOnly ? "只读" : server.trusted ? "可写入 · 已信任" : "可写入"}</Pill>{needsKey && <Pill tone="warn">需要登录</Pill>}</>}
            detail={server.mountedAgents.length === 0 ? "还没有 Agent 使用它" : `${server.mountedAgents.map(nameOf).join("、")} 在用`}>
            <div>
              <h3>谁可以用{ownedLocalAgents.length > 1 && <button type="button" disabled={busy} onClick={() => setMounts({ serverId: server.serverId, refs: chosen.length === ownedLocalAgents.length ? [] : ownedLocalAgents.map(a => a.ref) })}>{chosen.length === ownedLocalAgents.length ? "全不选" : "全选"}</button>}</h3>
              <div className="settings-rows">
                {ownedLocalAgents.length === 0 && <p className="settings-note">还没有 Agent。</p>}
                {ownedLocalAgents.map(agent => <div className="model-line" key={agent.ref}><label>
                  <input type="checkbox" checked={chosen.includes(agent.ref)} disabled={busy} onChange={() => setMounts({ serverId: server.serverId, refs: chosen.includes(agent.ref) ? chosen.filter(ref => ref !== agent.ref) : [...chosen, agent.ref] })} />
                  <span>{agent.name}</span>
                </label></div>)}
              </div>
              {mountsChanged && <div className="settings-modal-foot">
                <button type="button" disabled={busy} onClick={() => setMounts(null)}>放弃更改</button>
                <button type="button" className="primary" disabled={busy} onClick={() => { void saveMounts(server, chosen) }}>{busy ? "请稍等…" : "保存"}</button>
              </div>}
            </div>
            <div>
              <h3>权限</h3>
              <div className="settings-rows">
                <McpServerControls server={server} busy={busy} onToggleReadOnly={() => { void handleToggleMcpReadOnly(server) }} onToggleTrusted={() => { void handleToggleMcpTrusted(server) }} />
              </div>
            </div>
            <div>
              <h3>连接</h3>
              <div className="settings-rows">
                <SettingsRow title={server.transport === "stdio" ? "在这台电脑上运行" : "网址"} detail={<>
                  {server.transport === "stdio" ? [server.command, ...(server.args ?? [])].filter(Boolean).join(" ") : `${server.host ?? ""}${server.path ?? ""}`}{server.allowPrivate ? " · 内网地址" : ""} · ID：{server.serverId}
                </>} control={<button type="button" disabled={busy || tested?.loading === true} onClick={() => { void handleTestMcp(server.serverId) }}>{tested?.loading ? "测试中…" : "测试连接"}</button>} />
                {server.authKind === "oauth" && <SettingsRow title={AUTH_LABEL.oauth} detail={oauthConfigured ? "已登录" : "还没有登录"} control={onAuthorizeOAuth === undefined ? undefined
                  : <button type="button" disabled={busy || oauthEntry?.busy === true} onClick={() => onAuthorizeOAuth(server.serverId)}>{oauthConfigured ? "重新登录" : "登录…"}</button>} />}
                {server.hasCredentials && server.authKind !== "oauth" && <SettingsRow title={server.authKind === "none" ? "密钥" : AUTH_LABEL[server.authKind]} detail={server.credentialConfigured ? "已保存" : "还没有"}
                  control={<button type="button" disabled={busy} onClick={() => { void handleRotateMcp(server) }}>{server.credentialConfigured ? "更换…" : "填写…"}</button>} />}
              </div>
              {tested?.error && <p className="note warn" role="alert">没有连上：{tested.error}</p>}
            </div>
            {tested?.result && <div>
              <h3>连接正常，有 {tested.result.tools.length} 个可用功能</h3>
              {tested.result.tools.length > 0 && <ul className="settings-rows settings-scroll tool-list">
                {tested.result.tools.map(tool => <li key={tool.name}><code>{tool.name}</code> <LevelPill level={tool.level} />{tool.description !== "" && <span className="settings-item-detail">{tool.description}</span>}</li>)}
              </ul>}
            </div>}
            <div className="settings-foot"><span className="settings-actions"><RemoveButton label="删除工具" confirm="确认删除" asking={confirmRemoveMcp === server.serverId} busy={busy} onAsk={(asking) => setConfirmRemoveMcp(asking ? server.serverId : null)} onRemove={() => { void handleRemoveMcp(server) }} /></span></div>
          </SettingsFold>
        })}
      </SettingsGroup>}

      {addSkillOpen && pendingChange === null && <Modal title="添加技能" busy={installing} onClose={closeAddSkill}>
        <div className="settings-form">
          <label className="field"><span>给谁用</span>
            <select value={installTarget} disabled={installing} onChange={e => setInstallTarget(e.target.value)}>
              <option value="library">所有 Agent</option>
              {ownedLocalAgents.map(agent => <option key={agent.ref} value={agent.ref}>只给 {agent.name}</option>)}
            </select>
          </label>
          <Segments<typeof installMode> label="从哪里添加" value={installMode} onChange={setInstallMode} options={[
            { value: "url", label: "网址" }, { value: "local", label: "本地文件夹" }, { value: "agent", label: "其他 Agent" },
            ...(hasMarket ? [{ value: "market" as const, label: "技能市场" }] : []),
          ]} />
          <FeedbackLine feedback={feedback} />
          {installMode === "url" && <>
            <label className="field"><span>技能的网址</span>
              <input type="text" value={sourceUrl} disabled={installing} spellCheck={false} placeholder="https://github.com/org/repo/tree/main/skills" onChange={e => setSourceUrl(e.target.value)} />
              <span className="muted field-hint">可以是 GitHub、GitLab 仓库，.zip 或 .tar.gz 压缩包，也可以是 SKILL.md 文件。</span>
            </label>
            <details><summary>子目录和版本</summary>
              <label className="field"><span>子目录</span><input type="text" value={subdirectory} disabled={installing} spellCheck={false} placeholder="skills/my-skill" onChange={e => setSubdirectory(e.target.value)} /></label>
              <label className="field"><span>分支、标签或提交</span><input type="text" value={gitRef} disabled={installing} spellCheck={false} placeholder="main" onChange={e => setGitRef(e.target.value)} /></label>
            </details>
            {replaceToggle}
          </>}
          {installMode === "local" && <>
            <p className="muted">{isHostEnv ? "选一个里面有 SKILL.md 的文件夹。安装前会先让你看清楚里面有什么。" : "现在的运行方式不能读取本地文件夹，请改用网址。"}</p>
            {replaceToggle}
          </>}
          {installMode === "agent" && <>
            <label className="field"><span>从哪个 Agent 复制</span>
              <select value={copySourceRef} onChange={e => setCopySourceRef(e.target.value)}>
                <option value="">请选择…</option>
                {ownedLocalAgents.map(agent => <option key={agent.ref} value={agent.ref}>{agent.name}</option>)}
              </select>
            </label>
            {copySourceSkills !== null && copySourceSkills.installed.length === 0 && <p className="muted">它没有单独安装的技能。</p>}
            {copySourceSkills !== null && copySourceSkills.installed.length > 0 && <label className="field"><span>技能</span>
              <select value={copySkillName} onChange={e => setCopySkillName(e.target.value)}>
                {copySourceSkills.installed.map(s => <option key={s.name} value={s.name}>{s.name}（{LEVEL_TEXT[s.level]}）</option>)}
              </select>
            </label>}
            {replaceToggle}
          </>}
          {installMode === "market" && botId !== null && hasMarket && <MarketplaceSkills words={MARKETPLACE_WORDS}
            key={JSON.stringify([botId, installTarget])}
            market={{
              search: (query, doRefresh) => unwrap(window.flybots.marketplaceSearch({ target: { botId, ref: installTarget }, query, refresh: doRefresh })),
              apply: (rev, packageId, entryId, enable) => unwrap(window.flybots.marketplaceApply({ target: { botId, ref: installTarget }, revision: rev, packageId, entryId, enable })),
            }}
            onChanged={async () => { await refresh(); onChanged() }}
          />}
        </div>
        <div className="settings-modal-foot">
          <button type="button" disabled={installing} onClick={closeAddSkill}>{installMode === "market" ? "完成" : "取消"}</button>
          {installMode === "url" && <button type="button" className="primary" disabled={installing || sourceUrl.trim() === ""} onClick={() => { void handleInstallFromUrl() }}>{installing ? "正在读取…" : "下一步"}</button>}
          {installMode === "local" && <button type="button" className="primary" disabled={installing || !isHostEnv} onClick={() => { void handlePickLocalFolder() }}>{installing ? "正在读取…" : "选择文件夹…"}</button>}
          {installMode === "agent" && <button type="button" className="primary" disabled={installing || copySkillName === ""} onClick={() => { void handleCopyFromAgent(copySourceRef, copySkillName) }}>{installing ? "请稍等…" : "下一步"}</button>}
        </div>
      </Modal>}

      {addMcpOpen && pendingChange === null && <Modal title="添加工具" busy={addingMcp} onClose={closeAddMcp}>
        <div className="settings-form">
          <Segments label="工具类型" value={addMcpMode} onChange={(mode) => { setAddMcpMode(mode); setMcpJsonError(null) }} options={[
            { value: "http", label: "网址" }, { value: "stdio", label: "本机命令", disabled: !allowStdio, ...(allowStdio ? {} : { title: "现在的运行方式不能在本机运行命令" }) }, { value: "json", label: "粘贴配置" },
          ]} />
          <FeedbackLine feedback={feedback} />
          {mcpJsonNotice !== null && <p className="muted" role="status">{mcpJsonNotice}</p>}
          {addMcpMode === "json" ? <>
            <label className="field"><span>Claude、Cursor 或 VS Code 的 <code>mcpServers</code> 配置</span>
              <textarea rows={8} value={mcpJsonText} spellCheck={false}
                placeholder={'{\n  "mcpServers": {\n    "github": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-github"] }\n  }\n}'}
                onChange={e => setMcpJsonText(e.target.value)} />
              <span className="muted field-hint">配置里的密钥不会保留，下一步在安全窗口里输入。</span>
            </label>
            {mcpJsonError !== null && <p className="note warn" role="alert">{mcpJsonError}</p>}
            {mcpJsonDrafts !== null && mcpJsonDrafts.length > 1 && <div className="settings-rows">
              {mcpJsonDrafts.map(draft => <SettingsRow key={draft.serverId} title={draft.label} detail={draft.transport === "stdio" ? "本机命令" : "网址"} control={<button type="button" onClick={() => applyJsonDraft(draft)}>用这个</button>} />)}
            </div>}
          </> : <>
            <label className="field"><span>名称</span><input type="text" value={mcpLabel} disabled={addingMcp} placeholder="GitHub" onChange={e => setMcpLabel(e.target.value)} /></label>
            <label className="field"><span>ID</span><input type="text" value={mcpId} disabled={addingMcp} spellCheck={false} placeholder="github" onChange={e => setMcpId(e.target.value)} /><span className="muted field-hint">小写字母、数字和连字符，添加后不能改。</span></label>
            {addMcpMode === "http" ? <>
              <label className="field"><span>地址</span><input type="text" value={mcpUrl} disabled={addingMcp} spellCheck={false} placeholder="https://mcp.example.com/mcp" onChange={e => setMcpUrl(e.target.value)} /></label>
              <label className="field"><span>登录方式</span>
                <select value={mcpAuthKind} disabled={addingMcp} onChange={e => setMcpAuthKind(e.target.value as typeof mcpAuthKind)}>
                  {(["none", "bearer", "headers", "oauth"] as const).map(kind => <option key={kind} value={kind}>{AUTH_LABEL[kind]}</option>)}
                </select>
                {(mcpAuthKind === "bearer" || mcpAuthKind === "headers") && <span className="muted field-hint">密钥在下一步的安全窗口里输入。</span>}
              </label>
              {mcpAuthKind === "headers" && <>
                <label className="field"><span>保密的请求头名称，用逗号分隔</span><input type="text" value={mcpSecretHeaderNames} disabled={addingMcp} spellCheck={false} placeholder="X-API-Key, X-Tenant-Secret" onChange={e => setMcpSecretHeaderNames(e.target.value)} /></label>
                <label className="field"><span>其他请求头，每行一个（可不填）</span><textarea rows={2} value={mcpHeadersText} disabled={addingMcp} spellCheck={false} placeholder="X-Workspace: default" onChange={e => setMcpHeadersText(e.target.value)} /></label>
              </>}
              {mcpAuthKind === "oauth" && <>
                <label className="field"><span>Client ID（可不填）</span><input type="text" value={mcpOAuthClientId} disabled={addingMcp} spellCheck={false} onChange={e => setMcpOAuthClientId(e.target.value)} /></label>
                <label className="field"><span>权限范围，用逗号分隔（可不填）</span><input type="text" value={mcpOAuthScopes} disabled={addingMcp} spellCheck={false} onChange={e => setMcpOAuthScopes(e.target.value)} /></label>
              </>}
              <label className="toggle"><input type="checkbox" checked={mcpAllowPrivate} disabled={addingMcp} onChange={e => setMcpAllowPrivate(e.target.checked)} /><span>这是本机或内网地址</span></label>
            </> : <>
              <label className="field"><span>命令</span><input type="text" value={mcpCommand} disabled={addingMcp} spellCheck={false} placeholder="npx" onChange={e => setMcpCommand(e.target.value)} /></label>
              <label className="field"><span>参数，每行一个</span><textarea rows={3} value={mcpArgsText} disabled={addingMcp} spellCheck={false} placeholder={"-y\n@modelcontextprotocol/server-filesystem\n/path"} onChange={e => setMcpArgsText(e.target.value)} /></label>
              <label className="field"><span>密钥的环境变量名，用逗号分隔</span><input type="text" value={mcpSecretEnvNames} disabled={addingMcp} spellCheck={false} placeholder="GITHUB_TOKEN" onChange={e => setMcpSecretEnvNames(e.target.value)} /><span className="muted field-hint">密钥在下一步的安全窗口里输入。</span></label>
              <details><summary>更多选项</summary>
                <label className="field"><span>工作目录</span><input type="text" value={mcpCwd} disabled={addingMcp} spellCheck={false} onChange={e => setMcpCwd(e.target.value)} /></label>
                <label className="field"><span>其他环境变量，每行一个</span><textarea rows={2} value={mcpEnvText} disabled={addingMcp} spellCheck={false} placeholder="LOG_LEVEL=info" onChange={e => setMcpEnvText(e.target.value)} /></label>
                <label className="field"><span>密钥文件，每行一个</span><textarea rows={2} value={mcpSecretFilesText} disabled={addingMcp} spellCheck={false} placeholder="gcp.json=GOOGLE_APPLICATION_CREDENTIALS" onChange={e => setMcpSecretFilesText(e.target.value)} /><span className="muted field-hint">写成“文件名=环境变量名”，文件在安全窗口里选。</span></label>
              </details>
            </>}
            <label className="toggle"><input type="checkbox" checked={mcpReadOnly} disabled={addingMcp} onChange={e => setMcpReadOnly(e.target.checked)} /><span>只读：只能查询，不能改动任何东西</span></label>
          </>}
        </div>
        <div className="settings-modal-foot">
          <button type="button" disabled={addingMcp} onClick={closeAddMcp}>取消</button>
          {addMcpMode === "json"
            ? <button type="button" className="primary" disabled={mcpJsonText.trim() === ""} onClick={() => {
              const parsed = parseMcpServersJson(mcpJsonText)
              if (!parsed.ok) { setMcpJsonError(parsed.error); setMcpJsonDrafts(null); return }
              setMcpJsonError(null)
              if (parsed.drafts.length === 1) { applyJsonDraft(parsed.drafts[0]!); setMcpJsonDrafts(null) }
              else setMcpJsonDrafts(parsed.drafts)
            }}>下一步</button>
            : <button type="button" className="primary" disabled={addingMcp} onClick={() => { void handleAddMcp() }}>{addingMcp ? "请稍等…" : "添加"}</button>}
        </div>
      </Modal>}

      {pendingChange !== null && <Modal title="确认更改" busy={deciding} onClose={() => { void decidePending("reject") }}>
        <FeedbackLine feedback={feedback} />
        <p>{pendingChange.summary}</p>
        {pendingChange.items.length > 0 && <div className="settings-rows">
          {pendingChange.items.map((item, idx) => <SettingsRow key={`${idx}-${item.label}`} title={item.label} detail={`${item.before ? `${item.before} → ` : ""}${item.after}`} />)}
        </div>}
        <div className="settings-modal-foot">
          <button type="button" disabled={deciding} onClick={() => { void decidePending("reject") }}>取消</button>
          <button type="button" className="primary" disabled={deciding} onClick={() => { void decidePending("approve") }}>{deciding ? "请稍等…" : "确认"}</button>
        </div>
      </Modal>}

      {inspectedSkill !== null && <Modal title={inspectedSkill.name} busy={false} onClose={() => setInspectedSkill(null)}>
        <p>{inspectedSkill.description}</p>
        <p className="muted">
          权限：{LEVEL_TEXT[inspectedSkill.level]}
          {inspectedSkill.declaredLevel ? ` · 技能自己声明：${LEVEL_TEXT[inspectedSkill.declaredLevel]}` : ""}
          {` · 检测结果：${LEVEL_TEXT[inspectedSkill.detectedLevel]}`}
          {` · 版本 ${inspectedSkill.digest.slice(0, 12)}`}
        </p>
        {inspectedSkill.detectedReasons.length > 0 && <p className="muted">检测依据：{inspectedSkill.detectedReasons.join("；")}</p>}
        {inspectedSkill.files.length > 0 && <p className="muted">{inspectedSkill.files.length} 个文件：{inspectedSkill.files.join("、")}</p>}
        <pre className="ext-code-preview">{inspectedSkill.skillMarkdown}</pre>
        <div className="settings-modal-foot"><button type="button" onClick={() => setInspectedSkill(null)}>关闭</button></div>
      </Modal>}
    </SettingsFrame>
  )
}
