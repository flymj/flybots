import { MarketplaceSkills } from "../../agent-settings/MarketplaceSkills.tsx"
import type { McpServerView } from "../../shared/extensions.ts"
import type { Result } from "../../shared/model.ts"
import { useEffect, useRef, useState } from "react"
import { AgentSettingsPanel, type SettingsCommand, type SettingsItem, type SettingsSection, type SettingsSelect } from "../../agent-settings/AgentSettingsPanel.tsx"
import { engineWords } from "../../shared/engine-words.ts"
import type { AgentView, LibrarySkillView } from "../../shared/model.ts"
import type { McpOAuthEntry } from "../hooks/use-mcp-oauth.ts"

async function unwrap<T>(call: Promise<Result<T>>): Promise<T> {
  const result = await call
  if (!result.ok) throw new Error(result.error.message)
  return result.value
}

type Library = { state: SettingsSection["state"]; skills: LibrarySkillView[]; reason?: string }

export function VoxAgentSettings({ agent, botId, model, effort, modelNote, canAttach, canListLibrary, onRefreshAgents, onQuickFill, onOpenExtensions, oauthServers, onAuthorizeOAuth, onDelete }: {
  agent: AgentView
  botId: string
  model?: SettingsSelect | undefined
  effort?: SettingsSelect | undefined
  modelNote?: string | undefined
  canAttach: boolean
  canListLibrary: boolean
  onRefreshAgents(): Promise<void>
  onQuickFill?: ((prompt: string) => void) | undefined
  onOpenExtensions?: (() => void) | undefined
  oauthServers: ReadonlyArray<{ serverId: string; entry?: McpOAuthEntry | undefined }>
  onAuthorizeOAuth(serverId: string): void
  onDelete?: (() => Promise<string | null>) | undefined
}) {
  const [library, setLibrary] = useState<Library>({ state: "loading", skills: [] })
  const [accountMcp, setAccountMcp] = useState<McpServerView[] | null>(null)
  const [revision, setRevision] = useState(0)
  const [actionError, setActionError] = useState<string | null>(null)
  const [actionProgress, setActionProgress] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const active = useRef(false)
  const opPending = useRef(false)
  const libraryUnavailable = engineWords("This engine does not report its skill library. Update the engine (voxloom update), or ask the Agent about available skills.")

  useEffect(() => {
    active.current = true
    return () => { active.current = false }
  }, [])
  useEffect(() => {
    if (!canListLibrary) {
      setLibrary({ state: "unreported", skills: [], reason: libraryUnavailable })
      return
    }
    let current = true
    setLibrary({ state: "loading", skills: [] })
    void window.flybots.librarySkills(botId).then(result => {
      if (!current) return
      if (!result.ok) setLibrary({ state: "failed", skills: [], reason: "Could not read the owner’s library. Check the engine connection and refresh the list." })
      else if (result.value.status === "unsupported") setLibrary({ state: "unreported", skills: [], reason: engineWords(result.value.reason) })
      else setLibrary({ state: "reported", skills: result.value.skills })
    }, () => {
      if (current) setLibrary({ state: "failed", skills: [], reason: "Could not read the owner’s library. Check the engine connection and refresh the list." })
    })
    return () => { current = false }
  }, [botId, canListLibrary, libraryUnavailable, revision])

  useEffect(() => {
    if (typeof window.flybots.listMcpServers !== "function") {
      setAccountMcp(null)
      return
    }
    let current = true
    void window.flybots.listMcpServers(botId).then(result => {
      if (!current) return
      if (result.ok && result.value.status === "ok") setAccountMcp(result.value.servers)
      else setAccountMcp(null)
    }, () => {
      if (current) setAccountMcp(null)
    })
    return () => { current = false }
  }, [botId, revision])

  async function runExclusive(progressText: string, failureText: string, work: () => Promise<string | null>) {
    if (opPending.current) return
    opPending.current = true
    setBusy(true)
    setActionProgress(progressText)
    setActionError(null)
    try {
      const err = await work()
      if (active.current && err !== null) setActionError(err)
    } catch (error) {
      if (active.current) setActionError(error instanceof Error ? error.message : failureText)
    } finally {
      try { await onRefreshAgents() } catch {
        if (active.current) setActionError(failureText)
      } finally {
        if (active.current) {
          setRevision(value => value + 1)
          setBusy(false)
          setActionProgress(null)
        }
        opPending.current = false
      }
    }
  }

  async function attach(name: string) {
    const failure = "Could not confirm that the skill was attached. Check the refreshed bindings before trying again."
    await runExclusive("Attaching skill…", failure, async () => {
      const result = await window.flybots.attachSkills(botId, agent.ref, [name])
      if (!result.ok) return failure
      if (result.value.status === "half") {
        return result.value.reason === "list_changed"
          ? "The owner’s library or the skill proposal changed. Review the refreshed list before attaching."
          : failure
      }
      return null
    })
  }

  async function detach(name: string) {
    const failure = `Could not detach “${name}”. Refresh and try again.`
    await runExclusive(`Detaching ${name}…`, failure, async () => {
      const result = await window.flybots.detachAgentSkills(botId, agent.ref, [name])
      return result.ok ? null : result.error.message
    })
  }

  async function toggleMcpMount(server: McpServerView, mount: boolean) {
    const failure = `Could not ${mount ? "mount" : "unmount"} “${server.label}”.`
    await runExclusive(`${mount ? "Mounting" : "Unmounting"} ${server.label}…`, failure, async () => {
      const next = mount
        ? [...new Set([...server.mountedAgents, agent.ref])]
        : server.mountedAgents.filter(ref => ref !== agent.ref)
      const result = await window.flybots.setMcpAgentMounts(botId, server.serverId, next)
      if (!result.ok) return result.error.message
      if (result.value.failed.length > 0) return result.value.failed[0]!.message
      return null
    })
  }

  async function rotateMcp(serverId: string) {
    const failure = `Could not open secure window for “${serverId}”.`
    await runExclusive(`Opening credential rotation for ${serverId}…`, failure, async () => {
      const result = await window.flybots.rotateMcpCredentials(botId, serverId)
      if (!result.ok) return result.error.message
      if (result.value.status === "busy") return result.value.message
      return null
    })
  }

  function ask(label: string, prompt: string): SettingsCommand[] {
    return onQuickFill === undefined ? [] : [{ label, run: () => onQuickFill(prompt) }]
  }

  const canDetachDirect = typeof window.flybots.detachAgentSkills === "function"
  const canManageMcpDirect = typeof window.flybots.setMcpAgentMounts === "function"
  const canRotateMcpDirect = typeof window.flybots.rotateMcpCredentials === "function"

  const skillState = library.state === "reported" && agent.skills === undefined && library.skills.length === 0
    ? "unreported" : library.state
  const skillNames = [...new Set([...(agent.skills ?? []), ...library.skills.map(skill => skill.name)])]
  const skills: SettingsItem[] = skillNames.map(name => {
    const skill = library.skills.find(row => row.name === name)
    const bound = agent.skills?.includes(name)
    return {
      id: name, name, detail: skill?.description,
      status: bound === undefined ? "Binding unreported" : bound ? "Attached" : "Active via owner’s library",
      actions: bound === true
        ? (canDetachDirect
          ? [{ label: `Detach ${name}`, run: () => { void detach(name) } }]
          : ask(`Ask to detach ${name}`, `Propose detaching the skill “${name}” from this Agent. `))
        : bound === false && skill !== undefined && canAttach
          ? [{ label: `Attach ${name}`, run: () => { void attach(name) } }]
          : [],
    }
  })

  const mounted = agent.mcpServers ?? []
  const oauth = oauthServers.filter(row => mounted.includes(row.serverId))
  function connectionStatus(entry: McpOAuthEntry | undefined) {
    if (entry?.status?.status === "pending") return "Authorization pending"
    if (entry?.status?.configured === true) return "Credential configured · tool access unverified"
    if (entry?.status?.status === "expired") return "Authorization expired"
    if (entry?.status?.status === "failed") return "Authorization failed"
    return entry?.status === null || entry?.status === undefined ? "Authorization state unreported" : "Needs authorization"
  }
  const connections = oauth.map(({ serverId, entry }) => ({
    id: serverId,
    name: serverId,
    status: connectionStatus(entry),
    error: entry?.error,
    actions: [{ label: entry?.status?.configured === true ? `Reauthorize ${serverId}` : `Authorize ${serverId}`,
      disabled: entry?.busy === true || entry?.status?.status === "pending", run: () => onAuthorizeOAuth(serverId) }],
  }))

  const mcpItems: SettingsItem[] = accountMcp !== null
    ? accountMcp.map(server => {
      const isMounted = mounted.includes(server.serverId)
      const actions: SettingsCommand[] = []
      if (canManageMcpDirect) {
        actions.push({ label: isMounted ? `Unmount ${server.serverId}` : `Mount ${server.serverId}`, run: () => { void toggleMcpMount(server, !isMounted) } })
      }
      if (server.hasCredentials && server.authKind !== "oauth") {
        actions.push(...(canRotateMcpDirect
          ? [{ label: `Rotate credentials for ${server.serverId}`, run: () => { void rotateMcp(server.serverId) } }]
          : ask(`Rotate credentials for ${server.serverId}`, `Rotate credentials for ${server.serverId}: `)))
      }
      return {
        id: server.serverId,
        name: server.label === server.serverId ? server.serverId : `${server.label} (${server.serverId})`,
        status: `${isMounted ? "Mounted for this Agent" : "Not mounted"} · ${server.transport === "stdio" ? "Stdio" : "HTTP"} · ${server.readOnly ? "Read-only" : "Read & Write"}`,
        actions,
      }
    })
    : mounted.map(name => ({
      id: name,
      name,
      status: "Mounted for this Agent",
      actions: canRotateMcpDirect
        ? [{ label: `Rotate credentials for ${name}`, run: () => { void rotateMcp(name) } }]
        : ask(`Rotate credentials for ${name}`, `Rotate credentials for ${name}: `),
    }))

  const availableSkills = library.skills.filter(skill => !agent.skills?.includes(skill.name)).length
  const skillCounts = [
    agent.skills && `${agent.skills.length} attached`,
    library.state === "reported" && availableSkills > 0 && `${availableSkills} in library`,
  ].filter(Boolean).join(" · ")
  const authorization = { issues: 0, pending: 0, configured: 0, unknown: 0, needed: 0 }
  for (const { entry } of oauth) {
    const status = entry?.status
    if (entry?.error || status?.status === "failed" || status?.status === "expired") authorization.issues++
    else if (status?.status === "pending") authorization.pending++
    else if (status?.configured) authorization.configured++
    else if (status == null) authorization.unknown++
    else authorization.needed++
  }
  const connectionSummary = [
    authorization.issues && `${authorization.issues} with issues`,
    authorization.needed && `${authorization.needed} need authorization`,
    authorization.pending && `${authorization.pending} pending`,
    authorization.unknown && `${authorization.unknown} unreported`,
    authorization.configured && `${authorization.configured} configured`,
  ].filter(Boolean).join(" · ")

  async function handleDelete() {
    if (onDelete === undefined || opPending.current) return
    opPending.current = true
    setBusy(true)
    setActionProgress(`Deleting ${agent.name}…`)
    setActionError(null)
    try {
      const err = await onDelete()
      if (active.current && err !== null) {
        setActionError(err)
        setConfirmDelete(false)
      }
    } catch (error) {
      if (active.current) {
        setActionError(error instanceof Error ? error.message : "Could not delete this Agent.")
        setConfirmDelete(false)
      }
    } finally {
      if (active.current) {
        setBusy(false)
        setActionProgress(null)
      }
      opPending.current = false
    }
  }

  return <>
    <AgentSettingsPanel name={agent.name} backend="VoxLoom" showTitle={false} compact={botId === "voxloom" && agent.owned && agent.kind === "local"}
      model={model} effort={effort} modelNote={modelNote}
      busy={busy} progress={actionProgress ?? undefined} message={actionError}
      skills={{
        state: skillState,
        summary: skillCounts,
        items: skills,
        footer: typeof window.flybots.marketplaceSearch === "function" && typeof window.flybots.marketplaceApply === "function" && <MarketplaceSkills
          key={JSON.stringify([botId, agent.ref])}
          market={{
            search: (query, refresh) => unwrap(window.flybots.marketplaceSearch({ target: { botId, ref: agent.ref }, query, refresh })),
            apply: (marketRevision, packageId, entryId, enable) => unwrap(window.flybots.marketplaceApply({ target: { botId, ref: agent.ref }, revision: marketRevision, packageId, entryId, enable })),
          }}
          onChanged={async () => {
            setRevision(value => value + 1)
            await onRefreshAgents()
          }} />,
        reason: library.reason ?? (agent.skills === undefined ? "The engine has not reported this Agent’s skill bindings. Check Settings → Engine." : undefined),
        unavailable: agent.skills === undefined && skillNames.length > 0 ? "The engine has not reported this Agent’s skill bindings. Check Settings → Engine."
          : !canAttach ? "Direct attachment requires the engine’s Changes capability. Ask the Agent to propose the change from chat." : undefined,
        actions: [
          ...(onOpenExtensions !== undefined ? [{ label: "Manage Skills & MCP…", run: onOpenExtensions }] : []),
          ...(canListLibrary ? [{ label: "Refresh skill library", run: () => setRevision(value => value + 1) }] : []),
          ...ask("Install a skill via chat…", "Install a skill for this Agent: "),
        ],
      }}
      mcp={{
        state: agent.mcpServers === undefined && accountMcp === null ? "unreported" : "reported",
        summary: agent.mcpServers && `${mounted.length} mounted${accountMcp !== null && accountMcp.length > mounted.length ? ` · ${accountMcp.length} configured` : ""}`,
        items: mcpItems,
        reason: "This engine has not reported this Agent’s MCP servers. Check Settings → Engine.",
        actions: [
          ...(onOpenExtensions !== undefined ? [{ label: "Manage MCP Servers…", run: onOpenExtensions }] : []),
          ...ask("Add an MCP server via chat…", "Add an MCP server for this Agent: "),
        ],
        unavailable: onOpenExtensions === undefined && onQuickFill === undefined ? "Open a conversation where this Agent can run to request an MCP change." : undefined,
      }}
      webFetch={{
        state: "unreported", items: [],
        reason: "This engine does not report a WebFetch setting for this Agent. Check public URL access in chat. Fetch-service credentials and browser sign-in have separate scopes.",
        actions: ask("Ask about web access", "What public WebFetch or browser tools are available to this Agent? "),
      }}
      connections={{
        state: connections.length > 0 ? "reported" : "unreported", items: connections,
        summary: connectionSummary,
        reason: "No OAuth status is available for this Agent’s mounted servers. Ask the Agent to propose a connection; credentials are entered in the secure window when requested.",
        actions: ask("Configure integrations…", "Configure integrations and search keys: "),
      }}
    />
    {onDelete !== undefined && (
      <section className="agent-settings-section agent-settings-danger" aria-label="Delete Agent">
        <h4>危险操作</h4>
        {!confirmDelete ? (
          <button type="button" className="danger-quiet" disabled={busy} onClick={() => setConfirmDelete(true)}>
            删除此 Agent…
          </button>
        ) : (
          <div role="alertdialog" aria-label="确认删除 Agent" className="note warn">
            <p>确认永久删除「{agent.name}」？删除后将一并清理其定时任务、授权和配置，且无法恢复。</p>
            <div className="choices">
              <button type="button" className="danger" disabled={busy} onClick={() => { void handleDelete() }}>
                {busy ? "删除中…" : "确认删除"}
              </button>
              <button type="button" disabled={busy} onClick={() => setConfirmDelete(false)}>取消</button>
            </div>
          </div>
        )}
      </section>
    )}
  </>
}
