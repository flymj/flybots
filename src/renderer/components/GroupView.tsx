import { useCallback, useEffect, useMemo, useState } from "react"
import { builtinAgentIcon, type BuiltinAgentIcon } from "../../shared/agent-icons.ts"
import { LOCAL_ENGINE_ID, livesOnText, sameAgent, type GroupAuthorView, type GroupDetailView, type GroupSummaryView } from "../../shared/groups.ts"
import type { AgentTarget } from "../../shared/ipc.ts"
import type { AgentView, BotView, IpcError } from "../../shared/model.ts"
import { composerGate, emptyTimeline, routingWords, agentNamer, streamNote, type GroupTimeline as Timeline } from "../state/groups.ts"
import { agentMembers, everyoneWords, mentionsIn } from "../state/mentions.ts"
import { GroupFlowControl, GroupFloorBar } from "./GroupFloor.tsx"
import { canStop, floorOf, stopWords } from "../state/group-flow.ts"
import type { GroupsApi } from "../hooks/use-groups.ts"
import { AgentAvatar } from "./AgentAvatar.tsx"
import type { ComposerDraft } from "../state/composer-drafts.ts"
import { GroupComposer } from "./GroupComposer.tsx"
import { Lightbox, type FileActions } from "./Attachments.tsx"
import { NO_GROUP_FILES, type GroupAttachmentView } from "../../shared/attachments.ts"
import { useStaging } from "../hooks/use-staging.ts"
import { useDropZone } from "../hooks/use-drop-zone.ts"
import { saveAllKey, type FileNote } from "../state/attachments.ts"
import { useGroupLinks } from "../hooks/use-group-links.ts"
import { useQcaGroupTargets } from "../hooks/use-qca-group-targets.ts"
import { InviteDialog } from "./InviteDialog.tsx"
import { GroupDraftDock, useGroupDrafts } from "./GroupDraftRow.tsx"
import { LINK_CLOSED_WORDS, pinSelfConfirmReason } from "../../shared/group-people.ts"
import { GroupWaitingDock } from "./GroupWaitingDock.tsx"
import { useGroupWaiting } from "../hooks/use-group-waiting.ts"
import { useGroupMemory } from "../hooks/use-group-memory.ts"
import { GroupMembersPanel } from "./GroupMembersPanel.tsx"
import { GroupTimeline } from "./GroupTimeline.tsx"
import { Portrait } from "./ContactsPanel.tsx"
import { GroupPinsPanel, PinDock, type PinActions } from "./GroupPins.tsx"
import { engineWords } from "../../shared/engine-words.ts"
import { managementProblem, plainMember } from "../state/group-members.ts"
import { pinStatusOf } from "../state/groups.ts"

interface Props {
  draft?: ComposerDraft
  onAttachments?(present: boolean): void
  /** The group as the list knows it (shown while its detail is read). */
  summary: GroupSummaryView | null
  detail: GroupDetailView | undefined
  detailError: IpcError | null
  timeline: Timeline | undefined
  agents: readonly AgentView[]
  /** The Agents of every bot (the rail's lists): YOUR Agents on every machine can be added to the group. */
  agentsByBot?: Readonly<Record<string, { agents: AgentView[] } | undefined>>
  bots?: readonly BotView[]
  /** The bot the group was last read through (a hint: the main process routes by group id; waiting turns are decided through the engine that runs the Agent). */
  botId?: string | null
  /** The friend this private chat is with; absent for a group. */
  chatWith?: string | undefined
  api: Pick<GroupsApi, "post" | "retry" | "dismiss" | "loadEarlier" | "rename" | "setRouting" | "setWaitSeconds" | "addAgent" | "removeAgent" | "deleteGroup"> & Partial<Pick<GroupsApi, "stop" | "deletion" | "withdraw" | "moveGroup" | "takeOverGroup" | "decidePin" | "removePin" | "setFiles">>
}

/** The group conversation: header, the timeline, the composer and the members panel. It has no model or effort control, no approval dock and no run details: they belong to one Agent's own conversation. */
export function GroupView({ draft, onAttachments, summary, detail, detailError, timeline, agents, agentsByBot, api, botId = null, bots, chatWith }: Props) {
  const [showMembers, setShowMembers] = useState(false)
  const [showPins, setShowPins] = useState(false)
  const [pinBusy, setPinBusy] = useState<ReadonlySet<string>>(new Set())
  const [pinErrors, setPinErrors] = useState<Record<string, string>>({})
  const [pinPanelError, setPinPanelError] = useState<string | null>(null)
  const [lightbox, setLightbox] = useState<GroupAttachmentView | null>(null)
  const [fileBusy, setFileBusy] = useState<ReadonlySet<string>>(new Set())
  const [fileNote, setFileNote] = useState<FileNote | null>(null)
  const tl = timeline ?? emptyTimeline
  const iconOf = useMemo(() => {
    return (agent: AgentTarget): BuiltinAgentIcon => {
      const known = agents.find((candidate) => sameAgent(candidate, agent))
      return builtinAgentIcon(known?.icon, known?.ref ?? `${agent.ownerAccountId}/${agent.agentId}`)
    }
  }, [agents])
  const view = detail ?? summary
  const name = chatWith ?? view?.name ?? "群聊"
  const members = agentMembers(detail)
  const note = streamNote(timeline)
  const gate = composerGate(timeline)
  const nameOf = agentNamer(detail)
  // `@all` is offered only where the engine has it (and in the words no member's handle took).
  const everyone = everyoneWords(detail)
  // A private chat has nothing to manage until somebody brings an Agent into it.
  const justTwo = chatWith !== undefined && members.length === 0
  const broughtNone = detail !== undefined && plainMember(detail) && detail.people.closed === null && !detail.members.some((member) => member.kind === "agent" && member.mine === true)
  const freeConversation = detail?.routing.policy === "open"
  const qca = useQcaGroupTargets(showMembers)
  const links = useGroupLinks(showMembers)
  const place = view?.place
  const groupMemory = useGroupMemory(detail?.botId ?? botId, detail?.groupId ?? null, showMembers)
  // Only the turns of YOUR Agents wait for you: in a group with other people the others' waits are words in the timeline, never a dock. A held draft has its own row.
  const isMineAgent = (agent: AgentTarget): boolean => detail?.members.some((member) => member.kind === "agent" && sameAgent(member.agent, agent) && member.mine === false) !== true
  const mineWaits = tl.waits.filter((wait) => isMineAgent(wait.agent))
  const waiting = useGroupWaiting(botId, summary?.groupId ?? detail?.groupId ?? null, mineWaits.filter((wait) => wait.kind !== "draft"))
  const drafts = useGroupDrafts(detail?.botId ?? botId, summary?.groupId ?? detail?.groupId ?? null, mineWaits.filter((wait) => wait.kind === "draft"), nameOf)
  const machines = (bots ?? []).filter((bot) => bot.kind === "voxloom").length
  const [showInvite, setShowInvite] = useState(false)
  const peopleSupported = (bots ?? []).find((bot) => bot.id === detail?.botId)?.capabilities?.groupInvitations === true
  const closed = detail?.people?.closed ?? null
  const memory = detail?.memory
  const pinning = async (pinId: string, call: (() => Promise<IpcError | null>) | undefined, panel: boolean): Promise<void> => {
    if (call === undefined) return
    setPinBusy((busy) => new Set(busy).add(pinId))
    setPinErrors(({ [pinId]: _gone, ...rest }) => rest)
    if (panel) setPinPanelError(null)
    const error = await call()
    setPinBusy((busy) => { const next = new Set(busy); next.delete(pinId); return next })
    if (error !== null) { if (panel) setPinPanelError(engineWords(error.message)); else setPinErrors((errors) => ({ ...errors, [pinId]: engineWords(error.message) })) }
  }
  const pinActions: PinActions | undefined = memory?.supported === true ? {
    statusOf: (pinId) => pinStatusOf(tl, detail, pinId), confirmBlocked: (proposer) => (detail === undefined ? null : pinSelfConfirmReason(detail, proposer)), busy: pinBusy, errors: pinErrors,
    decide: (pinId, decision) => { void pinning(pinId, api.decidePin === undefined ? undefined : () => api.decidePin!(pinId, decision), false) },
  } : undefined
  // ---- files and pictures (phase G4): attach (button, paste, drop), the files of messages, the lightbox
  const filesSupported = detail?.files.supported === true
  const retryHandles = new Set(tl.pending.flatMap(post => post.files?.map(file => file.handle) ?? []))
  const staging = useStaging(filesSupported && view !== null ? `group:${view.groupId}` : null, retryHandles)
  const hasAttachments = staging.staged.length > 0
  useEffect(() => {
    onAttachments?.(hasAttachments)
    return () => onAttachments?.(false)
  }, [hasAttachments, onAttachments])
  const admin = detail?.members.some((member) => member.kind === "you" && member.role === "admin") === true
  const closeLightbox = useCallback(() => setLightbox(null), [])
  const fileCall = async (handle: string, call: () => Promise<{ ok: true; text: string | null } | { ok: false; message: string }>): Promise<void> => {
    setFileBusy((busy) => new Set(busy).add(handle)); setFileNote(null)
    const outcome = await call()
    setFileBusy((busy) => { const next = new Set(busy); next.delete(handle); return next })
    if (!outcome.ok) setFileNote({ tone: "warn", text: engineWords(outcome.message) })
    else if (outcome.text !== null) setFileNote({ tone: "ok", text: outcome.text })
  }
  const fileActions: FileActions & { canRemove(author: GroupAuthorView): boolean; progress: typeof staging.progress } = {
    view: setLightbox, busy: fileBusy, progress: staging.progress, canRemove: (author) => author.kind === "you" || admin,
    save: (handle) => { void fileCall(handle, async () => { const r = await window.flybots.saveAttachment(handle); return r.ok ? { ok: true, text: r.value.status === "saved" ? `Saved ${r.value.name}.` : null } : { ok: false, message: r.error.message } }) },
    saveAll: (handles) => { void fileCall(saveAllKey(handles), async () => { const r = await window.flybots.saveAttachments([...handles]); return r.ok ? { ok: true, text: r.value.status === "saved" ? `Saved ${r.value.name}.` : null } : { ok: false, message: r.error.message } }) },
    open: (handle) => { void fileCall(handle, async () => { const r = await window.flybots.openAttachment(handle); return r.ok ? { ok: true, text: r.value.status === "opened" ? `Opened ${r.value.name} with your system's app.` : null } : { ok: false, message: r.error.message } }) },
    remove: (handle) => { void fileCall(handle, async () => { const r = await window.flybots.removeAttachment(handle); return r.ok ? { ok: true, text: r.value.note } : { ok: false, message: r.error.message } }) },
  }
  const drop = useDropZone(filesSupported && gate.enabled, (files) => { void staging.drop(files) }, () => setFileNote({ tone: "warn", text: filesSupported ? (gate.reason ?? "Files cannot be attached right now.") : engineWords(NO_GROUP_FILES) }))
  if (view === null && detailError !== null) return <p className="empty" role="alert">{detailError.message}</p>
  return (
    <div className={`group-view${drop.dragging ? " dragging" : ""}`} {...drop.handlers}>
      {drop.dragging && <div className="drop-zone" role="presentation" aria-hidden="true"><span>{filesSupported ? "松开即可添加到消息里" : "这个群不能收文件"}</span></div>}
      <header className="conversation-header group-header">
        {chatWith === undefined ? <span className="group-glyph header-glyph" aria-hidden="true">#</span> : <Portrait name={chatWith} />}
        <span className="title">{name}</span>
        {justTwo && <span className="muted">私聊</span>}
        {members.length > 0 && <span className="group-avatars" aria-label={`${members.length} 个 Agent`}>
          {members.slice(0, 5).map((member) => <AgentAvatar key={`${member.agent.ownerAccountId}/${member.agent.agentId}`} icon={iconOf(member.agent)} />)}
        </span>}
        {!justTwo && machines > 1 && place !== undefined && place.homeName !== null && <span className="chip group-machine group-lives-on" title={livesOnText(place.homeName)}>{livesOnText(place.homeName)}</span>}
        {place !== undefined && place.away && <span className="chip group-away" role="status">不在线</span>}
        <span className="muted group-routing">{detail === undefined || members.length === 0 ? "" : routingWords(detail.routing, nameOf)}</span>
        {!justTwo && memory?.supported === true && <button type="button" className="header-cap-toggle group-pins-toggle" aria-expanded={showPins} onClick={() => { setShowPins(!showPins); setShowMembers(false) }}>置顶 {memory.pins.length}</button>}
        {!justTwo && <button type="button" className="header-cap-toggle group-members-toggle" aria-expanded={showMembers} disabled={detail === undefined} onClick={() => { setShowMembers(!showMembers); setShowPins(false) }}>成员{detail === undefined ? "" : ` ${detail.memberCount}`}</button>}
      </header>
      {showPins && detail !== undefined && memory?.supported === true && (
        <GroupPinsPanel pins={memory.pins} addedAt={(pinId) => tl.pinFates[pinId]?.state === "added" ? tl.pinFates[pinId]!.at : null} removable={api.removePin !== undefined} blocked={managementProblem(detail)} busy={pinBusy} error={pinPanelError}
          onRemove={(pinId) => { void pinning(pinId, api.removePin === undefined ? undefined : () => api.removePin!(pinId), true) }} onClose={() => setShowPins(false)} />
      )}
      {showMembers && detail !== undefined && (
        <GroupMembersPanel detail={detail} agents={agents} bots={bots ?? []} qca={qca} machines={links?.machines.filter((machine) => machine.state === "ready") ?? null} agentsOf={(id) => agentsByBot?.[id]?.agents} readBotId={detail.botId} iconOf={iconOf}
          onMove={async (to) => (await api.moveGroup?.(to))?.message ?? null} onTakeOver={async (to) => (await api.takeOverGroup?.(to))?.message ?? null} onClose={() => setShowMembers(false)}
          onRename={async (value) => (await api.rename(value))?.message ?? null} onRouting={async (routing) => (await api.setRouting(routing))?.message ?? null} onWaitSeconds={async (seconds) => (await api.setWaitSeconds(seconds))?.message ?? null}
          onAdd={async (agent, kind) => {
            const attestOnDesktop = kind === "qca" && detail.place.homeBotId !== LOCAL_ENGINE_ID && detail.place.viaHome && detail.people?.myRole === "admin"
            if (detail.people?.multiPerson && !attestOnDesktop) {
              const result = await window.flybots.addMyGroupAgents(detail.botId, detail.groupId, [agent])
              return result.ok ? null : engineWords(result.error.message)
            }
            return (await api.addAgent(agent))?.message ?? null
          }} onRemove={async (agent) => (await api.removeAgent(agent))?.message ?? null}
          memory={{ state: groupMemory.state, setPolicy: (policy) => groupMemory.change({ policy }), setAgent: (agent, patch) => groupMemory.change({ agent, ...patch }), forget: groupMemory.forget }}
          people={{ supported: peopleSupported, onInvite: () => setShowInvite(true), onLeft: () => undefined }}
          {...(api.setFiles === undefined ? {} : { onFiles: async (patch) => (await api.setFiles!(patch))?.message ?? null })}
          deletion={api.deletion} onDelete={() => { void api.deleteGroup(detail.groupId) }} />
      )}
      {place !== undefined && place.away && (
        <p className="note warn group-home-banner" role="status">
          {place.homeName ?? (chatWith === undefined ? "建群的人的电脑" : `${chatWith} 的电脑`)}{place.since !== null && place.since > 0 ? `从 ${new Date(place.since).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} 起` : ""}不在线。{place.homeName === null ? "请对方打开 Flybots，并确认你们在同一个网络里。" : place.reason ?? ""}你发的消息会在它上线后自动送达。
        </p>
      )}
      {detailError !== null && detail === undefined && <p className="note warn" role="alert">{detailError.message}</p>}
      {note !== null && <p className={`note ${note.tone === "warn" ? "warn" : ""} group-note`} role="status">{note.text}</p>}
      <GroupTimeline onQuote={draft === undefined || !gate.enabled || closed !== null ? undefined : (quote, agent) => {
        draft.answer(quote)
        // Answering an Agent addresses it, in words the person sees and can take out.
        const handle = agent === undefined ? undefined : members.find((member) => sameAgent(member.agent, agent))?.handle
        const { text } = draft.snapshot()
        if (handle !== undefined && mentionsIn(text, members).length === 0) draft.edit(`@${handle} ${text}`)
      }} justTwo={justTwo} timeline={tl} detail={detail} everyone={everyone.length > 0} iconOf={iconOf} actions={{ retry: (id) => { void api.retry(id) }, dismiss: api.dismiss, loadEarlier: api.loadEarlier, withdraw: (id) => { void api.withdraw?.(id) } }} homeName={place?.homeName ?? null} {...(pinActions === undefined ? {} : { pins: pinActions })} files={fileActions} />
      {fileNote !== null && <p className={`note ${fileNote.tone === "warn" ? "warn" : ""} group-note file-note`} role={fileNote.tone === "warn" ? "alert" : "status"}>{fileNote.text} <button type="button" className="quiet" onClick={() => setFileNote(null)}>Dismiss</button></p>}
      {closed !== null && <p className="note warn group-closed-banner" role="status" data-closed={closed}>{LINK_CLOSED_WORDS[closed]} </p>}
      {broughtNone && !justTwo && !showMembers && <p className="note group-note">你的 Agent 还不在这个群里。<button type="button" className="quiet" onClick={() => setShowMembers(true)}>把我的 Agent 加进来</button></p>}
      {detail !== undefined && closed === null && members.length > 0 && !plainMember(detail) && <GroupFlowControl detail={detail} onRouting={async (routing) => (await api.setRouting(routing))?.message ?? null} />}
      <GroupFloorBar floor={floorOf(timeline)} nameOf={nameOf} canStop={api.stop !== undefined && canStop(detail, timeline)} everyone={everyone.length > 0}
        onStop={async () => {
          const result = await api.stop?.()
          if (result === undefined) return { error: "Stop is not available here.", note: null }
          return result.ok ? { error: null, note: stopWords(result.value, { name: place?.homeName ?? null, away: place?.away === true }) } : { error: result.error.message, note: null }
        }} />
      <GroupDraftDock rows={drafts.rows} onDecide={(agent, grantSeq, decision) => { void drafts.decide(agent, grantSeq, decision) }} />
      <GroupWaitingDock rows={waiting.rows} nameOf={nameOf} onDecide={waiting.decide} onReply={(wait, message) => { void waiting.reply(wait, message) }} />
      {pinActions !== undefined && memory !== undefined && <PinDock proposals={memory.proposals} nameOf={nameOf} actions={pinActions} />}
      <GroupComposer draft={draft} everyone={everyone} freeConversation={freeConversation} key={summary?.groupId ?? detail?.groupId ?? "group"} members={members} groupName={name} enabled={gate.enabled && view !== null && closed === null} reason={closed !== null ? LINK_CLOSED_WORDS[closed] : gate.reason}
        iconOf={(agent) => agents.find((candidate) => sameAgent(candidate, agent))?.icon} iconSeedOf={(agent) => agents.find((candidate) => sameAgent(candidate, agent))?.ref ?? `${agent.ownerAccountId}/${agent.agentId}`}
        onSend={(text, mentions, files) => api.post(text, mentions, files)} {...(filesSupported && gate.enabled ? { staging } : {})} attachReason={filesSupported || detail === undefined ? null : engineWords(NO_GROUP_FILES)} />
      {showInvite && detail !== undefined && <InviteDialog botId={detail.botId} groupId={detail.groupId} onClose={() => setShowInvite(false)} />}
      {lightbox !== null && <Lightbox picture={lightbox} onClose={closeLightbox} onSave={fileActions.save} />}
    </div>
  )
}
