import { Icon } from "../../shared/Icon.tsx"
import { engineWords } from "../../shared/engine-words.ts"
import { useEffect, useRef, useState } from "react"
import { builtinAgentIcon } from "../../shared/agent-icons.ts"
import type { AgentA2aSummaryView, AgentView, ScheduleView } from "../../shared/model.ts"
import type { McpOAuthEntry } from "../hooks/use-mcp-oauth.ts"
import type { A2aInboxApi } from "../hooks/use-a2a-inbox.ts"
import type { PersonalMemoryApi } from "../hooks/use-personal-memory.ts"
import type { ModelOption } from "../state/agent-model.ts"
import type { ComputerChoice } from "../state/computer-choice.ts"
import { IconPicker } from "./NewAgentDialog.tsx"
import { AgentAvatar } from "./AgentAvatar.tsx"
import { A2aInboxDrawer } from "./A2aInboxDrawer.tsx"
import { DingTalkDutiesPanel, type DutyPanelProps } from "./DingTalkDutiesPanel.tsx"
import { SchedulesPanel, type ScheduleTarget } from "./SchedulesPanel.tsx"
import { PersonalMemoryDrawer } from "./PersonalMemoryDrawer.tsx"
import { TelemetryCard } from "./TelemetryCard.tsx"
import type { TelemetryView } from "../state/run-metrics.ts"

/**
 * The conversation's title bar: the Agent with its icon (press it to pick another; only where the app keeps icons), and whether this chat
 * may manage VoxLoom (design D5). An A2A bot has no such affordance.
 */
/** The Agent's model as the header offers it (state/agent-model.ts): the choices, the current value, and the outcome of the last pick. */
export interface HeaderModelProps { options: ModelOption[]; value: string; busy: boolean; error: string | null; onPick(value: string): void }
/** The Agent's thinking effort, offered only when its model has levels (state/agent-effort.ts). Same shape as the model's. */
export interface HeaderEffortProps { options: ModelOption[]; value: string; busy: boolean; error: string | null; /** Why levels or "Off" are missing for this model. */ note?: string; onPick(value: string): void }
/** "New group…" on top of this chat (state/new-group.ts#startFromAgent): `disabled` is the reason it cannot be used now, never a reason to hide it. */
export interface HeaderNewGroupProps { agentName: string; disabled: string | null; onOpen(): void }
/** The computer the person is on, for an Agent of the main computer (state/computer-choice.ts). */
export interface HeaderComputerProps { choice: ComputerChoice; busy: boolean; onPick(value: string): void }
/** Agent capabilities and routines with quick-fill actions for the composer. */
export interface ConversationSidebarProps {
  agentName?: string | null | undefined
  agentRef?: string | undefined
  icon?: string | undefined
  onClose?: (() => void) | undefined
  newGroup?: HeaderNewGroupProps | undefined
  onOpenSettings?: (() => void) | undefined
  publicProfile?: AgentView["publicProfile"] | undefined
  skills?: string[] | undefined
  mcpServers?: string[] | undefined
  workspaceCount?: number | undefined
  schedules: ScheduleView[]
  schedulesSupported: boolean
  schedulesError: string | null
  scheduleTarget?: ScheduleTarget | undefined
  dutyPanel?: DutyPanelProps | undefined
  onQuickFill?: ((prompt: string) => void) | undefined
  oauthServers?: Array<{ serverId: string; entry?: McpOAuthEntry | undefined }> | undefined
  onAuthorizeOAuth?: ((serverId: string) => void) | undefined
  telemetry?: TelemetryView | undefined
}
/** Honest provider summary & actions for a first-class remote `kind: "a2a"` Agent. */
export interface HeaderRemoteA2aProps {
  summary: AgentA2aSummaryView
  busy: boolean
  error: string | null
  onRefresh(): void
  onRemove(): void
}
/** Start a clean interactive topic (fresh runtime session / remote A2A context) or return to the Agent's main long-term thread. */
export interface HeaderNewTopicProps {
  inTopic: boolean
  disabled: boolean
  onStart(): void
  onReturnMain(): void
}

function compactModelSummary(model: HeaderModelProps): string {
  const current = model.options.find((option) => option.value === model.value)
  if (current === undefined) return model.value === "" ? "默认模型" : model.value
  const match = /^Default \(now (.+)\)$/u.exec(current.label)
  return match !== null ? match[1]! : current.label
}

function compactEffortSummary(effort: HeaderEffortProps): string | null {
  const current = effort.options.find((option) => option.value === effort.value)
  if (current === undefined) return null
  if (current.value === "" || current.label === "Model default") return "默认思考"
  if (current.value === "auto") return "Auto"
  return current.label
}

function renderModelOptions(options: readonly ModelOption[]) {
  const defaultOpt = options.find((option) => option.value === "")
  const acpOpts = options.filter((option) => option.value.startsWith("acp:"))
  const llmOpts = options.filter((option) => option.value !== "" && !option.value.startsWith("acp:"))
  if (acpOpts.length === 0 || llmOpts.length === 0) {
    return options.map((option) => (
      <option key={option.value} value={option.value} disabled={option.disabled === true}>{option.label}</option>
    ))
  }
  return (
    <>
      {defaultOpt !== undefined && (
        <option key={defaultOpt.value} value={defaultOpt.value} disabled={defaultOpt.disabled === true}>{defaultOpt.label}</option>
      )}
      <optgroup label="LLM 模型">
        {llmOpts.map((option) => (
          <option key={option.value} value={option.value} disabled={option.disabled === true}>{option.label}</option>
        ))}
      </optgroup>
      <optgroup label="ACP CLI">
        {acpOpts.map((option) => (
          <option key={option.value} value={option.value} disabled={option.disabled === true}>{option.label}</option>
        ))}
      </optgroup>
    </>
  )
}

export function ConversationHeader({ computer, agentName, sourceHost, agentRef, icon, onIcon, model, effort, memory, a2aInbox, onQuickFillInbox, remoteA2a, newTopic, publicProfile, sidebarOpen, onToggleSidebar, onOpenSettings, newGroup }: { computer?: HeaderComputerProps | undefined; newGroup?: HeaderNewGroupProps | undefined; newTopic?: HeaderNewTopicProps | undefined; agentName: string | null; sourceHost?: string | undefined; agentRef?: string | undefined; icon?: string | undefined; onIcon?: ((icon: string) => void) | undefined; model?: HeaderModelProps | undefined; effort?: HeaderEffortProps | undefined; memory?: PersonalMemoryApi | undefined; a2aInbox?: A2aInboxApi | undefined; onQuickFillInbox?: ((prompt: string) => void) | undefined; remoteA2a?: HeaderRemoteA2aProps | undefined; publicProfile?: AgentView["publicProfile"]; sidebarOpen?: boolean | undefined; onToggleSidebar?: (() => void) | undefined; onOpenSettings?: (() => void) | undefined }) {
  const [picking, setPicking] = useState(false)
  const [openRuntime, setOpenRuntime] = useState(false)
  const [openMemory, setOpenMemory] = useState(false)
  const [openInbox, setOpenInbox] = useState(false)
  const [openRemote, setOpenRemote] = useState(false)
  const [confirmRemove, setConfirmRemove] = useState(false)
  const runtimeRef = useRef<HTMLDivElement>(null)
  useEffect(() => { setPicking(false); setOpenRuntime(false); setOpenMemory(false); setOpenInbox(false); setOpenRemote(false); setConfirmRemove(false) }, [agentRef])
  useEffect(() => {
    if (!openRuntime) return
    const onPointerDown = (event: MouseEvent): void => {
      if (runtimeRef.current !== null && !runtimeRef.current.contains(event.target as Node)) setOpenRuntime(false)
    }
    document.addEventListener("mousedown", onPointerDown)
    return () => { document.removeEventListener("mousedown", onPointerDown) }
  }, [openRuntime])
  const shown = builtinAgentIcon(icon, agentRef ?? agentName ?? "")
  const pendingCount = memory?.data?.supported === true ? (memory.data.pending?.length ?? 0) : 0
  const memoryCount = memory?.data?.supported === true ? memory.data.agent.length + memory.data.person.length + pendingCount : null
  const inboxCount = a2aInbox?.supported === true ? a2aInbox.items.length : null
  const hasRuntimeControl = model !== undefined || effort !== undefined
  const runtimeBusy = model?.busy === true || effort?.busy === true
  const runtimeModelText = model !== undefined ? compactModelSummary(model) : null
  const runtimeEffortText = effort !== undefined ? compactEffortSummary(effort) : null
  const isAcpSelected = model !== undefined && model.value.startsWith("acp:")
  return (
    <header className="conversation-header" onKeyDown={(event) => { if (event.key === "Escape") { setPicking(false); setOpenRuntime(false); setOpenMemory(false); setOpenInbox(false); setOpenRemote(false); setConfirmRemove(false) } }}>
      {agentName !== null && (onIcon === undefined
        ? <span className="header-icon"><AgentAvatar icon={shown} /></span>
        : <button className="header-icon" aria-label="Change icon" aria-expanded={picking} title="Change icon" onClick={() => { setOpenRuntime(false); setOpenMemory(false); setOpenInbox(false); setOpenRemote(false); setPicking(!picking) }}><AgentAvatar icon={shown} /></button>)}
      <span className="title" title={agentName ?? undefined}>{agentName ?? "Conversation"}</span>
      {sourceHost && <span className="chip agent-server" title={`来自 ${sourceHost}`}>{sourceHost}</span>}
      {hasRuntimeControl && (
        <div className="header-runtime" ref={runtimeRef}>
          <button
            type="button"
            className={`header-cap-toggle header-runtime-trigger${openRuntime ? " is-open" : ""}`}
            aria-label="模型"
            aria-haspopup="dialog"
            aria-expanded={openRuntime}
            title="换模型和思考深度"
            onClick={() => { setPicking(false); setOpenMemory(false); setOpenInbox(false); setOpenRemote(false); setOpenRuntime((open) => !open) }}
          >
            <span className="header-runtime-tag">模型</span>
            {runtimeModelText !== null && <span className="header-runtime-summary">{runtimeModelText}</span>}
            {runtimeEffortText !== null && <span className="header-runtime-effort">· {runtimeEffortText}</span>}
            {runtimeBusy && <span className="muted" role="status">切换中…</span>}
            <svg className="header-runtime-caret" width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
              <path d="M3 4.5L6 7.5L9 4.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
          {openRuntime && (
            <section className="header-runtime-popover card" role="dialog" aria-label="模型">
              <div className="header-runtime-head">
                <strong>模型</strong>
                <span className="muted">这个 Agent 用什么模型、想多深</span>
              </div>
              {model !== undefined && (
                <label className="field header-runtime-field" title="The model or local ACP CLI this Agent runs on. Default follows your default model.">
                  <span>模型或编程 CLI</span>
                  <select aria-label="Model" value={model.value} disabled={model.busy} onChange={(event) => model.onPick(event.target.value)}>
                    {renderModelOptions(model.options)}
                  </select>
                  {model.busy && <span className="muted" role="status">Changing…</span>}
                </label>
              )}
              {effort !== undefined ? (
                <label className="field header-runtime-field" title={`How deeply this Agent thinks before answering. Default uses the model's own setting; Off turns thinking off where the model allows it.${effort.note === undefined ? "" : ` ${effort.note}`}`}>
                  <span>思考深度</span>
                  <select aria-label="Thinking effort" aria-description={effort.note} value={effort.value} disabled={effort.busy || effort.options.filter((option) => option.disabled !== true).length < 2 && effort.options.length < 2} onChange={(event) => effort.onPick(event.target.value)}>
                    {effort.options.map((option) => <option key={option.value} value={option.value} disabled={option.disabled === true}>{option.label}</option>)}
                  </select>
                  {effort.busy && <span className="muted" role="status">Changing…</span>}
                  {effort.note !== undefined && <span className="muted">{effort.note}</span>}
                </label>
              ) : isAcpSelected && (
                <p className="muted header-runtime-hint">当前由本机 ACP CLI 负责推理与工具执行，可随时切回任意 LLM 模型或其他 ACP CLI。</p>
              )}
              {model?.error != null && <p className="note warn" role="alert">{model.error}</p>}
              {effort?.error != null && <p className="note warn" role="alert">{effort.error}</p>}
            </section>
          )}
        </div>
      )}
      {computer !== undefined && (
        <label className={`header-computer${computer.choice.note === null ? "" : " is-away"}`} title={computer.choice.note ?? "Agent 在这台电脑上读写文件和执行命令；从下一条消息起生效"}>
          <Icon name="monitor" size={14} />
          <select aria-label="当前电脑" aria-description={computer.choice.note ?? undefined} value={computer.choice.value} disabled={computer.busy} onChange={(event) => computer.onPick(event.target.value)}>
            {computer.choice.options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
        </label>
      )}
      {memory !== undefined && (
        <button type="button" className="header-cap-toggle" aria-expanded={openMemory} onClick={() => {
          const next = !openMemory
          setPicking(false); setOpenRuntime(false); setOpenInbox(false); setOpenRemote(false); setOpenMemory(next)
          if (next) void memory.refresh()
        }}>
          记忆{memoryCount === null ? "" : ` ${memoryCount}`}{pendingCount > 0 ? ` · ${pendingCount}待确认` : ""}
        </button>
      )}
      {newTopic !== undefined && (
        <>
          <button
            type="button"
            className="header-cap-toggle"
            disabled={newTopic.disabled}
            title="开启全新上下文的话题（不携带当前对话历史，保留长期记忆）"
            onClick={() => {
              setPicking(false); setOpenRuntime(false); setOpenMemory(false); setOpenInbox(false); setOpenRemote(false)
              newTopic.onStart()
            }}
          >
            新话题
          </button>
          {newTopic.inTopic && (
            <button
              type="button"
              className="header-cap-toggle"
              title="返回本 Agent 的主对话"
              onClick={newTopic.onReturnMain}
            >
              返回主对话
            </button>
          )}
        </>
      )}
      {a2aInbox !== undefined && (
        <button
          type="button"
          className="header-cap-toggle"
          aria-expanded={openInbox}
          title="查看其他应用通过 A2A 发给本 Agent 的消息记录"
          onClick={() => {
            const next = !openInbox
            setPicking(false); setOpenRuntime(false); setOpenMemory(false); setOpenRemote(false); setOpenInbox(next)
            if (next) void a2aInbox.refresh()
          }}
        >
          外部消息{inboxCount === null || inboxCount === 0 ? "" : ` ${inboxCount}`}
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
        <button type="button" className="header-cap-toggle" aria-expanded={openRemote} onClick={() => { setPicking(false); setOpenRuntime(false); setOpenMemory(false); setOpenInbox(false); setConfirmRemove(false); setOpenRemote(!openRemote) }}>
          远端 · {remoteA2a.summary.host}
        </button>
      )}
      {newGroup !== undefined && <button type="button" className="header-cap-toggle" aria-label={`和 ${newGroup.agentName} 建群聊`} disabled={newGroup.disabled !== null}
        title={newGroup.disabled === null ? `新建一个有 ${newGroup.agentName} 的群聊` : engineWords(newGroup.disabled)} onClick={newGroup.onOpen}>建群聊…</button>}
      {onOpenSettings !== undefined && <button type="button" className="header-cap-toggle" aria-haspopup="dialog" onClick={onOpenSettings}>Agent 设置</button>}
      {onToggleSidebar !== undefined && (
        <button type="button" className="header-sidebar-toggle" aria-label="详情" title="Agent 详情和定时任务" aria-expanded={sidebarOpen} onClick={onToggleSidebar}>
          <Icon name="panel" size={19} />
        </button>
      )}
      {!openRuntime && model?.error != null && <p className="note warn header-model-error" role="alert">{model.error}</p>}
      {!openRuntime && effort?.error != null && <p className="note warn header-model-error" role="alert">{effort.error}</p>}
      {picking && onIcon !== undefined && <div className="header-icons"><IconPicker value={shown} onPick={(next) => { setPicking(false); onIcon(next) }} /></div>}
      {openMemory && memory !== undefined && <PersonalMemoryDrawer api={memory} agentName={agentName ?? "本 Agent"} onClose={() => setOpenMemory(false)} />}
      {openInbox && a2aInbox !== undefined && <A2aInboxDrawer api={a2aInbox} agentName={agentName ?? "本 Agent"} onClose={() => setOpenInbox(false)} onQuickFill={onQuickFillInbox} />}
      {openRemote && remoteA2a !== undefined && (
        <section className="header-capabilities card" aria-label="Remote A2A provider">
          <p className="muted">Runs remotely on <strong>{remoteA2a.summary.host}</strong>. Model, skills, and tools stay on that provider.</p>
          <p className="muted">分层记忆：该导入助手在远端为你维护独立的持续记忆（与主 Agent 及其他调用方严格隔离，持续生长）；通用知识与经验由远端 Dream 定期蒸馏更新回主 Agent。</p>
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
    </header>
  )
}

export function ConversationSidebar(capabilities: ConversationSidebarProps) {
  const [tab, setTab] = useState<"details" | "library">("details")
  useEffect(() => { setTab("details") }, [capabilities.agentRef, capabilities.scheduleTarget?.agentId, capabilities.dutyPanel?.botId, capabilities.dutyPanel?.ownerAccountId])
  useEffect(() => { if (capabilities.dutyPanel?.request) setTab("details") }, [capabilities.dutyPanel?.request?.nonce])
  const hasHero = capabilities.agentName !== undefined && capabilities.agentName !== null
  const shown = builtinAgentIcon(capabilities.icon, capabilities.agentRef ?? capabilities.agentName ?? "")
  const skillList = capabilities.skills
  const mcpList = capabilities.mcpServers
  const chevron = (
    <span className="sidebar-action-chevron" aria-hidden="true">
      <svg width="14" height="14" viewBox="0 0 14 14" fill="none">
        <path d="M5.25 3.25L9 7l-3.75 3.75" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </span>
  )
  return (
    <aside className="conversation-sidebar" aria-label="Agent capabilities and routines">
      {(hasHero || capabilities.onClose !== undefined) && (
        <div className="sidebar-head">
          {hasHero && (
            <div className="sidebar-hero">
              <div className="sidebar-avatar"><AgentAvatar icon={shown} /></div>
              <h2 className="sidebar-agent-name" title={capabilities.agentName ?? undefined}>{capabilities.agentName}</h2>
            </div>
          )}
          {capabilities.onClose !== undefined && (
            <button type="button" className="sidebar-close" aria-label="Close panel" onClick={capabilities.onClose}>
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path d="M3.5 3.5l9 9M12.5 3.5l-9 9" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" />
              </svg>
            </button>
          )}
        </div>
      )}
      {(capabilities.newGroup !== undefined || capabilities.onOpenSettings !== undefined) && (
        <div className="sidebar-quick-actions">
          {capabilities.newGroup !== undefined && (
            <button
              type="button"
              className="sidebar-quick-btn"
              aria-label={`和 ${capabilities.newGroup.agentName} 建群聊`}
              disabled={capabilities.newGroup.disabled !== null}
              title={capabilities.newGroup.disabled === null ? `新建一个有 ${capabilities.newGroup.agentName} 的群聊` : engineWords(capabilities.newGroup.disabled)}
              onClick={capabilities.newGroup.onOpen}
            >
              建群聊…
            </button>
          )}
          {capabilities.onOpenSettings !== undefined && (
            <button type="button" className="sidebar-quick-btn" aria-haspopup="dialog" onClick={capabilities.onOpenSettings}>
              Agent 设置
            </button>
          )}
        </div>
      )}
      {capabilities.telemetry !== undefined && <TelemetryCard view={capabilities.telemetry} />}
      <div className="sidebar-tabs" role="tablist" aria-label="Agent 面板">
        <button type="button" role="tab" className="sidebar-tab" aria-selected={tab === "details"} onClick={() => setTab("details")}>详情</button>
        <button type="button" role="tab" className="sidebar-tab" aria-selected={tab === "library"} onClick={() => setTab("library")}>技能与工具</button>
      </div>

      {tab === "details" && capabilities.publicProfile !== undefined && (
        <section className="sidebar-section">
          <details className="sidebar-public-profile" key={capabilities.agentRef}>
            <summary className="sidebar-profile-summary">
              <span>助手名片</span>
              {chevron}
            </summary>
            <div className="inspector-card sidebar-profile-body">
              {capabilities.publicProfile.description && <p>{capabilities.publicProfile.description}</p>}
              {capabilities.publicProfile.skills.length === 0 && <p className="muted">暂无公开能力</p>}
              {capabilities.publicProfile.skills.map((skill) => (
                <section className="sidebar-profile-skill" key={skill.id}>
                  <strong>{skill.name}</strong>
                  <p>{skill.description}</p>
                  {skill.tags.length > 0 && <p className="muted">{skill.tags.join(" · ")}</p>}
                  {skill.examples.length > 0 && <ul>{skill.examples.map((example, index) => <li key={index}>{example}</li>)}</ul>}
                </section>
              ))}
            </div>
          </details>
        </section>
      )}

      {tab === "details" ? (
        capabilities.schedulesSupported && capabilities.scheduleTarget !== undefined ? (
          <SchedulesPanel key={JSON.stringify([capabilities.scheduleTarget.botId, capabilities.scheduleTarget.agentId])}
            target={capabilities.scheduleTarget} schedules={capabilities.schedules} listError={capabilities.schedulesError} />
        ) : (
          <div className="routines-panel">
            {capabilities.onQuickFill !== undefined && (
              <section className="sidebar-section">
                <button type="button" className="sidebar-action-card" onClick={() => capabilities.onQuickFill?.("Create a routine for this Agent: ")}>
                  <span className="sidebar-action-icon" aria-hidden="true">
                    <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
                      <rect x="2" y="3" width="12" height="11" rx="2.5" stroke="currentColor" strokeWidth="1.35" />
                      <path d="M5.25 1.75v2.5M10.75 1.75v2.5M2 6.5h12M8 8.75v3.5M6.25 10.5h3.5" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
                    </svg>
                  </span>
                  <span className="sidebar-action-label">Create a routine…</span>
                  {chevron}
                </button>
              </section>
            )}
            <section className="sidebar-section">
              <h3 className="sidebar-section-title">Routines</h3>
              {!capabilities.schedulesSupported ? (
                <div className="inspector-card sidebar-empty"><span className="muted">{engineWords("Update VoxLoom (voxloom update) to view scheduled routines.")}</span></div>
              ) : capabilities.schedulesError !== null ? (
                <div className="inspector-card sidebar-empty"><span className="note warn">{capabilities.schedulesError}</span></div>
              ) : capabilities.schedules.length === 0 ? (
                <div className="inspector-card sidebar-empty"><span className="muted">No routines yet.</span></div>
              ) : (
                <div className="inspector-card">
                  <ul className="routine-list">
                    {capabilities.schedules.map((s) => {
                      const title = s.title || s.summary || s.scheduleId
                      const sub = !s.enabled ? "Paused" : (s.title && s.summary && s.title !== s.summary ? s.summary : s.nextRunAt ?? "Active")
                      return <li key={s.scheduleId} className="routine-row">
                        <div className="routine-row-main">
                          <span className="routine-row-title">{title}</span>
                          <span className="routine-row-sub">{sub}</span>
                        </div>
                        <span className={`routine-pill${s.enabled ? " is-on" : ""}`}>{s.enabled ? "Active" : "Paused"}</span>
                      </li>
                    })}
                  </ul>
                </div>
              )}
            </section>
          </div>
        )
      ) : (
        <div className="sidebar-library">
          <section className="sidebar-section">
            <h3 className="sidebar-section-title">Skills</h3>
            <div className="inspector-card">
              {skillList === undefined ? (
                <div className="sidebar-empty"><span className="muted">This engine does not report an Agent's skills (见 设置 → 引擎与备份)</span></div>
              ) : skillList.length === 0 ? (
                <div className="sidebar-empty"><span className="muted">None attached</span></div>
              ) : (
                <div className="library-tags">
                  {skillList.map((skill) => <span key={skill} className="library-tag">{skill}</span>)}
                </div>
              )}
              {capabilities.onQuickFill !== undefined && (
                <button type="button" className="library-row-action" onClick={() => capabilities.onQuickFill?.("Install a skill for this Agent: ")}>
                  <span>Install a skill…</span>
                  {chevron}
                </button>
              )}
            </div>
          </section>

          <section className="sidebar-section">
            <h3 className="sidebar-section-title">MCP servers</h3>
            <div className="inspector-card">
              {mcpList === undefined ? (
                <div className="sidebar-empty"><span className="muted">This engine does not report an Agent's MCP servers (见 设置 → 引擎与备份)</span></div>
              ) : mcpList.length === 0 ? (
                <div className="sidebar-empty"><span className="muted">None connected</span></div>
              ) : (
                <ul className="library-list">
                  {mcpList.slice(0, 12).map((server) => {
                    const oauth = capabilities.oauthServers?.find((item) => item.serverId === server)
                    const st = oauth?.entry?.status?.status
                    const configured = oauth?.entry?.status?.configured === true
                    const busy = oauth?.entry?.busy === true
                    const badge = oauth === undefined ? null
                      : st === "pending" ? "Authorizing…"
                      : (st === "completed" || configured) ? "Authorized"
                      : st === "expired" ? "Expired"
                      : st === "failed" ? "Failed"
                      : "Needs auth"
                    return <li key={server} className="library-row">
                      <div className="library-row-main">
                        <span className="library-row-name">{server}</span>
                        {badge !== null && <span className={`library-row-sub${st === "expired" || st === "failed" ? " is-bad" : ""}`}>{badge}</span>}
                        {oauth?.entry?.error != null && <span className="note warn">{oauth.entry.error}</span>}
                      </div>
                      <div className="library-row-actions">
                        {oauth !== undefined && capabilities.onAuthorizeOAuth !== undefined && (
                          <button type="button" className="quiet" disabled={busy} onClick={() => capabilities.onAuthorizeOAuth?.(server)}>
                            {busy ? "Opening…" : configured ? "Re-auth" : "Authorize"}
                          </button>
                        )}
                        {capabilities.onQuickFill !== undefined && (
                          <button type="button" className="quiet" title="Ask the Agent to rotate this server's credentials; you enter the new ones in the secure window"
                            onClick={() => capabilities.onQuickFill?.(`Rotate credentials for ${server}: `)}>Rotate</button>
                        )}
                      </div>
                    </li>
                  })}
                </ul>
              )}
              {capabilities.onQuickFill !== undefined && (
                <button type="button" className="library-row-action" onClick={() => capabilities.onQuickFill?.("Add an MCP server for this Agent: ")}>
                  <span>Add an MCP server…</span>
                  {chevron}
                </button>
              )}
            </div>
          </section>

          {capabilities.workspaceCount !== undefined && (
            <section className="sidebar-section">
              <h3 className="sidebar-section-title">Workspaces</h3>
              <div className="inspector-card sidebar-empty">
                <span className="muted">{capabilities.workspaceCount === 0 ? "None configured" : `${capabilities.workspaceCount} folder${capabilities.workspaceCount === 1 ? "" : "s"}`}</span>
              </div>
            </section>
          )}

          {capabilities.onQuickFill !== undefined && (
            <section className="sidebar-section">
              <h3 className="sidebar-section-title">Workflows</h3>
              <div className="inspector-card">
                <button type="button" className="library-row-action" onClick={() => capabilities.onQuickFill?.("Design or audit a bot: check existing Agents first, ask 1–2 questions at a time, and set up Skills, MCP tools, and Routines: ")}>
                  <span>Design or audit a bot…</span>
                  {chevron}
                </button>
                <button type="button" className="library-row-action" onClick={() => capabilities.onQuickFill?.("Configure integrations and search keys: ")}>
                  <span>Configure integrations…</span>
                  {chevron}
                </button>
              </div>
            </section>
          )}
        </div>
      )}
      {tab === "details" && capabilities.dutyPanel && <DingTalkDutiesPanel {...capabilities.dutyPanel} />}
    </aside>
  )
}
