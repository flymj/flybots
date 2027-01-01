import { useEffect, useRef, useState, type ReactNode } from "react"
import { Icon } from "../../shared/Icon.tsx"
import { builtinAgentIcon } from "../../shared/agent-icons.ts"
import { engineWords } from "../../shared/engine-words.ts"
import type { AgentTarget } from "../../shared/ipc.ts"
import type { AgentView, Result } from "../../shared/model.ts"
import {
  TEAM_DAILY_RUNS_MAX, TEAM_DESCRIPTION_MAX, TEAM_NAME_MAX,
  type TeamBotRow, type TeamCodeInfo, type TeamPlace, type TeamReadOutcome, type TeamRow, type TeamsView,
} from "../../shared/teams.ts"
import { AgentAvatar } from "./AgentAvatar.tsx"
import { Modal } from "./BundleDialogs.tsx"
import { askedText, Conversation, dateTime, Notice, Portrait, shareable, useThreads, type ContactThreads, type Feedback } from "./ContactsPanel.tsx"

const ROLES = { owner: "创建人", admin: "管理员", member: "成员" }
const DEFAULT_DAILY_RUNS = 40
const warn = (result: { error: { message: string } }): Feedback => ({ tone: "warn", text: engineWords(result.error.message) })
const placeName = (place: TeamPlace) => place.host === null ? place.name : place.visit ? place.host : place.name + "（已登录）"

export function PeopleTabs({ teams, onSwitch, links, onLinks }: { teams: boolean; onSwitch(teams: boolean): void; links?: boolean; onLinks?: () => void }) {
  return (
    <div className="ct-tabs" role="group" aria-label="联系人和 team">
      <button type="button" aria-pressed={!teams && !links} onClick={() => onSwitch(false)}>好友</button>
      <button type="button" aria-pressed={teams} onClick={() => onSwitch(true)}>Team</button>
      {onLinks && <button type="button" aria-pressed={!!links} onClick={onLinks}>Agent links</button>}
    </div>
  )
}

/** Runs one call at a time and keeps what it said. */
function useAct() {
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState<Feedback>(null)
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  async function act<T>(operation: () => Promise<Result<T>>, done: (value: T) => void) {
    setBusy(true)
    setFeedback(null)
    const result = await operation()
    if (!mounted.current) return
    setBusy(false)
    if (result.ok) done(result.value)
    else setFeedback(warn(result))
  }
  return { busy, feedback, setFeedback, act }
}
type Act = ReturnType<typeof useAct>
type Changed = (next: TeamsView | { cancelled: true }, message?: string) => void

function Invite({ team, run, changed, onOpenNetwork }: { team: TeamRow; run: Act; changed: Changed; onOpenNetwork?: (() => void) | undefined }) {
  const [info, setInfo] = useState<TeamCodeInfo | null | undefined>(undefined)
  const [notice, setNotice] = useState<string | null>(null)
  const { botId, teamId } = team
  const members = team.members.length
  // A new member uses the code once more, so its numbers are read again.
  useEffect(() => {
    let current = true
    void window.flybots.teamCode(botId, teamId).then((result) => { if (current) setInfo(result.ok ? result.value : undefined) })
    return () => { current = false }
  }, [botId, teamId, members])
  const copy = (reset: boolean) => run.act(() => window.flybots.copyTeamCode(botId, teamId, reset), (result) => {
    if ("cancelled" in result) return
    setInfo(result.info)
    setNotice(result.notice)
    run.setFeedback({ tone: "ok", text: "邀请已复制，直接发给想邀请的人。" })
  })
  return (
    <div className="ct-box ct-stack ct-invite">
      <div className="ct-actions">
        <div className="ct-agent-name">
          <strong>邀请别人加入</strong>
          <small>{info === undefined ? "复制后发给对方，对方粘贴就能加入。"
            : info === null ? "还没有 team 号，复制时会生成。"
              : info.state === "open" ? `${dateTime(info.expiresAt)} 前有效 · 已用 ${info.uses} / ${info.maxUses} 次` : info.state === "expired" ? "team 号已过期，复制时会换新的。" : "team 号次数已满，复制时会换新的。"}</small>
        </div>
        <button type="button" className="primary" disabled={run.busy} onClick={() => void copy(false)}><Icon name="copy" size={15} />复制邀请</button>
      </div>
      {notice && <div className="ct-actions"><p className="ct-notice ct-spacer" role="alert">{notice}</p>{onOpenNetwork && <button type="button" onClick={onOpenNetwork}>打开 Network</button>}</div>}
      <details>
        <summary>team 号发错了人？</summary>
        <div className="ct-actions">
          <button type="button" disabled={run.busy} onClick={() => void copy(true)}>只重置 team 号</button>
          <button type="button" className="ct-remove" disabled={run.busy} onClick={() => void run.act(() => window.flybots.revokeTeamCode(botId, teamId), (next) => {
            changed(next, "removed" in next ? `已重置 team 号，移出 ${next.removed} 人。` : undefined)
            if ("removed" in next) void window.flybots.teamCode(botId, teamId).then((result) => { if (result.ok) setInfo(result.value) })
          })}>重置，并移出用它加入的人</button>
        </div>
      </details>
    </div>
  )
}

function OwnBot({ team, bot, run, changed }: { team: TeamRow; bot: TeamBotRow; run: Act; changed: Changed }) {
  const [limit, setLimit] = useState(String(bot.dailyRuns))
  useEffect(() => setLimit(String(bot.dailyRuns)), [bot.dailyRuns])
  const value = Number(limit), valid = /^\d+$/u.test(limit) && value >= 1 && value <= TEAM_DAILY_RUNS_MAX
  return (
    <form className="ct-actions" onSubmit={(event) => {
      event.preventDefault()
      if (valid) void run.act(() => window.flybots.openTeamBot(team.botId, team.teamId, bot.agentId, value), (next) => changed(next, "已保存。"))
    }}>
      <label className="ct-dim">每天最多 <input value={limit} inputMode="numeric" aria-label={bot.name + " 每天最多次数"} onChange={(event) => setLimit(event.target.value)} /> 次</label>
      {limit !== String(bot.dailyRuns) && <button type="submit" disabled={run.busy || !valid}>保存</button>}
    </form>
  )
}

function Bots({ team, agents, opens, visit, run, changed, sessions }: { team: TeamRow; agents: readonly AgentView[]; opens: boolean; visit: boolean; run: Act; changed: Changed; sessions: ReturnType<typeof useThreads>["sessions"] }) {
  const [open, setOpen] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  const own = agents.filter(shareable).filter((agent) => !team.bots.some((bot) => bot.yours && bot.agentId === agent.agentId))
  const manages = team.role !== "member"
  return (
    <div className="ct-stack">
      <div className="ct-actions">
        <p className="ct-dim ct-spacer">开放的 bot 只能和成员聊天，不会读写主人的文件，也不会运行命令。</p>
        {opens && <button type="button" aria-expanded={adding} onClick={() => setAdding(!adding)}><Icon name="plus" size={15} />开放我的 bot</button>}
      </div>
      {adding && (
        <div className="ct-box ct-stack">
          {visit && <p className="ct-dim">它仍在你的电脑上运行，所以要开着 Flybots，别人才能和它聊天。聊天内容会经过这个 team 的服务器。</p>}
          {own.length === 0 ? <p className="ct-dim">没有可以开放的 bot 了。</p> : own.map((agent) => (
            <div className="ct-actions" key={agent.ref}>
              <AgentAvatar icon={builtinAgentIcon(null, agent.ref)} />
              <strong className="ct-spacer">{agent.name}</strong>
              <button type="button" disabled={run.busy} aria-label={"开放 " + agent.name}
                onClick={() => void run.act(() => window.flybots.openTeamBot(team.botId, team.teamId, agent.agentId), (next) => { setAdding(false); changed(next, `已开放 ${agent.name}，成员每天共可发 ${DEFAULT_DAILY_RUNS} 次。`) })}>开放</button>
            </div>
          ))}
        </div>
      )}
      {team.bots.length === 0 && <div className="ct-empty"><Icon name="layers" size={26} /><strong>还没有 bot</strong><p>{!opens ? "等其他成员开放。" : "把你的 bot 开放出来，成员就能和它聊天。"}</p></div>}
      {team.bots.map((bot) => {
        const id = bot.ownerAccountId + " " + bot.agentId, session = sessions(team.teamId, id), expanded = open === id, { thread } = session
        const agent: AgentTarget = { ownerAccountId: bot.ownerAccountId, agentId: bot.agentId }
        return (
          <div className="ct-peer" key={id}>
            <div className="ct-actions">
              <AgentAvatar icon={builtinAgentIcon(null, `${bot.ownerAccountId}/${bot.agentId}`)} />
              <div className="ct-agent-name">
                <strong>{bot.name}</strong>
                <small>{bot.yours ? "我开放的" : `${bot.ownerName} 开放 · 今天还剩 ${bot.remaining} 次`}{bot.offline && " · 离线"}</small>
              </div>
              {(bot.yours || manages) && <button type="button" className="ct-remove" disabled={run.busy} onClick={() => void run.act(() => window.flybots.closeTeamBot(team.botId, team.teamId, agent), (next) => changed(next, `已收回 ${bot.name}。`))}>{bot.yours ? "收回" : "移出"}</button>}
              <button type="button" aria-expanded={expanded} onClick={() => setOpen(expanded ? null : id)}>
                <Icon name="message" size={15} />{expanded ? "收起对话" : thread.sending ? "等待回复" : thread.error ? "发送失败" : thread.draft ? "草稿" : thread.history.length ? "继续对话" : "发消息"}
              </button>
            </div>
            {bot.description && <p className="ct-dim">{bot.description}</p>}
            {bot.yours && <OwnBot team={team} bot={bot} run={run} changed={changed} />}
            {expanded && <Conversation agent={{ name: bot.name, remainingToday: bot.remaining }} session={session} />}
          </div>
        )
      })}
    </div>
  )
}

type Known = "friend" | "asked" | "asking"
/** What a group started from a team begins with. */
export interface TeamGroup { botId: string; name: string; friends: string[]; agentIds: string[] }
/** What this person and the others here are to each other, by username. Null: friends cannot be made on this server. */
function useKnown(botId: string): { known: ReadonlyMap<string, Known> | null; friends: ReadonlyMap<string, string>; reread(): void } {
  const [known, setKnown] = useState<ReadonlyMap<string, Known> | null>(null)
  const [friends, setFriends] = useState<ReadonlyMap<string, string>>(new Map())
  const [round, setRound] = useState(0)
  useEffect(() => {
    let current = true
    void Promise.all([window.flybots.friends(), window.flybots.listContacts()]).then(([friends, contacts]) => {
      if (!current || !friends.ok || !contacts.ok) return
      if (!friends.value.places.some((place) => place.botId === botId && place.problem === null)) { setKnown(null); return }
      setFriends(new Map(contacts.value.contacts.filter((row) => row.state === "active").map((row) => [row.name, row.contactId])))
      setKnown(new Map<string, Known>([
        ...friends.value.requests.filter((request) => request.botId === botId).map((request) => [request.name, request.direction === "out" ? "asked" : "asking"] as const),
        ...contacts.value.contacts.filter((row) => row.state === "active").map((row) => [row.name, "friend"] as const),
      ]))
    })
    const cancel = window.flybots.onAccountChanged((hint) => { if (hint.kind === "friends" || hint.kind === "contacts") setRound((value) => value + 1) })
    return () => { current = false; cancel() }
  }, [botId, round])
  return { known, friends, reread: () => setRound((value) => value + 1) }
}

function Members({ team, run, changed, onNewGroup }: { team: TeamRow; run: Act; changed: Changed; onNewGroup?: ((group: TeamGroup) => void) | undefined }) {
  const { botId, teamId, role } = team
  const { known, friends, reread } = useKnown(botId)
  const others = team.members.filter((member) => !member.you)
  const strangers = others.filter((member) => !friends.has(member.name))
  return (
    <div>
      {onNewGroup && known !== null && others.length > 0 && (
        <div className="ct-actions ct-member">
          <p className="ct-dim ct-spacer">{strangers.length === 0 ? "把成员和你的 bot 拉到一个群里聊天。" : `只能拉好友进群，${strangers.map((member) => member.name).join("、")} 要先加好友。`}</p>
          <button type="button" className="primary" onClick={() => onNewGroup({ botId, name: team.name, friends: others.flatMap((member) => friends.get(member.name) ?? []), agentIds: team.bots.filter((bot) => bot.yours).map((bot) => bot.agentId) })}><Icon name="users" size={15} />用这个 team 建群</button>
        </div>
      )}
      {team.members.map((member) => (
        <div className="ct-actions ct-member" key={member.accountId}>
          <Portrait name={member.name} />
          <div className="ct-agent-name"><strong>{member.name}{member.you && "（我）"}</strong><small>{ROLES[member.role]}{!member.you && known?.get(member.name) === "friend" && " · 好友"}</small></div>
          {!member.you && known !== null && known.get(member.name) !== "friend" && (known.get(member.name) === "asked" ? <small className="ct-dim">等待对方接受</small>
            : <button type="button" disabled={run.busy} aria-label={"加 " + member.name + " 为好友"} onClick={() => void run.act(() => window.flybots.askFriend(botId, { username: member.name }), (next) => { reread(); run.setFeedback({ tone: "ok", text: askedText(next, member.name) }) })}>{known.get(member.name) === "asking" ? "接受好友申请" : "加好友"}</button>)}
          {role === "owner" && member.role !== "owner" && <button type="button" disabled={run.busy} onClick={() => void run.act(() => window.flybots.setTeamRole(botId, teamId, member.accountId, member.role === "admin" ? "member" : "admin"), (next) => changed(next))}>{member.role === "admin" ? "取消管理员" : "设为管理员"}</button>}
          {!member.you && (role === "owner" ? member.role !== "owner" : role === "admin" && member.role === "member") && <button type="button" className="ct-remove" disabled={run.busy} onClick={() => void run.act(() => window.flybots.removeTeamMember(botId, teamId, member.accountId), (next) => changed(next, `已移出 ${member.name}。`))}>移出</button>}
        </div>
      ))}
    </div>
  )
}

function TeamDetail({ team, place, agents, run, changed, sessions, onOpenNetwork, onNewGroup }: { onNewGroup?: ((group: TeamGroup) => void) | undefined; team: TeamRow; place: TeamPlace | undefined; agents: readonly AgentView[]; run: Act; changed: Changed; sessions: ReturnType<typeof useThreads>["sessions"]; onOpenNetwork?: (() => void) | undefined }) {
  const [section, setSection] = useState<"bots" | "members">("bots")
  return (
    <div className="ct-stack">
      <div className="ct-profile">
        <Portrait name={team.name} />
        <div className="ct-spacer"><h2>{team.name}</h2><p>{ROLES[team.role]}{place && " · " + placeName(place)}{team.description && " · " + team.description}</p></div>
        <button type="button" className="ct-remove" disabled={run.busy} onClick={() => void run.act(() => window.flybots.leaveTeam(team.botId, team.teamId), (next) => changed(next, team.role === "owner" ? `已解散「${team.name}」。` : `已退出「${team.name}」。`))}>{team.role === "owner" ? "解散" : "退出"}</button>
      </div>
      {team.role !== "member" && <Invite team={team} run={run} changed={changed} onOpenNetwork={onOpenNetwork} />}
      <div className="ct-sections" role="group" aria-label="team 详情">
        <button type="button" aria-pressed={section === "bots"} onClick={() => setSection("bots")}>Bot {team.bots.length}</button>
        <button type="button" aria-pressed={section === "members"} onClick={() => setSection("members")}>成员 {team.members.length}</button>
      </div>
      {section === "bots" ? <Bots team={team} agents={agents} opens={place?.opens != null} visit={place?.visit === true} run={run} changed={changed} sessions={sessions} /> : <Members team={team} run={run} changed={changed} onNewGroup={place?.visit === true ? undefined : onNewGroup} />}
    </div>
  )
}

function CreateTeamDialog({ places, onClose, onCreated }: { places: readonly TeamPlace[]; onClose(): void; onCreated(view: TeamsView, teamId: string): void }) {
  const [botId, setBotId] = useState(places[0]?.botId ?? "")
  const [name, setName] = useState("")
  const [description, setDescription] = useState("")
  const { busy, feedback, act } = useAct()
  return (
    <Modal title="新建 team" busy={busy} onClose={onClose}>
      <form className="ct-dialog ct-stack" onSubmit={(event) => { event.preventDefault(); void act(() => window.flybots.createTeam(botId, { name: name.trim(), ...(description.trim() && { description: description.trim() }) }), (view) => { onCreated(view, view.created); onClose() }) }}>
        <label className="ct-field">名称<input autoFocus required maxLength={TEAM_NAME_MAX} value={name} onChange={(event) => setName(event.target.value)} /></label>
        <label className="ct-field">简介（可不填）<input maxLength={TEAM_DESCRIPTION_MAX} value={description} onChange={(event) => setDescription(event.target.value)} /></label>
        {places.length > 1 && <label className="ct-field">建在哪里<select value={botId} onChange={(event) => setBotId(event.target.value)}>{places.map((place) => <option key={place.botId} value={place.botId}>{placeName(place)}</option>)}</select></label>}
        <Notice value={feedback} />
        <div className="ct-actions"><span className="ct-spacer" /><button type="button" disabled={busy} onClick={onClose}>取消</button><button type="submit" className="primary" disabled={busy || !name.trim()}>新建</button></div>
      </form>
    </Modal>
  )
}

function JoinTeamDialog({ onClose, onJoined, onSigningIn }: { onClose(): void; onJoined(view: TeamsView, teamId: string): void; onSigningIn(): void }) {
  const [found, setFound] = useState<Exclude<TeamReadOutcome, { status: "empty" }> | null>(null)
  const [username, setUsername] = useState("")
  const [register, setRegister] = useState(true)
  const { busy, feedback, setFeedback, act } = useAct()
  // Main drops the code after ten minutes anyway; leaving the dialog drops it now, unless a sign-in window still needs it.
  const held = useRef<string | null>(null)
  useEffect(() => () => { if (held.current) void window.flybots.discardTeamCode(held.current) }, [])
  const read = () => act(() => window.flybots.readTeamCode(), (value) => {
    if (value.status === "empty") { setFeedback({ tone: "warn", text: value.reason }); return }
    held.current = value.handle
    setFound(value)
  })
  const signIn = (handle: string) => act(() => window.flybots.signInForTeam(handle, { username: username.trim(), register }), (value) => {
    if (value.status === "busy") { setFeedback({ tone: "warn", text: engineWords(value.message) }); return }
    held.current = null
    onSigningIn()
    onClose()
  })
  return (
    <Modal title="加入 team" busy={busy} onClose={onClose}>
      <div className="ct-dialog ct-stack">
        {found === null ? <>
          <p>先复制对方发来的整段邀请，再点下面的按钮。</p>
          <div><button type="button" className="primary" disabled={busy} onClick={() => void read()}><Icon name="copy" size={16} />从剪贴板读取</button></div>
        </> : found.status === "ready" ? <>
          <div className="ct-profile"><Portrait name={found.name} /><div><strong>{found.name}</strong><p>{found.ownerName} 创建 · {found.memberCount} 人{found.description && " · " + found.description}</p></div></div>
          {found.joined ? <p className="ct-note">你已经在这个 team 里。</p>
            : <div><button type="button" className="primary" disabled={busy} onClick={() => void act(() => window.flybots.joinTeam(found.handle), (view) => { held.current = null; onJoined(view, view.joined); onClose() })}>加入</button></div>}
        </> : (
          <form className="ct-stack" onSubmit={(event) => { event.preventDefault(); void signIn(found.handle) }}>
            <p>这个 team 在服务器 <strong>{found.host}</strong> 上。请确认你认识邀请你的人，再在那里注册一个账号。</p>
            <div className="ct-sections" role="group" aria-label="账号">
              <button type="button" aria-pressed={register} onClick={() => setRegister(true)}>注册新账号</button>
              <button type="button" aria-pressed={!register} onClick={() => setRegister(false)}>我已有账号</button>
            </div>
            <label className="ct-field">用户名<input data-web-wubi="off" autoFocus required minLength={register ? 3 : 1} maxLength={64} autoComplete="off" value={username} onChange={(event) => setUsername(event.target.value)} /></label>
            {register && <p className="ct-dim">其他成员会看到这个名字。3 个字符以上，只能用字母、数字、点、下划线和短横线。</p>}
            <p className="ct-dim">下一步在单独的窗口里输入密码，完成后自动加入。你自己的账号和 bot 不受影响。</p>
            <div><button type="submit" className="primary" disabled={busy || !username.trim()}>继续</button></div>
          </form>
        )}
        <Notice value={feedback} />
        <div className="ct-actions"><span className="ct-spacer" /><button type="button" disabled={busy} onClick={onClose}>关闭</button></div>
      </div>
    </Modal>
  )
}

export function TeamsPanel({ threads, tabs, agentsOf, onOpenNetwork, onNewGroup }: { onNewGroup?: (group: TeamGroup) => void; threads?: ContactThreads; tabs?: ReactNode; agentsOf(botId: string): readonly AgentView[]; onOpenNetwork?: () => void }) {
  const [view, setView] = useState<TeamsView | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const [inDetail, setInDetail] = useState(false)
  const [dialog, setDialog] = useState<"create" | "join" | null>(null)
  const run = useAct()
  const revision = useRef(0)
  const { memory, sessions, summaries } = useThreads(threads, async (teamId, id, input) => {
    const [ownerAccountId = "", agentId = ""] = id.split(" ")
    const result = await window.flybots.askTeamBot(view?.teams.find((team) => team.teamId === teamId)?.botId ?? "", teamId, { ownerAccountId, agentId }, input)
    // What is left for today changed.
    void read()
    return result
  })
  // While the password window is open: the teams there were before it.
  const before = useRef<ReadonlySet<string> | null>(null)
  function apply(next: TeamsView) {
    revision.current++
    const joined = before.current && next.teams.find((team) => !before.current!.has(team.teamId))
    if (joined) { before.current = null; select(joined.teamId); run.setFeedback({ tone: "ok", text: `已加入「${joined.name}」。` }) }
    setView(next)
    // A server that did not answer keeps its conversations.
    if (next.places.every((place) => place.problem === null)) memory.retain(new Set(next.teams.map((team) => team.teamId)))
  }
  async function read() {
    const token = ++revision.current
    const result = await window.flybots.listTeams()
    if (token !== revision.current) return
    if (result.ok) apply(result.value)
    else run.setFeedback(warn(result))
  }
  useEffect(() => {
    void read()
    const cancel = window.flybots.onAccountChanged((hint) => { if (hint.kind === "teams" || hint.kind === "reset") void read() })
    return () => { cancel(); revision.current++ }
  }, [])
  // An engine that is starting, or a server that is off, is asked again until it answers.
  const waiting = view?.places.some((place) => place.problem !== null) === true
  useEffect(() => {
    if (!waiting) return
    const timer = setInterval(() => { if (!document.hidden) void read() }, 4_000)
    return () => clearInterval(timer)
  }, [waiting])
  const changed: Changed = (next, message) => {
    if ("cancelled" in next) return
    apply(next)
    if (message) run.setFeedback({ tone: "ok", text: message })
  }
  const select = (teamId: string) => { setSelected(teamId); setInDetail(true); run.setFeedback(null) }

  const teams = view?.teams ?? [], places = view?.places ?? []
  const current = teams.find((team) => team.teamId === selected) ?? teams[0]
  const usable = places.filter((place) => place.problem === null)
  const homes = usable.filter((place) => !place.visit)
  const shown = places.filter((place) => place.visit || place.problem !== null || teams.some((team) => team.botId === place.botId))
  const detail = !!current && inDetail
  return (
    <section className="contacts-workspace" aria-label="Team" data-detail={detail}>
      <header className="ct-toolbar">
        {detail && <button className="ct-back" type="button" onClick={() => setInDetail(false)} aria-label="返回 team 列表"><Icon name="arrow-left" /></button>}
        {tabs}
        <span className="ct-spacer" />
        <button type="button" disabled={run.busy} onClick={() => void read()} aria-label="刷新 team" title="刷新 team"><Icon name="refresh" size={16} /></button>
        <button type="button" disabled={usable.length === 0} onClick={() => setDialog("join")}>加入 team</button>
        <button type="button" className="primary" disabled={homes.length === 0} onClick={() => setDialog("create")}><Icon name="plus" size={16} />新建 team</button>
      </header>
      <Notice value={run.feedback} />
      {view === null ? <div className="ct-empty">{run.feedback === null ? <p role="status">正在读取 team…</p> : <button type="button" onClick={() => void read()}>重试</button>}</div>
        : teams.length === 0 && !places.some((place) => place.visit) ? (
          <div className="ct-empty ct-welcome">
            <span className="ct-portrait"><Icon name="users" size={30} /></span>
            <h2>还没有 team</h2>
            <p>建一个 team，把邀请发给别人，对方就直接加入。成员可以把自己的 bot 开放给大家聊天。</p>
            {places.map((place) => place.problem && <p key={place.botId} role="alert">{placeName(place)}：{engineWords(place.problem)}</p>)}
            <div className="ct-actions">
              <button type="button" className="primary" disabled={homes.length === 0} onClick={() => setDialog("create")}>新建 team</button>
              <button type="button" disabled={usable.length === 0} onClick={() => setDialog("join")}>我收到了邀请</button>
            </div>
          </div>
        ) : (
          <div className="ct-body">
            <aside className="ct-directory" aria-label="team 列表">
              <div className="ct-scroll">
                {shown.map((place) => (
                  <section key={place.botId} aria-label={placeName(place)}>
                    <h3>{placeName(place)}</h3>
                    {place.problem && <p className="ct-dim ct-place">{engineWords(place.problem)}</p>}
                    {teams.filter((team) => team.botId === place.botId).map((team) => {
                      const info = summaries.get(team.teamId)
                      return (
                        <button key={team.teamId} type="button" className="ct-entry" aria-pressed={team.teamId === current?.teamId} onClick={() => select(team.teamId)}>
                          <Portrait name={team.name} />
                          <span className="ct-label"><strong>{team.name}</strong><small>{info?.sending ? "等待 bot 回复" : info?.draft ? "有未发送的草稿" : `${team.members.length} 人 · ${team.bots.length} 个 bot`}</small></span>
                        </button>
                      )
                    })}
                    {place.visit && <p className="ct-dim ct-place">以 {place.username} 登录<button type="button" className="ct-link" disabled={run.busy} onClick={() => void run.act(() => window.flybots.disconnectTeamServer(), (next) => changed(next, "已断开。"))}>断开</button></p>}
                  </section>
                ))}
              </div>
            </aside>
            <div className="ct-detail">{current
              ? <TeamDetail key={current.teamId} team={current} place={places.find((place) => place.botId === current.botId)} agents={agentsOf(places.find((place) => place.botId === current.botId)?.opens ?? "")} run={run} changed={changed} sessions={sessions} onOpenNetwork={onOpenNetwork} onNewGroup={onNewGroup} />
              : <div className="ct-empty"><p>还没有 team。新建一个，或用收到的邀请加入。</p></div>}</div>
          </div>
        )}
      {dialog === "create" && <CreateTeamDialog places={homes} onClose={() => setDialog(null)} onCreated={(next, teamId) => { apply(next); select(teamId) }} />}
      {dialog === "join" && <JoinTeamDialog onClose={() => setDialog(null)} onJoined={(next, teamId) => { apply(next); select(teamId) }}
        onSigningIn={() => { before.current = new Set(teams.map((team) => team.teamId)); run.setFeedback({ tone: "ok", text: "请在弹出的窗口里输入密码，完成后会自动加入。" }) }} />}
    </section>
  )
}
