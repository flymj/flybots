import { engineWords } from "../../shared/engine-words.ts"
import { useEffect, useState } from "react"
import { builtinAgentIcon } from "../../shared/agent-icons.ts"
import type { AgentA2aSummaryView, AgentView, ScheduleView } from "../../shared/model.ts"
import type { McpOAuthEntry } from "../hooks/use-mcp-oauth.ts"
import type { PersonalMemoryApi } from "../hooks/use-personal-memory.ts"
import type { ModelOption } from "../state/agent-model.ts"
import { IconPicker } from "./NewAgentDialog.tsx"
import { AgentAvatar } from "./AgentAvatar.tsx"
import { PersonalMemoryDrawer } from "./PersonalMemoryDrawer.tsx"

/**
 * The conversation's title bar: the Agent with its icon (press it to pick another; only where the app keeps icons), and whether this chat
 * may manage VoxLoom (design D5). An A2A bot has no such affordance.
 */
/** The Agent's model as the header offers it (state/agent-model.ts): the choices, the current value, and the outcome of the last pick. */
export interface HeaderModelProps { options: ModelOption[]; value: string; busy: boolean; error: string | null; onPick(value: string): void }
/** The Agent's thinking effort, offered only when its model has levels (state/agent-effort.ts). Same shape as the model's. */
export interface HeaderEffortProps { options: ModelOption[]; value: string; busy: boolean; error: string | null; /** Why levels or "Off" are missing for this model. */ note?: string; onPick(value: string): void }
/** Read-only Agent capability & schedule summary drawer with quick-fill actions for the composer. */
export interface HeaderCapabilitiesProps {
  skills?: string[] | undefined
  mcpServers?: string[] | undefined
  workspaceCount?: number | undefined
  schedules: ScheduleView[]
  schedulesSupported: boolean
  schedulesError: string | null
  onQuickFill?: ((prompt: string) => void) | undefined
  oauthServers?: Array<{ serverId: string; entry?: McpOAuthEntry | undefined }> | undefined
  onAuthorizeOAuth?: ((serverId: string) => void) | undefined
}
/** Honest provider summary & actions for a first-class remote `kind: "a2a"` Agent. */
export interface HeaderRemoteA2aProps {
  summary: AgentA2aSummaryView
  busy: boolean
  error: string | null
  onRefresh(): void
  onRemove(): void
}

/** The toggle always names what it opens, with counts where the engine reports them: the same words on every machine. */
function capabilitiesSummary(cap: HeaderCapabilitiesProps): string {
  const count = (list: readonly unknown[] | undefined): string => (list === undefined ? "" : ` ${list.length}`)
  return `Skills${count(cap.skills)} · MCP${count(cap.mcpServers)} · Routines${cap.schedulesSupported ? ` ${cap.schedules.length}` : ""}`
}

export function ConversationHeader({ agentName, agentRef, icon, onIcon, model, effort, capabilities, memory, remoteA2a, publicProfile }: { agentName: string | null; agentRef?: string | undefined; icon?: string | undefined; onIcon?: ((icon: string) => void) | undefined; model?: HeaderModelProps | undefined; effort?: HeaderEffortProps | undefined; capabilities?: HeaderCapabilitiesProps | undefined; memory?: PersonalMemoryApi | undefined; remoteA2a?: HeaderRemoteA2aProps | undefined; publicProfile?: AgentView["publicProfile"] }) {
  const [picking, setPicking] = useState(false)
  const [openCaps, setOpenCaps] = useState(false)
  const [openMemory, setOpenMemory] = useState(false)
  const [openRemote, setOpenRemote] = useState(false)
  const [confirmRemove, setConfirmRemove] = useState(false)
  useEffect(() => { setPicking(false); setOpenCaps(false); setOpenMemory(false); setOpenRemote(false); setConfirmRemove(false) }, [agentRef])
  const shown = builtinAgentIcon(icon, agentRef ?? agentName ?? "")
  const memoryCount = memory?.data?.supported === true ? memory.data.agent.length + memory.data.person.length : null
  return (
    <header className="conversation-header" onKeyDown={(event) => { if (event.key === "Escape") { setPicking(false); setOpenCaps(false); setOpenMemory(false); setOpenRemote(false); setConfirmRemove(false) } }}>
      {agentName !== null && (onIcon === undefined
        ? <span className="header-icon"><AgentAvatar icon={shown} /></span>
        : <button className="header-icon" aria-label="Change icon" aria-expanded={picking} title="Change icon" onClick={() => { setOpenCaps(false); setOpenMemory(false); setOpenRemote(false); setPicking(!picking) }}><AgentAvatar icon={shown} /></button>)}
      <span className="title">{agentName ?? "Conversation"}</span>
      {model !== undefined && (
        <label className="header-model" title="The model this Agent thinks with. Default follows your default model, also when you change it later.">
          <span className="muted">Model</span>
          <select aria-label="Model" value={model.value} disabled={model.busy} onChange={(event) => model.onPick(event.target.value)}>
            {model.options.map((option) => <option key={option.value} value={option.value} disabled={option.disabled === true}>{option.label}</option>)}
          </select>
          {model.busy && <span className="muted" role="status">Changing…</span>}
        </label>
      )}
      {effort !== undefined && (
        <label className="header-model" title={`How deeply this Agent thinks before answering. Default uses the model's own setting; Off turns thinking off where the model allows it.${effort.note === undefined ? "" : ` ${effort.note}`}`}>
          <span className="muted">Thinking</span>
          <select aria-label="Thinking effort" aria-description={effort.note} value={effort.value} disabled={effort.busy || effort.options.filter((option) => option.disabled !== true).length < 2 && effort.options.length < 2} onChange={(event) => effort.onPick(event.target.value)}>
            {effort.options.map((option) => <option key={option.value} value={option.value} disabled={option.disabled === true}>{option.label}</option>)}
          </select>
          {effort.busy && <span className="muted" role="status">Changing…</span>}
        </label>
      )}
      {capabilities !== undefined && (
        <button type="button" className="header-cap-toggle" aria-expanded={openCaps} onClick={() => { setPicking(false); setOpenMemory(false); setOpenRemote(false); setOpenCaps(!openCaps) }}>
          {capabilitiesSummary(capabilities)}
        </button>
      )}
      {memory !== undefined && (
        <button type="button" className="header-cap-toggle" aria-expanded={openMemory} onClick={() => {
          const next = !openMemory
          setPicking(false); setOpenCaps(false); setOpenRemote(false); setOpenMemory(next)
          if (next) void memory.refresh()
        }}>
          记忆{memoryCount === null ? "" : ` ${memoryCount}`}
        </button>
      )}
      {publicProfile && <details className="agent-public-profile" key={agentRef}>
        <summary>助手名片</summary>
        <div className="agent-public-profile-body">
          {publicProfile.description && <p>{publicProfile.description}</p>}
          {publicProfile.skills.length === 0 && <p className="muted">暂无公开能力</p>}
          {publicProfile.skills.map(skill => <section key={skill.id}>
            <strong>{skill.name}</strong>
            <p>{skill.description}</p>
            {skill.tags.length > 0 && <p className="muted">{skill.tags.join(" · ")}</p>}
            {skill.examples.length > 0 && <ul>{skill.examples.map((example, index) => <li key={index}>{example}</li>)}</ul>}
          </section>)}
        </div>
      </details>}
      {remoteA2a !== undefined && (
        <button type="button" className="header-cap-toggle" aria-expanded={openRemote} onClick={() => { setPicking(false); setOpenCaps(false); setOpenMemory(false); setConfirmRemove(false); setOpenRemote(!openRemote) }}>
          Remote A2A · {remoteA2a.summary.host}
        </button>
      )}
      {model?.error != null && <p className="note warn header-model-error" role="alert">{model.error}</p>}
      {effort?.error != null && <p className="note warn header-model-error" role="alert">{effort.error}</p>}
      {picking && onIcon !== undefined && <div className="header-icons"><IconPicker value={shown} onPick={(next) => { setPicking(false); onIcon(next) }} /></div>}
      {openMemory && memory !== undefined && <PersonalMemoryDrawer api={memory} agentName={agentName ?? "本 Agent"} onClose={() => setOpenMemory(false)} />}
      {openRemote && remoteA2a !== undefined && (
        <section className="header-capabilities card" aria-label="Remote A2A provider">
          <p className="muted">Runs remotely on <strong>{remoteA2a.summary.host}</strong>. Model, skills, and tools stay on that provider.</p>
          <div className="choices">
            <span className="chip">{remoteA2a.summary.pinned ? "TLS pinned" : "Standard HTTPS"}</span>
            <span className="chip">{remoteA2a.summary.auth === "bearer" ? "Bearer key stored in VoxLoom" : "No authentication"}</span>
            {remoteA2a.summary.allowPrivate && <span className="chip">LAN / private allowed</span>}
          </div>
          <div className="cap-row">
            <strong>Declared skills</strong>
            {remoteA2a.summary.skills.length === 0 ? (
              <span className="muted">None declared</span>
            ) : (
              <ul className="cap-schedules">
                {remoteA2a.summary.skills.map((skill) => (
                  <li key={skill.id}><strong>{skill.name}</strong>{skill.description !== "" ? ` — ${skill.description}` : ""}</li>
                ))}
              </ul>
            )}
          </div>
          {remoteA2a.error !== null && <p className="note warn" role="alert">{remoteA2a.error}</p>}
          <div className="choices">
            <button type="button" disabled={remoteA2a.busy} onClick={remoteA2a.onRefresh}>
              {remoteA2a.busy ? "Working…" : "Refresh card"}
            </button>
            {confirmRemove ? (
              <>
                <button type="button" className="danger" disabled={remoteA2a.busy} onClick={() => { setConfirmRemove(false); remoteA2a.onRemove() }}>Confirm remove</button>
                <button type="button" disabled={remoteA2a.busy} onClick={() => setConfirmRemove(false)}>Cancel</button>
              </>
            ) : (
              <button type="button" disabled={remoteA2a.busy} onClick={() => setConfirmRemove(true)}>Remove</button>
            )}
          </div>
        </section>
      )}
      {openCaps && capabilities !== undefined && (
        <section className="header-capabilities card" aria-label="Agent capabilities and routines">
          <div className="cap-row">
            <strong>Skills</strong>
            <span className="muted">{capabilities.skills === undefined ? "This engine does not report an Agent's skills (see Settings → Engine)" : capabilities.skills.length === 0 ? "None attached" : capabilities.skills.join(", ")}</span>
            {capabilities.onQuickFill !== undefined && (
              <button type="button" className="quiet" onClick={() => { setOpenCaps(false); capabilities.onQuickFill?.("Install a skill for this Agent: ") }}>Install a skill…</button>
            )}
          </div>
          <div className="cap-row">
            <strong>MCP servers</strong>
            <span className="muted">{capabilities.mcpServers === undefined ? "This engine does not report an Agent's MCP servers (see Settings → Engine)" : capabilities.mcpServers.length === 0 ? "None connected" : capabilities.mcpServers.join(", ")}</span>
            {capabilities.onQuickFill !== undefined && (
              <button type="button" className="quiet" onClick={() => { setOpenCaps(false); capabilities.onQuickFill?.("Add an MCP server for this Agent: ") }}>Add an MCP server…</button>
            )}
            {capabilities.onQuickFill !== undefined && (capabilities.mcpServers ?? []).slice(0, 12).map((server) => (
              <button key={`rotate:${server}`} type="button" className="quiet" title="Ask the Agent to rotate this server's credentials; you enter the new ones in the secure window" onClick={() => { setOpenCaps(false); capabilities.onQuickFill?.(`Rotate credentials for ${server}: `) }}>Rotate credentials for {server}…</button>
            ))}
            {capabilities.oauthServers !== undefined && capabilities.oauthServers.length > 0 && capabilities.onAuthorizeOAuth !== undefined && (
              <ul className="cap-schedules">
                {capabilities.oauthServers.map(({ serverId, entry }) => {
                  const st = entry?.status?.status
                  const configured = entry?.status?.configured === true
                  const busy = entry?.busy === true
                  const badge = st === "pending"
                    ? "Waiting for browser sign-in…"
                    : (st === "completed" || configured)
                      ? "OAuth authorized"
                      : st === "expired"
                        ? "OAuth expired"
                        : st === "failed"
                          ? "OAuth failed"
                          : "OAuth authorization needed"
                  return (
                    <li key={serverId}>
                      <span>{serverId}</span>{" "}
                      <span className={`chip ${st === "expired" || st === "failed" ? "chip-bad" : ""}`}>{badge}</span>{" "}
                      <button type="button" className={configured ? "quiet" : ""} disabled={busy} onClick={() => capabilities.onAuthorizeOAuth?.(serverId)}>
                        {busy ? "Opening…" : configured ? "Re-authorize…" : "Authorize in browser…"}
                      </button>
                      {entry?.error != null && <span className="note warn">{entry.error}</span>}
                    </li>
                  )
                })}
              </ul>
            )}
          </div>
          {capabilities.workspaceCount !== undefined && (
            <div className="cap-row">
              <strong>Workspaces</strong>
              <span className="muted">{capabilities.workspaceCount === 0 ? "None configured" : `${capabilities.workspaceCount} folder${capabilities.workspaceCount === 1 ? "" : "s"}`}</span>
            </div>
          )}
          <div className="cap-row">
            <strong>Routines</strong>
            {!capabilities.schedulesSupported ? (
              <span className="muted">{engineWords("Update VoxLoom (voxloom update) to view scheduled routines.")}</span>
            ) : capabilities.schedulesError !== null ? (
              <span className="note warn">{capabilities.schedulesError}</span>
            ) : capabilities.schedules.length === 0 ? (
              <span className="muted">No routines yet.</span>
            ) : (
              <ul className="cap-schedules">
                {capabilities.schedules.map((s) => (
                  <li key={s.scheduleId}>
                    <span>{s.summary || s.scheduleId}</span>{" "}
                    <span className="chip">{s.enabled ? "Active" : "Paused"}</span>
                    {s.nextRunAt !== null && <span className="muted"> · Next: {s.nextRunAt}</span>}
                    {s.lastDeliveryOutcome !== "" && <span className="muted"> · Last: {s.lastDeliveryOutcome}</span>}
                  </li>
                ))}
              </ul>
            )}
            {capabilities.onQuickFill !== undefined && (
              <button type="button" className="quiet" onClick={() => { setOpenCaps(false); capabilities.onQuickFill?.("Create a routine for this Agent: ") }}>Create a routine…</button>
            )}
          </div>
          {capabilities.onQuickFill !== undefined && (
            <div className="cap-row">
              <strong>Workflows</strong>
              <button type="button" className="quiet" onClick={() => { setOpenCaps(false); capabilities.onQuickFill?.("Design or audit a bot: check existing Agents first, ask 1–2 questions at a time, and set up Skills, MCP tools, and Routines: ") }}>Design or audit a bot…</button>
              <button type="button" className="quiet" onClick={() => { setOpenCaps(false); capabilities.onQuickFill?.("Configure integrations and search keys: ") }}>Configure integrations…</button>
            </div>
          )}
        </section>
      )}
    </header>
  )
}
