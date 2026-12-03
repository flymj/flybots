import { MarketplaceSkills } from "../../agent-settings/MarketplaceSkills.tsx"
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

export function VoxAgentSettings({ agent, botId, model, effort, modelNote, canAttach, canListLibrary, onRefreshAgents, onQuickFill, oauthServers, onAuthorizeOAuth }: {
  agent: AgentView
  botId: string
  model?: SettingsSelect | undefined
  effort?: SettingsSelect | undefined
  modelNote?: string | undefined
  canAttach: boolean
  canListLibrary: boolean
  onRefreshAgents(): Promise<void>
  onQuickFill?: ((prompt: string) => void) | undefined
  oauthServers: ReadonlyArray<{ serverId: string; entry?: McpOAuthEntry | undefined }>
  onAuthorizeOAuth(serverId: string): void
}) {
  const [library, setLibrary] = useState<Library>({ state: "loading", skills: [] })
  const [revision, setRevision] = useState(0)
  const [attachError, setAttachError] = useState<string | null>(null)
  const [attaching, setAttaching] = useState(false)
  const active = useRef(false)
  const attachPending = useRef(false)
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

  async function attach(name: string) {
    if (attachPending.current) return
    attachPending.current = true
    setAttaching(true)
    setAttachError(null)
    const failure = "Could not confirm that the skill was attached. Check the refreshed bindings before trying again."
    try {
      const result = await window.flybots.attachSkills(botId, agent.ref, [name])
      if (active.current) {
        if (!result.ok) setAttachError(failure)
        else if (result.value.status === "half") {
          setAttachError(result.value.reason === "list_changed"
            ? "The owner’s library or the skill proposal changed. Review the refreshed list before attaching."
            : failure)
        }
      }
    } catch {
      if (active.current) setAttachError(failure)
    } finally {
      try { await onRefreshAgents() } catch {
        if (active.current) setAttachError(failure)
      } finally {
        if (active.current) {
          setRevision(value => value + 1)
          setAttaching(false)
        }
        attachPending.current = false
      }
    }
  }

  function ask(label: string, prompt: string): SettingsCommand[] {
    return onQuickFill === undefined ? [] : [{ label, run: () => onQuickFill(prompt) }]
  }

  const skillState = library.state === "reported" && agent.skills === undefined && library.skills.length === 0
    ? "unreported" : library.state
  const skillNames = [...new Set([...(agent.skills ?? []), ...library.skills.map(skill => skill.name)])]
  const skills: SettingsItem[] = skillNames.map(name => {
    const skill = library.skills.find(row => row.name === name)
    const bound = agent.skills?.includes(name)
    return {
      id: name, name, detail: skill?.description,
      status: bound === undefined ? "Binding unreported" : bound ? "Attached" : "Available in owner’s library",
      actions: bound === true
        ? ask(`Ask to detach ${name}`, `Propose detaching the skill “${name}” from this Agent. `)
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

  const availableSkills = library.skills.filter(skill => !agent.skills?.includes(skill.name)).length
  const skillCounts = [
    agent.skills && `${agent.skills.length} attached`,
    library.state === "reported" && availableSkills > 0 && `${availableSkills} ${agent.skills ? "available" : "in library"}`,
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

  return <AgentSettingsPanel name={agent.name} backend="VoxLoom" showTitle={false} compact={botId === "voxloom" && agent.owned && agent.kind === "local"}
    model={model} effort={effort} modelNote={modelNote}
    busy={attaching} progress={attaching ? "Attaching skill…" : undefined} message={attachError}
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
      actions: [...(canListLibrary ? [{ label: "Refresh skill library", run: () => setRevision(value => value + 1) }] : []),
        ...ask("Install a skill…", "Install a skill for this Agent: ")],
    }}
    mcp={{
      state: agent.mcpServers === undefined ? "unreported" : "reported",
      summary: agent.mcpServers && `${mounted.length} mounted`,
      items: mounted.map(name => ({ id: name, name, status: "Mounted for this Agent",
        actions: ask(`Rotate credentials for ${name}`, `Rotate credentials for ${name}: `) })),
      reason: "This engine has not reported this Agent’s MCP servers. Check Settings → Engine.",
      actions: ask("Add an MCP server…", "Add an MCP server for this Agent: "),
      unavailable: onQuickFill === undefined ? "Open a conversation where this Agent can run to request an MCP change." : undefined,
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
}
