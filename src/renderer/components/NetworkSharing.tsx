import { Fragment, useEffect, useMemo, useRef, useState } from "react"
import { builtinAgentIcon } from "../../shared/agent-icons.ts"
import type { A2aInboundModeView, A2aInboundPolicyOutcome, A2aInvitesOutcome, A2aInviteView, AgentView, SettingsView } from "../../shared/model.ts"
import { A2A_INBOUND_MODE_OPTIONS, buildNetworkAgents, DEFAULT_A2A_INBOUND_POLICY, inviteStatus, type NetworkAgentEntry } from "../state/network-agents.ts"
import { ROWS_PER_PAGE } from "../state/paging.ts"
import { A2aAccessEditor } from "./A2aAccessEditor.tsx"
import { AgentAvatar } from "./AgentAvatar.tsx"
import { PagedTable } from "./PagedTable.tsx"
import { Pill, RemoveButton, SettingsRow } from "./SettingsKit.tsx"

interface Props {
  agents: readonly AgentView[]
  /** Changes when the invitations must be read again. */
  refreshKey: string
  sharing: SettingsView["a2aSharing"] | undefined
  policy: A2aInboundPolicyOutcome | null
  busy: boolean
  onMode(agentId: string, mode: A2aInboundModeView | null): void
  onShare?: ((agent: AgentView) => void) | undefined
  onCreateAgent?: (() => void) | undefined
  onOpenSettings(): void
  onAddOther(): void
}

const modeLabel = (mode: A2aInboundModeView): string => A2A_INBOUND_MODE_OPTIONS.find((option) => option.mode === mode)!.label
const HALF_YEAR = 183 * 86_400_000
/** With the year only when it could be mistaken. */
const day = (at: number, now: number): string => new Date(at).toLocaleString("zh-CN", { ...(Math.abs(at - now) > HALF_YEAR && { year: "numeric" }), month: "long", day: "numeric" })
const moment = (at: number): string => new Date(at).toLocaleString("zh-CN", { month: "long", day: "numeric", hour: "2-digit", minute: "2-digit" })

/** 我的分享: this computer's Agents on the left, who may reach the chosen one on the right. */
export function NetworkSharing({ agents, refreshKey, sharing, policy, busy, onMode, onShare, onCreateAgent, onOpenSettings, onAddOther }: Props) {
  const [invites, setInvites] = useState<A2aInvitesOutcome | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [selectedRef, setSelectedRef] = useState<string | null>(null)
  const [query, setQuery] = useState("")
  const [now, setNow] = useState(() => Date.now())
  const read = useRef(0)

  const refresh = async (): Promise<void> => {
    const current = ++read.current
    const result = await window.flybots.listA2aInvites("voxloom")
    if (current !== read.current) return
    if (result.ok) setInvites(result.value)
    setProblem(result.ok ? null : result.error.message)
  }
  useEffect(() => {
    void refresh()
    return () => { read.current++ }
  }, [refreshKey])
  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), 15_000)
    return () => clearInterval(tick)
  }, [])

  const rows = invites?.status === "ok" ? invites.invites : []
  const current = policy?.status === "ok" ? policy.policy : DEFAULT_A2A_INBOUND_POLICY
  const entries = useMemo(() => buildNetworkAgents(agents, rows, now, current), [agents, rows, now, current])
  const found = entries.filter((entry) => entry.name.toLowerCase().includes(query.trim().toLowerCase()))
  const selected = found.find((entry) => entry.agentRef === selectedRef) ?? found[0] ?? null
  // Reordering invitations or expiration must never silently switch the Agent being edited. Until
  // they are read, the order is not known and nothing is held.
  useEffect(() => {
    if (invites !== null && selected !== null && query.trim() === "") setSelectedRef(selected.agentRef)
  }, [invites !== null, selected?.agentRef, query])

  if (entries.length === 0) return <div className="settings-rows settings-empty">
    <h2>分享你的第一个 Agent</h2>
    <p className="muted">先在这台电脑上新建 Agent，再把它的二维码或链接发给信任的人。</p>
    <div className="settings-actions">
      {onCreateAgent && <button type="button" className="primary" onClick={onCreateAgent}>新建 Agent</button>}
      <button type="button" onClick={onAddOther}>添加别人的 Agent</button>
    </div>
  </div>

  const guidance = sharing === undefined ? null : !sharing.enabled ? "局域网共享还没有开启，开启后才能分享。"
    : sharing.discovery === "offline" ? "现在没有连接局域网，连上后会自动恢复。"
      : sharing.discovery === "unavailable" ? "自动发现不可用。请检查本地网络权限，或重新分享当前地址。"
        : sharing.discovery === "off" ? "局域网共享还没有就绪，请检查设置或重启 VoxLoom。" : null
  return (
    <>
      {guidance !== null && <p className="settings-banner warn">{guidance} <button type="button" onClick={onOpenSettings}>检查设置</button></p>}
      <div className="settings-rows settings-split">
        <nav className="settings-sources" aria-label="这台电脑上的 Agent">
          {entries.length > ROWS_PER_PAGE && <input type="search" placeholder="查找 Agent" aria-label="查找 Agent" value={query} onChange={(event) => setQuery(event.target.value)} />}
          {found.length === 0 && <p className="settings-note">没有匹配的 Agent。</p>}
          {found.map((entry) => <button type="button" key={entry.agentRef} aria-current={entry === selected ? "true" : undefined} title={entry.activeCount === 0 ? undefined : `${entry.activeCount} 个有效的邀请`} onClick={() => setSelectedRef(entry.agentRef)}>
            <span className="settings-avatar"><AgentAvatar icon={builtinAgentIcon(entry.icon, entry.agentRef)} />{entry.name}</span>
            {entry.activeCount > 0 && <small>{entry.activeCount}</small>}
          </button>)}
        </nav>
        {selected !== null && <section key={selected.agentRef} className="settings-pane" aria-label={selected.name}>
          <header className="settings-pane-head">
            <div><h3>{selected.name}</h3>
              {(selected.agent === undefined || !selected.agent.enabled) && <p className="settings-item-detail">{selected.agent === undefined ? "Agent 已删除，只剩下以前的邀请。" : "Agent 已停用，启用后才能分享。"}</p>}</div>
            <div className="settings-actions">
              <button type="button" disabled={busy} onClick={() => void refresh()}>刷新</button>
              {selected.agent?.enabled === true && onShare !== undefined && <button type="button" className="primary" disabled={busy || sharing?.enabled === false} onClick={() => onShare(selected.agent!)}>分享…</button>}
            </div>
          </header>
          {selected.agent !== undefined && policy?.status !== "unsupported" && <SettingsRow title="收到外部消息时" detail={A2A_INBOUND_MODE_OPTIONS.find((option) => option.mode === selected.effectiveMode)!.description} control={
            <select aria-label={`${selected.name} 收到外部消息时`} value={selected.modeSource === "override" ? selected.effectiveMode : ""} disabled={busy || policy === null}
              onChange={(event) => onMode(selected.agentId, event.target.value === "" ? null : event.target.value as A2aInboundModeView)}>
              <option value="">默认（{modeLabel(current.defaultMode)}）</option>
              {A2A_INBOUND_MODE_OPTIONS.map((option) => <option key={option.mode} value={option.mode}>{option.label}</option>)}
            </select>} />}
          {policy?.status === "unsupported" && <p className="settings-note">{policy.reason}</p>}
          {problem !== null && <p className="note warn" role="alert">{problem} <button type="button" onClick={() => void refresh()}>重试</button></p>}
          {invites === null && problem === null && <p className="settings-note" role="status">正在读取邀请…</p>}
          {invites?.status === "unsupported" && <p className="settings-note">{invites.reason}</p>}
          {invites?.status === "ok" && <InviteTable entry={selected} now={now} busy={busy} onProblem={setProblem} onChanged={(row) => {
            read.current++ // a list read before this change is stale
            setInvites((list) => list?.status === "ok" ? { ...list, invites: list.invites.map((item) => item.tokenId === row.tokenId ? row : item) } : list)
          }} />}
        </section>}
      </div>
    </>
  )
}

function InviteTable({ entry, now, busy: blocked, onProblem, onChanged }: { entry: NetworkAgentEntry; now: number; busy: boolean; onProblem(message: string | null): void; onChanged(row: A2aInviteView): void }) {
  const [everything, setEverything] = useState(false)
  const [open, setOpen] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const busy = blocked || saving
  const active = entry.invites.filter((invite) => inviteStatus(invite, now) === "active")
  const ended = entry.invites.length - active.length
  const shown = everything ? entry.invites : active
  const byId = new Map(shown.map((invite) => [invite.tokenId, invite]))
  const nameOf = (invite: A2aInviteView): string => invite.label ?? "没有备注"
  // Only between the two extremes does it matter which caller may wake the Agent.
  const wakes = entry.effectiveMode === "context"
  const columns = [{ name: "谁在用" }, { name: "最近使用" }, { name: "到期" }, ...(wakes ? [{ name: "唤醒 Agent" }] : []), { name: "操作" }]

  const update = async (tokenId: string, patch: { label?: string | null; wakeOnInbound?: boolean }): Promise<void> => {
    setSaving(true); onProblem(null)
    const result = await window.flybots.updateA2aInvite("voxloom", tokenId, patch)
    setSaving(false)
    if (result.ok) onChanged(result.value); else onProblem(result.error.message)
  }
  const revoke = async (invite: A2aInviteView): Promise<void> => {
    setSaving(true); onProblem(null)
    const result = await window.flybots.revokeA2aInvite("voxloom", invite.tokenId)
    setSaving(false)
    if (!result.ok) { onProblem(result.error.message); return }
    setOpen(null)
    onChanged({ ...invite, revokedAt: Date.now() })
  }
  return (
    <PagedTable label={`${entry.name} 的邀请`} noun="邀请" ids={shown.map((invite) => invite.tokenId)} columns={columns} textOf={(id) => nameOf(byId.get(id)!)}
      empty={entry.invites.length === 0 ? "还没有分享给别人。" : "现在没有有效的邀请。"}
      foot={ended > 0 ? <button type="button" onClick={() => { setEverything(!everything); setOpen(null) }}>{everything ? "收起失效的邀请" : `显示 ${ended} 个失效的邀请`}</button> : undefined}>
      {(id) => {
        const invite = byId.get(id)!
        const state = inviteStatus(invite, now)
        const editing = open === id && state === "active"
        return <Fragment key={id}>
          <tr className={state === "active" ? undefined : "is-off"}>
            <th scope="row">{invite.label ?? <span className="muted">没有备注</span>}{state !== "active" && <Pill>{state === "revoked" ? "已撤销" : "已过期"}</Pill>}</th>
            <td className="is-fact">{invite.lastUsedAt === null ? "没用过" : moment(invite.lastUsedAt)}</td>
            <td className="is-fact">{day(invite.expiresAt, now)}</td>
            {wakes && <td>{state === "active" && <input type="checkbox" aria-label={`${nameOf(invite)} 发来消息时唤醒 Agent`} title="对方每次发来的任务结束后，Agent 会在主对话里告诉你。" checked={invite.wakeOnInbound} disabled={busy} onChange={(event) => void update(id, { wakeOnInbound: event.target.checked })} />}</td>}
            <td>{state === "active" && <button type="button" className="quiet" aria-expanded={editing} aria-label={`管理 ${nameOf(invite)}`} onClick={() => setOpen(editing ? null : id)}>{editing ? "收起" : "管理"}</button>}</td>
          </tr>
          {editing && <tr className="settings-table-more"><td colSpan={columns.length}>
            <InviteEditor invite={invite} agent={entry.agent} busy={busy} onRename={(label) => void update(id, { label })} onRevoke={() => void revoke(invite)} />
          </td></tr>}
        </Fragment>
      }}
    </PagedTable>
  )
}

function InviteEditor({ invite, agent, busy, onRename, onRevoke }: { invite: A2aInviteView; agent: AgentView | undefined; busy: boolean; onRename(label: string | null): void; onRevoke(): void }) {
  const [label, setLabel] = useState<string | null>(null)
  const [asking, setAsking] = useState(false)
  const typed = label ?? invite.label ?? ""
  return <>
    <form className="settings-inline" onSubmit={(event) => { event.preventDefault(); onRename(typed.trim() || null) }}>
      <input type="text" aria-label="备注" maxLength={64} placeholder="备注，例如这个链接发给了谁" value={typed} disabled={busy} onChange={(event) => setLabel(event.target.value)} />
      <button type="submit" disabled={busy || typed.trim() === (invite.label ?? "")}>保存备注</button>
    </form>
    {agent !== undefined && <A2aAccessEditor botId="voxloom" agent={{ ownerAccountId: agent.ownerAccountId, agentId: agent.agentId }} caller={invite.tokenId} />}
    <div className="settings-foot">
      <span className="muted">{asking ? "撤销后，用这个链接的人就不能再访问。" : `分享于 ${moment(invite.createdAt)}`}</span>
      <div className="settings-actions"><RemoveButton label="撤销邀请" confirm="确认撤销" asking={asking} busy={busy} onAsk={setAsking} onRemove={onRevoke} /></div>
    </div>
  </>
}
