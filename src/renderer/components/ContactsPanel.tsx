import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react"
import { Icon } from "../../shared/Icon.tsx"
import { builtinAgentIcon } from "../../shared/agent-icons.ts"
import { engineWords } from "../../shared/engine-words.ts"
import {
  BAD_FRIEND_ADDRESS, CONTACT_DAILY_RUNS_MAX, CONTACT_MAX_GRANTED_AGENTS, CONTACT_NOTE_MAX, CONTACT_REFUSALS, NO_CONTACTS_ENGINE,
  type ContactCardOutcome, type ContactCardRow, type ContactGrantsView, type ContactGroupInviteRowView,
  type ContactPeerAgentView, type ContactPeerAskOutcome, type ContactPreviewView, type ContactRowView, type ContactsView,
} from "../../shared/contacts.ts"
import { FRIEND_ADDRESS_MAX, FRIEND_NOTE_MAX, parseFriendAddress, type FriendAsked, type FriendRequestRow, type FriendsView } from "../../shared/friends.ts"
import { INVITE_EXPIRIES, type InviteExpiry } from "../../shared/group-people.ts"
import type { AgentTarget } from "../../shared/ipc.ts"
import type { AgentView, Result } from "../../shared/model.ts"
import { A2aAccessEditor } from "./A2aAccessEditor.tsx"
import { AgentAvatar } from "./AgentAvatar.tsx"
import { Modal } from "./BundleDialogs.tsx"

export type Feedback = { tone: "ok" | "warn"; text: string } | null
const CARD_STATES = { open: "可使用", used: "已使用", revoked: "已撤回", expired: "已过期" }
const CONTACT_STATES = { active: "已添加", pending_in: "申请添加你", pending_out: "等待对方接受", declined: "已拒绝", removed: "已移除" }
const ERRORS: Record<string, string> = {
  invalid_code: "名片不完整，请重新复制整张名片。",
  own_code: "这是你的名片，请发给需要添加的联系人。",
  invite_invalid: "名片无效，请对方重新生成。",
  invite_locked: "名片已锁定，请对方重新生成。",
  invite_expired: "名片已过期，请对方重新生成。",
  invite_used: "这张名片已经用过，请对方重新生成。",
  invite_revoked: "对方已撤回名片，请索取新名片。",
  invites_full: "已有 20 张未使用的名片，请先撤回旧名片。",
  pending_full: "对方的待处理申请过多，请稍后再试。",
  contacts_full: "联系人与申请数量已达上限，请先清理。",
  engine_key_mismatch: "对方的设备与名片不符，已停止连接。请通过其他渠道核对设备指纹。",
  peer_unreachable: "暂时无法连接对方。请检查网络并确认对方的 Flybots 正在运行，然后重试。",
  peer_unsupported: "对方的版本太旧。请对方更新 Flybots；如果对方登录了服务器，还要更新那台服务器。",
  private_address: "这是内网设备，请确认你认识对方再继续。",
  invalid_link: "从你这边连不到对方的电脑。请换个方向，由对方来加你：对方填你的好友地址，或者用你的名片。",
  no_public_origin: "本机还没有可供对方连接的地址。请在网络设置中启用 A2A 局域网共享或配置 P2P 中继，保存后重启 VoxLoom。你也可以使用对方的名片添加联系人。",
  state_conflict: "联系人状态已变化，请刷新后重试。",
  signature_refused: "对方未接受本机签名，请重试或索取新名片。",
  own_server: "你也在这台服务器上，直接填对方的用户名就行。",
  server_unreachable: "这个地址没有响应。请核对地址，并确认你和那台服务器在同一个网络里。",
  user_not_found: "那台服务器上没有这个用户名，请核对拼写。",
  tries_exceeded: "发得太频繁了，请一小时后再试。",
  not_found: "该联系人已不存在，请刷新联系人列表。",
  not_active: "请先等对方接受联系人申请。",
  agent_not_granted: "对方未共享这个 Agent，请刷新列表或联系对方。",
  budget_exceeded: "今日次数已用尽，请在 UTC 次日再试。",
  group_invites_disabled: "对方已关闭群聊邀请和私聊，请联系对方开启。",
  groups_unavailable: "对方的 VoxLoom 暂不支持群聊，请对方检查设置。",
  not_group_admin: "请联系群管理员邀请联系人。",
  a2a_unavailable: "这个 Agent 暂时无法通过联系人连接调用，请稍后重试。",
  no_engine: "当前 VoxLoom 不支持联系人，请在设置中检查更新。",
}

function words(message: string) {
  if (message === "That contact card is no longer held here. Make a new one, or copy theirs again.") {
    return "名片的临时凭证已过期。请重新生成名片，或再次读取对方的名片。"
  }
  const key = Object.keys(CONTACT_REFUSALS).find((k) => CONTACT_REFUSALS[k] === message)
  return (key && ERRORS[key]) || engineWords(message)
}
function alertFor(message: string): Feedback { return { tone: "warn", text: words(message) } }
export function Notice({ value }: { value: Feedback }) {
  return value && <p className="ct-notice" role={value.tone === "warn" ? "alert" : "status"}>{value.text}</p>
}

export function dateTime(ms: number) {
  return new Date(ms).toLocaleString("zh-CN", { dateStyle: "medium", timeStyle: "short" })
}
export function shareable(agent: AgentView) { return agent.owned && agent.enabled && agent.kind !== "a2a" }
export function Portrait({ name }: { name: string }) {
  const first = Array.from(name.trim())[0] ?? "?"
  return <span className="ct-portrait" data-tint={first.codePointAt(0)! % 4} aria-hidden="true">{first.toUpperCase()}</span>
}
function Fingerprint({ value, mine = false }: { value: string; mine?: boolean }) {
  return <div className="ct-print"><Icon name="scan" size={17} />{mine ? "本机指纹" : "对方的设备指纹"}<code>{value || "暂不可用"}</code></div>
}

interface ContactsPanelProps {
  threads?: ContactThreads | undefined
  /** The person's Agents on the engine that holds their contacts. */
  agentsOf?: ((botId: string) => readonly AgentView[]) | undefined
  onOpenGroup?: ((botId: string, groupId: string) => void) | undefined
  onOpenNetwork?: (() => void) | undefined
  /** The switch between people and teams, in place of the title. */
  tabs?: ReactNode
}

interface ListProps extends Pick<ContactsPanelProps, "onOpenNetwork" | "threads" | "tabs"> {
  view: ContactsView | null
  busy: boolean
  feedback: Feedback
  onShare(): void
  onAdd(): void
  onSync(): void
  onAccept(contactId: string): void
  onDecline(contactId: string): void
  onRemove(contactId: string): void
  onChat?: ((contactId: string) => void) | undefined
  groupInvites?: readonly ContactGroupInviteRowView[] | undefined
  localAgents?: readonly AgentView[] | undefined
  onAcceptGroupInvite?: ((inviteId: string, agents: AgentTarget[], asHumanOnly: boolean) => void) | undefined
  onDeclineGroupInvite?: ((inviteId: string) => void) | undefined
  friends?: FriendsView | null | undefined
  onFriend?: ((request: FriendRequestRow, answer: "accept" | "remove" | "block") => void) | undefined
}

function FriendRequest({ request, actions }: { request: FriendRequestRow; actions: ListProps }) {
  const { busy, onFriend, friends } = actions
  const incoming = request.direction === "in", connecting = request.state === "connecting"
  const server = friends?.places.find((place) => place.botId === request.botId)?.name
  return (
    <div className="ct-stack">
      <div className="ct-profile">
        <Portrait name={request.name} />
        <div className="ct-spacer"><h2>{request.name}</h2><p>{incoming ? "想加你为好友" : "等待对方接受"} · {dateTime(request.createdAt)}{server && " · " + server}</p></div>
      </div>
      {request.note && <p className="ct-note">{request.note}</p>}
      <p className="ct-dim">{connecting ? "已经同意，正在连接两边的电脑。两边的 Flybots 都开着时会自动完成。"
        : incoming ? "接受后可以私聊，对方也可以直接拉你进群。对方不能使用你的 bot，除非你另外授权。" : "对方接受后会出现在好友里。"}</p>
      <div className="ct-actions">
        {incoming && <button type="button" className="primary" disabled={busy} onClick={() => onFriend?.(request, "accept")}>{connecting ? "现在重试" : "接受"}</button>}
        <button type="button" disabled={busy} onClick={() => onFriend?.(request, "remove")}>{!incoming ? "撤回申请" : connecting ? "取消" : "拒绝"}</button>
        {incoming && !connecting && <button type="button" className="ct-remove" disabled={busy} onClick={() => onFriend?.(request, "block")}>拒绝并拉黑</button>}
      </div>
    </div>
  )
}

function Invitation({ invite, actions }: { invite: ContactGroupInviteRowView; actions: ListProps }) {
  const { busy, onAcceptGroupInvite, onDeclineGroupInvite } = actions
  const owned = invite.kind === "group" ? actions.localAgents?.filter(shareable) ?? [] : []
  const [selected, setSelected] = useState<string[]>([])
  const picked = owned.filter((a) => selected.includes(a.ref)).map(({ ownerAccountId, agentId }) => ({ ownerAccountId, agentId }))
  const incoming = invite.direction === "in"
  return (
    <div className="ct-stack">
      <div className="ct-profile">
        <span className="ct-portrait"><Icon name={invite.kind === "group" ? "users" : "message"} size={24} /></span>
        <div>
          <h2>{invite.kind === "group" ? invite.groupName : "私聊邀请"}</h2>
          <p>{incoming ? "来自 " : "已邀请 "}{invite.contactName} · {dateTime(invite.expiresAt)} 到期</p>
        </div>
      </div>
      {invite.note && <p className="ct-note">{invite.note}</p>}
      {incoming ? (
        <>
          {owned.length > 0 && (
            <fieldset className="ct-options" disabled={busy}>
              <legend>一起加入的 Agent</legend>
              <p className="ct-dim">留空即可仅以本人身份加入。</p>
              {owned.map((agent) => (
                <label key={agent.ref} className="ct-check">
                  <input type="checkbox" checked={selected.includes(agent.ref)} onChange={(e) => {
                    setSelected(e.target.checked ? [...selected, agent.ref] : selected.filter((id) => id !== agent.ref))
                  }} />
                  {agent.name}
                </label>
              ))}
            </fieldset>
          )}
          <div className="ct-actions">
            <button type="button" className="primary" disabled={busy || !onAcceptGroupInvite}
              onClick={() => onAcceptGroupInvite?.(invite.inviteId, picked, picked.length === 0)}>
              {invite.kind === "dm" ? "接受私聊" : picked.length ? "加入群聊（含 " + picked.length + " 个 Agent）" : "加入群聊"}
            </button>
            <button type="button" disabled={busy || !onDeclineGroupInvite} onClick={() => onDeclineGroupInvite?.(invite.inviteId)}>拒绝邀请</button>
          </div>
        </>
      ) : <p className="ct-dim">邀请已发出，正在等待对方接受。</p>}
    </div>
  )
}

type Thread = {
  draft: string
  history: { message: string; reply: string }[]
  conversationId?: string
  sending: boolean
  error: string | null
}
const emptyThread: Thread = { draft: "", history: [], sending: false, error: null }

// Per-window memory, held by the app across navigation. No messages or drafts are written to disk.
// A late reply must still belong to the exact request that started it, even after removing a contact.
export class ContactThreads {
  #data = new Map<string, Thread>()
  #fingerprint: string | null = null
  #listeners = new Set<() => void>()
  subscribe = (listen: () => void) => {
    this.#listeners.add(listen)
    return () => { this.#listeners.delete(listen) }
  }
  snapshot = (): ReadonlyMap<string, Thread> => this.#data
  hasUnsent = () => Array.from(this.#data.values()).some(thread => thread.sending || thread.draft.trim() !== "")
  #publish(next: Map<string, Thread>) {
    this.#data = next
    for (const listener of this.#listeners) listener()
  }
  /** Drops the conversations of those who are gone. */
  retain(present: ReadonlySet<string>) {
    const next = new Map(this.#data)
    for (const key of next.keys()) if (!present.has(key.split("/")[0]!)) next.delete(key)
    if (this.#data.size !== next.size) this.#publish(next)
  }
  reconcile(view: ContactsView) {
    const changedDevice = this.#fingerprint && view.yourFingerprint && this.#fingerprint !== view.yourFingerprint
    if (view.yourFingerprint) this.#fingerprint = view.yourFingerprint
    const active = new Set(view.contacts.filter((row) => row.state === "active").map((row) => row.contactId))
    const next = new Map(this.#data)
    for (const key of next.keys()) if (changedDevice || !active.has(key.split("/")[0]!)) next.delete(key)
    if (this.#data.size !== next.size) this.#publish(next)
  }
  write(key: string, value: Thread, expected: Thread | undefined) {
    if (this.#data.get(key) !== expected) return false
    this.#publish(new Map(this.#data).set(key, value))
    return true
  }
}

type Ask = (peerId: string, agentId: string, input: { message: string; conversationId?: string }) => Promise<Result<ContactPeerAskOutcome>>

/** `peerId` is a contact, or a team in TeamsPanel. */
export function useThreads(store: ContactThreads | undefined, ask: Ask) {
  const [memory] = useState(() => store ?? new ContactThreads())
  const threads = useSyncExternalStore(memory.subscribe, memory.snapshot, memory.snapshot)

  const sessions = (contactId: string, agentId: string) => {
    const key = contactId + "/" + agentId
    const existing = threads.get(key)
    const thread = existing ?? emptyThread
    const write = (next: Thread, expected = existing) => memory.write(key, next, expected)
    async function send() {
      const message = thread.draft.trim()
      if (thread.sending || !message) return
      const pending = { ...thread, sending: true, error: null }
      if (!write(pending)) return
      const result = await ask(contactId, agentId, {
        message, ...(thread.conversationId ? { conversationId: thread.conversationId } : {}),
      })
      if (!result.ok) {
        write({ ...thread, error: words(result.error.message) }, pending)
        return
      }
      const { status, question, answer, conversationId } = result.value
      if (["failed", "cancelled", "rejected", "expired"].includes(status)) {
        write({ ...thread, error: (status === "cancelled" ? "任务已取消。" : "任务未完成。") + (answer || question || "请检查后重试。") }, pending)
        return
      }
      const reply = [answer, question !== answer ? question : null].filter(Boolean).join("\n\n")
        || (status === "completed" ? "任务已完成，没有返回文本。" : "当前任务状态为 " + status)
      write({ ...emptyThread, conversationId, history: [...thread.history, { message, reply }] }, pending)
    }
    return { thread, write, send }
  }
  const summaries = new Map<string, { turns: number; sending: boolean; draft: boolean; failed: boolean }>()
  for (const [key, thread] of threads) {
    const id = key.split("/")[0]!
    const item = summaries.get(id) ?? { turns: 0, sending: false, draft: false, failed: false }
    item.turns += thread.history.length
    item.sending ||= thread.sending
    item.draft ||= !!thread.draft
    item.failed ||= !!thread.error
    summaries.set(id, item)
  }
  return { memory, sessions, summaries }
}

type Threads = ReturnType<typeof useThreads>["sessions"]

export function Conversation({ agent, session }: { agent: Pick<ContactPeerAgentView, "name" | "remainingToday">; session: ReturnType<Threads> }) {
  const { thread, write, send } = session
  const log = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight
  }, [thread.history, thread.sending])
  const exhausted = agent.remainingToday === 0
  const blocked = exhausted || thread.sending
  return (
    <div className="ct-conversation">
      <div className="ct-log" role="log" aria-label={"与 " + agent.name + " 的对话"} ref={log}>
        {thread.history.map(({ message, reply }, index) => (
          <div key={index}>
            <p className="ct-outbound" aria-label="我">{message}</p>
            <p className="ct-inbound" aria-label={agent.name}>{reply}</p>
          </div>
        ))}
        {thread.sending && <><p className="ct-outbound">{thread.draft}</p><p className="ct-dim">等待 {agent.name} 回复…</p></>}
      </div>
      {thread.error && <Notice value={{ tone: "warn", text: thread.error }} />}
      {exhausted && <p className="ct-dim">今日次数已用尽，请在 UTC 次日刷新后重试。</p>}
      <form className="ct-composer" onSubmit={(event) => { event.preventDefault(); if (!blocked) void send() }}>
        <textarea rows={2} autoFocus aria-label={"给 " + agent.name + " 发消息"} placeholder={"输入给 " + agent.name + " 的消息"}
          value={thread.draft} disabled={blocked} maxLength={64000}
          onChange={(e) => write({ ...thread, draft: e.target.value, error: null })}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing || e.keyCode === 229) return
            e.preventDefault()
            e.currentTarget.form?.requestSubmit()
          }} />
        <div className="ct-actions">
          {thread.history.length > 0 && (
            <button type="button" disabled={thread.sending} onClick={() => write({ ...emptyThread, draft: thread.draft })}>新对话</button>
          )}
          <span className="ct-spacer" />
          <small>Shift + Enter 换行</small>
          <button type="submit" className="primary" disabled={blocked || !thread.draft.trim()}>
            <Icon name="send" size={15} />{thread.sending ? "发送中…" : thread.error ? "重试" : "发送"}
          </button>
        </div>
      </form>
    </div>
  )
}

function PeerAgents({ contact, sessions, turns }: { contact: ContactRowView; sessions: Threads; turns: number }) {
  const [agents, setAgents] = useState<ContactPeerAgentView[] | null>(null)
  const [open, setOpen] = useState<string | null>(null)
  const [updated, setUpdated] = useState<string | null>(null)
  const [error, setError] = useState<Feedback>(null)
  const [checking, setChecking] = useState(true)
  const sequence = useRef(0)
  const current = open === null ? null : sessions(contact.contactId, open)
  async function refresh() {
    const request = ++sequence.current
    setChecking(true)
    setError(null)
    const result = await window.flybots.contactPeerAgents(contact.contactId)
    if (request !== sequence.current) return
    setChecking(false)
    if (!result.ok) { setError(alertFor(result.error.message)); return }
    setAgents(result.value)
    setUpdated(new Date().toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" }))
  }
  // Refresh the remaining quota when a reply arrives, even while its thread is collapsed.
  useEffect(() => {
    void refresh()
    // The app can regain connectivity after an address change. Re-read the live list without replaying any messages.
    const retry = () => { if (!document.hidden) void refresh() }
    window.addEventListener("online", retry)
    return () => { sequence.current++; window.removeEventListener("online", retry) }
  }, [contact.contactId, turns])
  return (
    <div className="ct-stack">
      <div className="ct-actions">
        <strong>共享给我的 Agent{agents !== null && " · " + agents.length}</strong>
        <span className="ct-spacer" />
        {updated && <small>{error ? "上次获取 " : "更新于 "}{updated}</small>}
        <button type="button" disabled={checking} onClick={() => void refresh()}><Icon name="refresh" size={14} />{error ? "重试" : "刷新"}</button>
      </div>
      {checking && agents === null && <p role="status" className="ct-dim">正在获取 {contact.name} 共享的 Agent…</p>}
      <Notice value={error} />
      {!error && agents?.length === 0 && (
        <div className="ct-empty">
          <Icon name="layers" size={26} />
          <strong>{contact.name} 暂未共享 Agent</strong>
          <p>请对方在「我的授权」中勾选要共享的 Agent 并保存，然后在这里刷新。</p>
        </div>
      )}
      {agents?.map((agent) => {
        const expanded = agent.agentId === open
        const { thread } = sessions(contact.contactId, agent.agentId)
        const action = thread.sending ? "等待回复" : thread.error ? "发送失败" : thread.draft ? "草稿" : thread.history.length ? "继续对话" : "发消息"
        return (
          <div className="ct-peer" key={agent.agentId}>
            <div className="ct-actions">
              <AgentAvatar icon={builtinAgentIcon(null, agent.agentId)} />
              <div className="ct-agent-name">
                <strong>{agent.name}</strong>
                <small>{agent.dailyRuns === null ? "每日不限次" : "今日剩余 " + agent.remainingToday + " / " + agent.dailyRuns + " 次"}</small>
              </div>
              <button type="button" aria-expanded={expanded} onClick={() => setOpen(expanded ? null : agent.agentId)}>
                <Icon name="message" size={15} />{expanded ? "收起对话" : action}
              </button>
            </div>
            {agent.description && <p className="ct-dim">{agent.description}</p>}
            {expanded && current && <Conversation agent={agent} session={current} />}
          </div>
        )
      })}
    </div>
  )
}

function Grants({ contact, agents, botId }: { contact: ContactRowView; agents: readonly AgentView[]; botId: string }) {
  const [accessFor, setAccessFor] = useState<string | null>(null)
  const [saved, setSaved] = useState<ContactGrantsView | null>(null)
  const [allowInvites, setAllowInvites] = useState(false)
  const [join, setJoin] = useState<boolean | undefined>(undefined)
  const [limits, setLimits] = useState(new Map<string, string>())
  const [busy, setBusy] = useState(true)
  const [feedback, setFeedback] = useState<Feedback>(null)
  const eligible = agents.filter(shareable)
  const missing = saved?.agents.filter((grant) => !eligible.some((a) => a.agentId === grant.agentId)) ?? []
  async function apply(request: Promise<Result<ContactGrantsView>>, saving = false) {
    setBusy(true)
    setFeedback(null)
    const result = await request
    setBusy(false)
    if (!result.ok) { setFeedback(alertFor(result.error.message)); return }
    setSaved(result.value)
    setAllowInvites(result.value.allowGroupInvites)
    setJoin(result.value.joinGroups)
    setLimits(new Map(result.value.agents.map((grant) => [grant.agentId, String(grant.dailyRuns ?? "")])))
    if (saving) setFeedback({ tone: "ok", text: "已保存对 " + contact.name + " 的授权。" })
  }
  const load = () => apply(window.flybots.contactGrants(contact.contactId))
  useEffect(() => { void load() }, [contact.contactId])

  function change(agentId: string, value?: string) {
    const next = new Map(limits)
    if (value === undefined) next.delete(agentId)
    else next.set(agentId, value)
    setLimits(next)
    setFeedback(null)
  }

  function save() {
    if (limits.size > CONTACT_MAX_GRANTED_AGENTS) {
      setFeedback({ tone: "warn", text: "最多可共享 " + CONTACT_MAX_GRANTED_AGENTS + " 个 Agent，请减少选择。" })
      return
    }
    const entries = []
    for (const [agentId, limit] of limits) {
      const dailyRuns = limit === "" ? null : Number(limit)
      if (dailyRuns !== null && (!/^\d+$/u.test(limit) || dailyRuns < 1 || dailyRuns > CONTACT_DAILY_RUNS_MAX)) {
        setFeedback({ tone: "warn", text: "每日次数需为 1 至 " + CONTACT_DAILY_RUNS_MAX + " 的整数，不限次数请留空。" })
        return
      }
      // Do not silently create a grant if the Agent was disabled or changed ownership mid-edit.
      if (!eligible.some((a) => a.agentId === agentId) && !missing.some((a) => a.agentId === agentId)) {
        setFeedback({ tone: "warn", text: "可共享的 Agent 已变化，请重新打开此联系人的授权后再试。" })
        return
      }
      entries.push({ agentId, dailyRuns })
    }
    void apply(window.flybots.setContactGrants(contact.contactId, { agents: entries, allowGroupInvites: allowInvites, ...(join === undefined ? {} : { joinGroups: join }) }), true)
  }

  if (!saved) return busy ? <p className="ct-dim" role="status">正在读取授权…</p> : (
    <div className="ct-stack"><Notice value={feedback} /><div><button type="button" onClick={() => void load()}>重试</button></div></div>
  )
  return (
    <div className="ct-stack">
      <label className="ct-check ct-box">
        <input type="checkbox" disabled={busy} checked={allowInvites} onChange={(e) => { setAllowInvites(e.target.checked); setFeedback(null) }} />
        允许 {contact.name} 发起私聊或邀请我加入群聊
      </label>
      {join !== undefined && (
        <label className="ct-check ct-box">
          <input type="checkbox" disabled={busy || !allowInvites} checked={allowInvites && join} onChange={(e) => { setJoin(e.target.checked); setFeedback(null) }} />
          {contact.name} 可以直接拉我进群（不勾选时先问我）
        </label>
      )}
      <fieldset className="ct-options" disabled={busy}>
        <legend>共享我的 Agent</legend>
        <p className="ct-dim">仅共享勾选的 Agent。每日次数按 UTC 重置，留空表示不限次数。取消勾选并保存即可收回授权。</p>
        {eligible.length === 0 && <p className="ct-note">暂无可共享的本地 Agent，请先创建或启用一个。</p>}
        {eligible.map((agent) => {
          const grant = saved.agents.find((entry) => entry.agentId === agent.agentId)
          const limit = limits.get(agent.agentId)
          return (
            <div className="ct-grant" key={agent.ref}>
              <label className="ct-check">
                <input type="checkbox" checked={limit !== undefined} onChange={(e) => change(agent.agentId, e.target.checked ? String(grant?.dailyRuns ?? "") : undefined)} />
                <AgentAvatar icon={builtinAgentIcon(null, agent.ref)} />
                {agent.name}
              </label>
              {limit !== undefined && <div className="ct-actions">
                {grant && <small>今日已用 {grant.usedToday} 次</small>}
                <label>每日次数 <input value={limit} aria-label={agent.name + " 每日次数"} type="text" inputMode="numeric"
                  placeholder="不限" onChange={(e) => change(agent.agentId, e.target.value)} /></label>
                {grant && botId !== "" && <button type="button" aria-expanded={accessFor === agent.agentId} onClick={() => setAccessFor(accessFor === agent.agentId ? null : agent.agentId)}>工具权限</button>}
              </div>}
              {/* Only a saved grant has a caller to open more for. */}
              {grant && limit !== undefined && botId !== "" && accessFor === agent.agentId &&
                <A2aAccessEditor botId={botId} agent={{ ownerAccountId: agent.ownerAccountId, agentId: agent.agentId }} caller={`contact:${contact.contactId}`} />}
            </div>
          )
        })}
        {missing.map((grant) => (
          <label key={grant.agentId} className="ct-check">
            <input type="checkbox" checked={limits.has(grant.agentId)} onChange={(e) => change(grant.agentId, e.target.checked ? String(grant.dailyRuns ?? "") : undefined)} />
            {grant.agentId}（当前不可用，取消勾选可撤回已有授权）
          </label>
        ))}
      </fieldset>
      <Notice value={feedback} />
      <div className="ct-actions">
        <button type="button" className="primary" disabled={busy} onClick={save}>{busy ? "正在保存…" : "保存授权"}</button>
        <small>已勾选 {limits.size} 个 Agent</small>
      </div>
    </div>
  )
}

function ContactDetail({ row, actions, sessions, turns }: { row: ContactRowView; actions: ListProps; sessions: Threads; turns: number }) {
  const { busy, onChat, onAccept, onDecline, onRemove, onOpenNetwork, view, localAgents } = actions
  const [section, setSection] = useState("对方的 Agent")
  const [showGrants, setShowGrants] = useState(false)
  const active = row.state === "active"
  const relay = view?.relay
  return (
    <div className="ct-stack">
      <div className="ct-profile">
        <Portrait name={row.name} />
        <div className="ct-spacer">
          <h2>{row.name}</h2>
          <p>{CONTACT_STATES[row.state]}{row.note ? " · " + row.note : ""}</p>
        </div>
        {active && onChat && (
          <button type="button" className="primary" disabled={busy} onClick={() => onChat(row.contactId)} aria-label={"与 " + row.name + " 私聊"}>
            <Icon name="message" size={16} />私聊
          </button>
        )}
      </div>
      {row.noticePending && <p role="status" className="ct-note">变更尚未送达对方，Flybots 会自动重试。</p>}
      {active ? (
        <>
          <div className="ct-sections" role="group" aria-label="联系人详情">
            {["对方的 Agent", "我的授权", "连接详情"].map((tab) => (
              <button key={tab} type="button" aria-pressed={section === tab} onClick={() => {
                setSection(tab)
                if (tab === "我的授权") setShowGrants(true)
              }}>{tab}</button>
            ))}
          </div>
          <div hidden={section !== "对方的 Agent"}><PeerAgents contact={row} sessions={sessions} turns={turns} /></div>
          {showGrants && <div hidden={section !== "我的授权"}><Grants contact={row} agents={localAgents ?? []} botId={actions.view?.homeBotId ?? ""} /></div>}
          {section === "连接详情" && (
            <div className="ct-stack">
              <strong>核对设备身份（可选）</strong>
              <p className="ct-dim">想确认对方身份时，可以通过电话等可信渠道互相核对设备指纹。地址发生变化时，指纹仍可用于确认设备身份。</p>
              <Fingerprint value={row.fingerprint} />
              {view?.yourFingerprint && <Fingerprint mine value={view.yourFingerprint} />}
              <div className="ct-actions">
                <strong>本机 P2P 中继</strong>
                <span>{!relay ? "状态未知" : relay.connected ? "已连接" : relay.configured ? "未连接" : "未配置"}</span>
                <span className="ct-spacer" />
                {onOpenNetwork && <button type="button" onClick={onOpenNetwork}>网络设置</button>}
              </div>
              <div className="ct-actions ct-separate">
                <p className="ct-dim ct-spacer">移除后，双方将解除联系人关系，之后需要重新添加。</p>
                <button type="button" className="ct-remove" disabled={busy} onClick={() => onRemove(row.contactId)}>移除联系人</button>
              </div>
            </div>
          )}
        </>
      ) : (
        <>
          {row.state === "pending_in" && <p className="ct-dim">接受后可以私聊，对方也可以直接拉你进群。对方不能使用你的 bot，除非你另外授权。</p>}
          {row.state === "pending_in" ? (
            <div className="ct-actions">
              <button type="button" className="primary" disabled={busy} onClick={() => onAccept(row.contactId)}>接受申请</button>
              <button type="button" disabled={busy} onClick={() => onDecline(row.contactId)}>拒绝</button>
              <span className="ct-spacer" />
              <details><summary>核对对方身份（可选）</summary><Fingerprint value={row.fingerprint} /></details>
            </div>
          ) : row.state === "pending_out" ? (
            <div><button type="button" disabled={busy} onClick={() => onRemove(row.contactId)}>撤回申请</button></div>
          ) : (
            <p className="ct-dim">{row.endedBy === "you" ? "你" : row.endedBy === "them" ? "对方" : ""}
              {row.state === "declined" ? "已拒绝申请" : "已移除联系人"}。需要时可以重新添加。</p>
          )}
        </>
      )}
    </div>
  )
}

type Entry = ContactRowView | ContactGroupInviteRowView | FriendRequestRow
const keyOf = (entry: Entry) => "requestId" in entry ? entry.requestId : "inviteId" in entry ? entry.inviteId : entry.contactId
const titleOf = (entry: Entry) => "inviteId" in entry ? entry.kind === "dm" ? entry.contactName : entry.groupName : entry.name

/** People and invitations share a single directory. Only the selected contact opens a peer connection. */
export function ContactsListView(props: ListProps) {
  const { view, groupInvites = [], busy, feedback, onShare, onAdd, onSync, onOpenNetwork } = props
  const [query, setQuery] = useState("")
  const [selected, setSelected] = useState<string | null>(null)
  const [inDetail, setInDetail] = useState(false)
  const { memory, sessions, summaries } = useThreads(props.threads, (contactId, agentId, input) => window.flybots.askContactPeerAgent(contactId, agentId, input))
  useEffect(() => { if (view) memory.reconcile(view) }, [memory, view])
  const rows = view?.contacts ?? []
  const pending = groupInvites.filter((invite) => invite.state === "pending")
  const active = rows.filter((row) => row.state === "active")
  const requests = props.friends?.requests ?? []
  const groups: [string, Entry[]][] = [
    ["好友申请", [...requests.filter((request) => request.direction === "in"), ...rows.filter((row) => row.state === "pending_in")]],
    ["收到的邀请", pending.filter((invite) => invite.direction === "in")],
    ["我的好友", active],
    ["已发出", [...requests.filter((request) => request.direction === "out"), ...rows.filter((row) => row.state === "pending_out"), ...pending.filter((invite) => invite.direction === "out")]],
    ["对方没有接受", rows.filter((row) => row.state === "declined")],
  ]
  const search = query.trim().toLowerCase()
  const filtered = groups.map(([name, entries]) => ({
    name, entries: entries.filter((item) =>
      [titleOf(item), item.note, "inviteId" in item ? item.contactName : ""].some((s) => s?.toLowerCase().includes(search))),
  })).filter((group) => group.entries.length)
  const current = filtered.flatMap((group) => group.entries).find((item) => keyOf(item) === selected)
    ?? (search ? undefined : filtered[0]?.entries[0])
  const currentId = current && keyOf(current)
  useEffect(() => { if (currentId) setSelected(currentId) }, [currentId])
  const ready = !!view?.supported
  const open = ready && !!current && currentId === selected && inDetail
  const showEmpty = ready && rows.length + pending.length + requests.length === 0
  const returnToList = () => setInDetail(false)
  return (
    <section className="contacts-workspace" aria-label="联系人" data-detail={open}>
      <header className="ct-toolbar">
        {open && <button className="ct-back" type="button" onClick={returnToList} aria-label="返回联系人列表"><Icon name="arrow-left" /></button>}
        {props.tabs ?? <h1>联系人</h1>}
        <span className="ct-spacer" />
        <button type="button" disabled={busy} onClick={onSync} aria-label="同步联系人和邀请" title="同步联系人和邀请"><Icon name="refresh" size={16} /></button>
        <button type="button" disabled={busy || !ready} onClick={onShare}>我的名片</button>
        <button type="button" className="primary" disabled={busy || !ready} onClick={onAdd}><Icon name="plus" size={16} />加好友</button>
      </header>
      <Notice value={feedback} />
      {!ready ? (
        <div className="ct-empty">
          {view ? <p role="alert">{words(view.reason || NO_CONTACTS_ENGINE)}</p>
            : feedback?.tone !== "warn" && <p role="status">正在读取联系人…</p>}
          {(view || feedback?.tone === "warn") && <button type="button" disabled={busy} onClick={onSync}>重试</button>}
        </div>
      ) : showEmpty ? (
        <div className="ct-empty ct-welcome">
          <span className="ct-portrait"><Icon name="users" size={30} /></span>
          <h2>添加第一位好友</h2>
          <p>复制「我的名片」发给对方，或点「加好友」粘贴对方的名片，双方直接成为好友。</p>
          <div className="ct-actions">
            <button type="button" className="primary" disabled={busy} onClick={onAdd}>加好友</button>
            <button type="button" disabled={busy} onClick={onShare}>生成我的名片</button>
          </div>
          {onOpenNetwork && <button type="button" className="ct-link" onClick={onOpenNetwork}>网络设置</button>}
        </div>
      ) : (
        <div className="ct-body">
          <aside className="ct-directory" aria-label="联系人列表">
            <label className="ct-search">
              <Icon name="search" size={16} />
              <input type="search" aria-label="搜索联系人、备注或群聊" placeholder="搜索联系人、备注或群聊" value={query}
                onChange={(e) => { setQuery(e.target.value); returnToList() }} />
            </label>
            <div className="ct-scroll">
              {!filtered.length && <div className="ct-empty"><p>没有匹配的联系人或邀请</p><button type="button" onClick={() => setQuery("")}>清除搜索</button></div>}
              {filtered.map(({ name, entries }) => (
                <section key={name} aria-label={name}>
                  <h3>{name}<span>{entries.length}</span></h3>
                  {entries.map((item) => {
                    const id = keyOf(item)
                    const title = titleOf(item)
                    const info = summaries.get(id)
                    const chat = info?.sending ? "等待 Agent 回复" : info?.failed ? "消息发送失败" : info?.draft ? "有未发送的草稿" : null
                    const subtitle = "requestId" in item
                      ? item.state === "connecting" ? "已同意，正在连接" : item.direction === "in" ? item.note || "想加你为好友" : "等待对方接受"
                      : "inviteId" in item
                      ? (item.kind === "dm" ? "私聊" : "群聊") + " · " + (item.direction === "in" ? "来自 " : "已邀请 ") + item.contactName
                      : item.noticePending ? "变更待送达" : item.state === "active" ? chat || item.note || CONTACT_STATES.active : CONTACT_STATES[item.state]
                    return (
                      <button className="ct-entry" type="button" key={id} aria-pressed={!!current && id === keyOf(current)}
                        onClick={() => { setSelected(id); setInDetail(true) }}>
                        {"inviteId" in item ? <span className="ct-portrait"><Icon name={item.kind === "dm" ? "message" : "users"} /></span> : <Portrait name={title} />}
                        <span className="ct-label"><strong>{title}</strong><small>{subtitle}</small></span>
                      </button>
                    )
                  })}
                </section>
              ))}
            </div>
            {onOpenNetwork && <button type="button" className="ct-link" onClick={onOpenNetwork}><Icon name="network" size={15} />网络设置</button>}
          </aside>
          <div className="ct-detail" key={current && keyOf(current)}>
            {!current ? <div className="ct-empty">请选择联系人或邀请</div>
              : "requestId" in current ? <FriendRequest request={current} actions={props} />
              : "inviteId" in current ? <Invitation invite={current} actions={props} />
                : <ContactDetail row={current} actions={props} sessions={sessions} turns={summaries.get(current.contactId)?.turns ?? 0} />}
          </div>
        </div>
      )}
    </section>
  )
}
interface ShareProps {
  outcome: ContactCardOutcome | null
  cards: ContactCardRow[] | null
  expiry: InviteExpiry
  note: string
  busy: boolean
  feedback: Feedback
  onExpiry(days: InviteExpiry): void
  onNote(note: string): void
  onCreate(rotate?: boolean): void
  onCopy(): void
  onRevoke(inviteId: string): void
  onClose(): void
}

export function ShareCardDialogView({
  outcome, cards, busy, feedback, fingerprint, onCreate, onCopy, onRevoke, onClose, onOpenNetwork,
}: ShareProps & Pick<ContactsPanelProps, "onOpenNetwork"> & { fingerprint?: string | null }) {
  const mine = outcome?.status === "ready" ? outcome.yourFingerprint : fingerprint
  return (
    <Modal title="我的名片" busy={busy} onClose={onClose}>
      <div className="ct-dialog ct-stack">
        {mine && <Fingerprint mine value={mine} />}
        {outcome?.status === "no_public_origin" ? (
          <>
            <Notice value={alertFor(outcome.reason)} />
            {onOpenNetwork && <div><button type="button" onClick={onOpenNetwork}>打开网络设置</button></div>}
          </>
        ) : (
          <>
            <p className="ct-dim">这张名片可重复使用。对方添加后，双方会直接成为好友，群聊邀请也会直接可见。重置后旧名片失效。</p>
            <div className="ct-actions">
              {outcome?.status === "ready" ? (
                <button type="button" className="primary" disabled={busy} onClick={onCopy}><Icon name="copy" size={15} />复制我的名片</button>
              ) : (
                <button type="button" className="primary" disabled={busy} onClick={() => onCreate(false)}><Icon name="copy" size={15} />复制我的名片</button>
              )}
              <button type="button" disabled={busy} onClick={() => onCreate(true)}>重置名片</button>
            </div>
            {outcome?.status === "ready" && <small className="ct-dim">有效期至 {dateTime(outcome.expiresAt)}</small>}
          </>
        )}
        <Notice value={feedback} />
        {cards && cards.length > 0 && (
          <div className="ct-stack ct-separate">
            <strong>名片记录</strong>
            {cards.map((card) => (
              <div key={card.inviteId} className="ct-actions">
                <span>{CARD_STATES[card.state]}</span>
                <small className="ct-spacer">{card.note && card.note + " · "}{dateTime(card.expiresAt)} 到期</small>
                {card.state === "open" && <button type="button" disabled={busy} onClick={() => onRevoke(card.inviteId)}>撤回名片</button>}
              </div>
            ))}
          </div>
        )}
        <div className="ct-actions"><span className="ct-spacer" /><button type="button" disabled={busy} onClick={onClose}>关闭</button></div>
      </div>
    </Modal>
  )
}

interface AddProps {
  preview: ContactPreviewView | null
  trustPrivate: boolean
  busy: boolean
  feedback: Feedback
  code?: string
  onCode?(value: string): void
  onPaste(): void
  onSubmitCode?(): void
  onTrustPrivate(value: boolean): void
  onConnect(): void
  onByUsername?: (() => void) | undefined
  onClose(): void
}

export function AddContactDialogView({ preview, busy, feedback, code = "", onCode, onPaste, onSubmitCode, onConnect, onByUsername, onClose }: AddProps) {
  const state = preview?.existing?.state
  return (
    <Modal title="添加好友" busy={busy} onClose={onClose}>
      <div className="ct-dialog ct-stack">
        {preview === null ? (
          <>
            <p>粘贴对方的 Flybots 名片（<code>vxc1_…</code>）或从剪贴板读取，添加后双方直接成为好友。</p>
            <div><button type="button" className="primary" disabled={busy} onClick={onPaste}><Icon name="copy" size={16} />从剪贴板读取</button></div>
            {onCode && (
              <label className="ct-field">或粘贴名片
                <input value={code} placeholder="vxc1_…" spellCheck={false} autoComplete="off" disabled={busy}
                  onChange={(event) => onCode(event.target.value)}
                  onKeyDown={(event) => { if (event.key === "Enter" && !event.nativeEvent.isComposing && code.trim() !== "") onSubmitCode?.() }} />
              </label>
            )}
            {onSubmitCode && code.trim() !== "" && (
              <div><button type="button" disabled={busy} onClick={onSubmitCode}>读取名片</button></div>
            )}
          </>
        ) : (
          <>
            <div className="ct-profile">
              <Portrait name={preview.name} />
              <div><strong>{preview.name}</strong>{preview.note && <p>{preview.note}</p>}</div>
            </div>
            <details><summary>核对对方身份（可选）</summary><Fingerprint value={preview.fingerprint} /><p className="ct-dim">应和对方「我的名片」里的本机指纹一致。</p></details>
            {state === "active" || state === "pending_out" ? (
              <p className="ct-note">{state === "active" ? "对方已是你的好友。" : "已向对方发送申请，请等待对方接受。"}</p>
            ) : (
              <>
                {state === "pending_in" && <p className="ct-note">对方也已申请添加你。接受后，你们将成为好友。</p>}
                <div><button type="button" className="primary" disabled={busy} onClick={onConnect}>
                  {state === "pending_in" ? "接受申请" : "立即添加"}
                </button></div>
              </>
            )}
          </>
        )}
        <Notice value={feedback} />
        <div className="ct-actions">{onByUsername && <button type="button" className="ct-link" disabled={busy} onClick={onByUsername}>通过用户名添加</button>}<span className="ct-spacer" /><button type="button" disabled={busy} onClick={onClose}>关闭</button></div>
      </div>
    </Modal>
  )
}

// Also discard a handle received after an account change or after leaving the page.
function useHeldCard() {
  const held = useRef<string | null>(null)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      if (held.current) void window.flybots.discardContactCard(held.current)
      held.current = null
    }
  }, [])
  return (handle: string | null) => {
    if (held.current && held.current !== handle) void window.flybots.discardContactCard(held.current)
    if (handle && !mounted.current) void window.flybots.discardContactCard(handle)
    else held.current = handle
  }
}

function ShareCardDialog({ onClose, onOpenNetwork, fingerprint }: Pick<ContactsPanelProps, "onOpenNetwork"> & { onClose(): void; fingerprint: string | null }) {
  const [outcome, setOutcome] = useState<ContactCardOutcome | null>(null)
  const [cards, setCards] = useState<ContactCardRow[] | null>(null)
  const [expiry, setExpiry] = useState<InviteExpiry>(7)
  const [note, setNote] = useState("")
  const [busy, setBusy] = useState(true)
  const [feedback, setFeedback] = useState<Feedback>(null)
  const hold = useHeldCard()
  async function readCards() {
    const result = await window.flybots.contactCards()
    setBusy(false)
    if (!result.ok) { setFeedback(alertFor(result.error.message)); return }
    setCards(result.value.cards)
    if (!result.value.supported) setFeedback(alertFor(result.value.reason || NO_CONTACTS_ENGINE))
  }
  useEffect(() => { void readCards() }, [])

  async function create(rotate = false) {
    setBusy(true)
    setFeedback(null)
    const result = await window.flybots.createContactCard({ reusable: true, ...(rotate ? { rotate: true } : {}), ...(note.trim() && { note: note.trim() }) })
    if (!result.ok) { setBusy(false); setFeedback(alertFor(result.error.message)); return }
    if (result.value.status === "ready") {
      hold(result.value.handle)
      const copied = await window.flybots.copyContactCard(result.value.handle)
      setFeedback(copied.ok ? { tone: "ok", text: rotate ? "已重置并复制新的名片。" : "名片已复制，发送给对方即可互加好友。" } : alertFor(copied.error.message))
    }
    setOutcome(result.value)
    await readCards()
  }
  async function copy() {
    if (outcome?.status !== "ready") return
    setBusy(true)
    const result = await window.flybots.copyContactCard(outcome.handle)
    setBusy(false)
    setFeedback(result.ok ? { tone: "ok", text: "名片已复制，请通过私信发送给对方。" } : alertFor(result.error.message))
  }
  async function revoke(id: string) {
    setBusy(true)
    const result = await window.flybots.revokeContactCard(id)
    setBusy(false)
    if (!result.ok) { setFeedback(alertFor(result.error.message)); return }
    setCards(result.value.cards)
    if (outcome?.status === "ready" && outcome.inviteId === id) { hold(null); setOutcome(null) }
    setFeedback({ tone: "ok", text: "名片已撤回。" })
  }
  return <ShareCardDialogView outcome={outcome} cards={cards} expiry={expiry} note={note} busy={busy} feedback={feedback}
    fingerprint={fingerprint} onExpiry={setExpiry} onNote={setNote} onClose={onClose}
    onOpenNetwork={onOpenNetwork} onCreate={create} onCopy={copy} onRevoke={revoke} />
}

function AddContactDialog({ onClose, onAdded, onByUsername }: { onClose(): void; onAdded(view: ContactsView, message: string): void; onByUsername?(): void }) {
  const [preview, setPreview] = useState<ContactPreviewView | null>(null)
  const [code, setCode] = useState("")
  const [trustPrivate, setTrustPrivate] = useState(true)
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState<Feedback>(null)
  const hold = useHeldCard()
  async function read(source: { mode: "clipboard" } | { mode: "text"; code: string }) {
    setBusy(true)
    setFeedback(null)
    const result = await window.flybots.previewContactCard(source)
    setBusy(false)
    if (!result.ok) { setFeedback(alertFor(result.error.message)); return }
    if (result.value.status === "empty") { setFeedback(alertFor("没有读到名片，请复制完整名片后重试。")); return }
    hold(result.value.preview.handle)
    setPreview(result.value.preview)
    setTrustPrivate(true)
  }
  async function connect() {
    if (!preview) return
    setBusy(true)
    setFeedback(null)
    const result = await window.flybots.connectContact(preview.handle, true)
    setBusy(false)
    if (!result.ok) {
      setFeedback(alertFor(result.error.message))
      if (result.error.code !== "unavailable") { hold(null); setPreview(null) }
      return
    }
    const added = result.value.contacts.find((c) => c.fingerprint === preview.fingerprint && c.name === preview.name)
    const msg = added?.state === "active"
      ? `已和 ${preview.name} 互为好友！`
      : preview.existing?.state === "pending_in" ? "已接受 " + preview.name + " 的申请。" : "申请已发送，等待对方接受。"
    onAdded(result.value, msg)
    onClose()
  }
  return <AddContactDialogView preview={preview} trustPrivate={trustPrivate} busy={busy} feedback={feedback} code={code} onCode={setCode}
    onTrustPrivate={setTrustPrivate} onClose={onClose} onByUsername={onByUsername}
    onPaste={() => void read({ mode: "clipboard" })} onSubmitCode={() => void read({ mode: "text", code })} onConnect={connect} />
}

export const askedText = (next: FriendAsked, name: string) => next.outcome === "sent" ? "申请已发给 " + name + "。"
  : next.outcome === "connected" ? "你和 " + name + " 已经是好友了。" : "已同意 " + name + "。对方的电脑现在连不上，两边的 Flybots 都开着时会自动完成。"

export function AddFriendDialog({ friends, onClose, onCard, onAsked, onRequested, onChanged }: {
  friends: FriendsView | null; onClose(): void; onCard(): void; onAsked(next: FriendAsked, name: string): void; onRequested(next: ContactsView, name: string): void; onChanged(next: FriendsView): void
}) {
  const places = friends?.places ?? [], usable = places.filter((place) => place.problem === null)
  const [botId, setBotId] = useState("")
  const [username, setUsername] = useState("")
  const [note, setNote] = useState("")
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState<Feedback>(null)
  const place = usable.find((item) => item.botId === botId) ?? usable[0]
  // Everybody of one server is found there by name alone, also when the whole address was typed.
  const typed = username.trim(), address = parseFriendAddress(typed)
  const known = address === null ? undefined : usable.find((item) => item.address !== null && parseFriendAddress(item.address)?.server === address.server)
  const name = address?.username ?? typed, at = known ?? (typed.includes("@") ? undefined : place)
  function ask() {
    const extra = note.trim() === "" ? {} : { note: note.trim() }
    if (at !== undefined) void run(window.flybots.askFriend(at.botId, { username: name, ...extra }), (next) => { onAsked(next, name); onClose() })
    else if (address !== null) void run(window.flybots.requestContact({ address: typed, ...extra }), (next) => { onRequested(next, name); onClose() })
    else setFeedback(alertFor(BAD_FRIEND_ADDRESS))
  }
  async function run<T>(operation: Promise<Result<T>>, done: (value: T) => void) {
    setBusy(true)
    setFeedback(null)
    const result = await operation
    setBusy(false)
    if (result.ok) done(result.value)
    else setFeedback(alertFor(result.error.message))
  }
  return (
    <Modal title="加好友" busy={busy} onClose={onClose}>
      <div className="ct-dialog ct-stack">
        {friends === null ? <p role="status">正在读取…</p> : (
          <form className="ct-stack" onSubmit={(event) => { event.preventDefault(); if (typed) ask() }}>
            {place === undefined && (places.length === 0 ? <p>{friends.reason}</p> : places.map((item) => <p key={item.botId} role="alert">{item.name}：{words(item.problem ?? "")}</p>))}
            {usable.length > 1 && <label className="ct-field">在哪台服务器上找<select value={place?.botId} disabled={busy} onChange={(event) => setBotId(event.target.value)}>{usable.map((item) => <option key={item.botId} value={item.botId}>{item.name}</option>)}</select></label>}
            <label className="ct-field">{place === undefined ? "对方的好友地址" : "对方的用户名或好友地址"}<input data-web-wubi="off" autoFocus required maxLength={FRIEND_ADDRESS_MAX} placeholder={place === undefined ? "ann@192.168.1.20" : "ann 或 ann@192.168.1.20"} autoComplete="off" spellCheck={false} value={username} disabled={busy} onChange={(event) => setUsername(event.target.value)} /></label>
            <label className="ct-field">附言（可不填）<input maxLength={FRIEND_NOTE_MAX} value={note} disabled={busy} onChange={(event) => setNote(event.target.value)} /></label>
            <div><button type="submit" className="primary" disabled={busy || !typed}>发送申请</button></div>
            {place?.address ? (
              <p className="ct-dim">你的好友地址是 <strong>{place.address}</strong>{" "}
                <button type="button" className="ct-link" disabled={busy} onClick={() => void run(window.flybots.copyFriendAddress(place.botId), () => setFeedback({ tone: "ok", text: "好友地址已复制。" }))}>复制</button>
                <br />对方没有登录这台服务器时，要由对方填它来加你，你这边加不到对方。</p>
            ) : place?.username && <p className="ct-dim">你的用户名是 <strong>{place.username}</strong>，同一台服务器上的人可以用它来加你。</p>}
            {place !== undefined && place.blocked.length > 0 && (
              <details>
                <summary>已拉黑 {place.blocked.length} 人</summary>
                {place.blocked.map((blocked) => (
                  <div className="ct-actions" key={blocked}><span className="ct-spacer">{blocked}</span>
                    <button type="button" disabled={busy} onClick={() => void run(window.flybots.blockFriend(place.botId, blocked, false), onChanged)}>解除</button></div>
                ))}
              </details>
            )}
          </form>
        )}
        <Notice value={feedback} />
        <div className="ct-actions"><button type="button" className="ct-link" disabled={busy} onClick={onCard}>用名片添加</button><span className="ct-spacer" /><button type="button" disabled={busy} onClick={onClose}>关闭</button></div>
      </div>
    </Modal>
  )
}

export function ContactsPanel({ agentsOf, onOpenGroup, onOpenNetwork, threads, tabs }: ContactsPanelProps = {}) {
  const [view, setView] = useState<ContactsView | null>(null)
  const [groupInvites, setInvites] = useState<ContactGroupInviteRowView[]>([])
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState<Feedback>(null)
  const [dialog, setDialog] = useState<"share" | "add" | "card" | null>(null)
  const [friends, setFriends] = useState<FriendsView | null>(null)
  const revision = useRef(0)
  const generation = useRef(0)

  async function readInvites(token: number) {
    const result = await window.flybots.contactGroupInvites()
    if (token !== revision.current) return
    if (result.ok) setInvites(result.value.supported ? result.value.invites : [])
    else setFeedback(alertFor(result.error.message))
  }
  // Apart from the contacts: the server where people are found may be slow or away.
  const friendsRead = useRef(0)
  async function readFriends() {
    const token = ++friendsRead.current
    const result = await window.flybots.friends()
    if (token === friendsRead.current && result.ok) setFriends(result.value)
  }
  function applyFriends(next: FriendsView) { friendsRead.current++; setFriends(next) }
  async function read() {
    const token = ++revision.current
    const result = await window.flybots.listContacts()
    if (token !== revision.current) return
    if (!result.ok) { setFeedback(alertFor(result.error.message)); return }
    setView(result.value)
    if (result.value.supported) await readInvites(token)
  }
  useEffect(() => {
    void read()
    void readFriends()
    const cancel = window.flybots.onAccountChanged((hint) => {
      if (hint.kind === "friends" || hint.kind === "teams" || hint.kind === "reset") void readFriends()
      if (hint.kind === "contacts" || hint.kind === "groups" || hint.kind === "reset") void read()
    })
    return () => { cancel(); revision.current++; generation.current++; friendsRead.current++ }
  }, [])
  function apply(next: ContactsView, message?: string) {
    setView(next)
    setFeedback(message ? { tone: "ok", text: message } : null)
    void readInvites(++revision.current)
  }
  async function act<T>(operation: () => Promise<Result<T>>, done: (result: T) => void) {
    const token = generation.current
    setBusy(true)
    setFeedback(null)
    const result = await operation()
    if (token !== generation.current) return
    setBusy(false)
    if (result.ok) done(result.value)
    else setFeedback(alertFor(result.error.message))
  }
  // "申请已发给…" stops being true when somebody answers.
  const asked = (view?.contacts ?? []).filter((row) => row.state === "pending_out").length + (friends?.requests ?? []).filter((request) => request.direction === "out").length
  const askedBefore = useRef(asked)
  useEffect(() => {
    if (asked < askedBefore.current) setFeedback((shown) => shown?.tone === "ok" ? null : shown)
    askedBefore.current = asked
  }, [asked])
  const close = () => setDialog(null)
  return (
    <>
      <ContactsListView
        view={view} busy={busy} feedback={feedback} threads={threads} tabs={tabs} localAgents={agentsOf?.(view?.homeBotId ?? "") ?? []} groupInvites={groupInvites} friends={friends}
        onShare={() => setDialog("share")} onAdd={() => setDialog("card")} onOpenNetwork={onOpenNetwork}
        onSync={() => void act(() => window.flybots.syncContacts(), (next) => apply(next, "联系人已同步。"))}
        onFriend={(request, answer) => void act(
          async (): Promise<Result<FriendsView | FriendAsked>> => answer === "accept" ? await window.flybots.acceptFriend(request.botId, request.requestId)
            : answer === "block" ? await window.flybots.blockFriend(request.botId, request.name, true) : await window.flybots.removeFriendRequest(request.botId, request.requestId),
          (next) => {
            applyFriends(next)
            if ("outcome" in next) void read()
            setFeedback({ tone: "ok", text: "outcome" in next ? askedText(next, request.name) : answer === "block" ? "已拉黑 " + request.name + "，对方不会知道。" : request.direction === "out" ? "申请已撤回。" : "已拒绝，对方不会知道。" })
          },
        )}
        onAccept={(id) => void act(() => window.flybots.acceptContact(id), (next) => apply(next, "已接受申请。"))}
        onDecline={(id) => void act(() => window.flybots.declineContact(id), (next) => apply(next, "已拒绝申请。"))}
        onRemove={(id) => void act(() => window.flybots.removeContact(id), (next) => { if (!("cancelled" in next)) apply(next) })}
        onChat={(contactId) => void act(() => window.flybots.openContactChat(contactId), (chat) => {
          if (chat.pending) setFeedback({ tone: "ok", text: "私聊已创建，等待对方连接后加入。" })
          onOpenGroup?.(chat.botId, chat.groupId)
        })}
        onAcceptGroupInvite={(id, picked, asHumanOnly) => void act(
          () => window.flybots.acceptContactGroupInvite(id, { agents: picked, asHumanOnly }),
          (chat) => { void readInvites(++revision.current); onOpenGroup?.(chat.botId, chat.groupId) },
        )}
        onDeclineGroupInvite={(id) => void act(() => window.flybots.declineContactGroupInvite(id), (next) => {
          revision.current++
          setInvites(next.invites)
          setFeedback({ tone: "ok", text: "已拒绝邀请。" })
        })}
      />
      {dialog === "share" && <ShareCardDialog onClose={close} fingerprint={view?.yourFingerprint ?? null}
        onOpenNetwork={onOpenNetwork && (() => { close(); onOpenNetwork() })} />}
      {dialog === "add" && <AddFriendDialog friends={friends} onClose={close} onCard={() => setDialog("card")} onChanged={applyFriends}
        onRequested={(next, name) => apply(next, "申请已发给 " + name + "。")}
        onAsked={(next, name) => { applyFriends(next); void read(); setFeedback({ tone: "ok", text: askedText(next, name) }) }} />}
      {dialog === "card" && <AddContactDialog onClose={close} onAdded={apply} onByUsername={() => setDialog("add")} />}
    </>
  )
}
