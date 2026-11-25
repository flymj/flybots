import { useMemo, useState } from "react"
import { builtinAgentIcon, type BuiltinAgentIcon } from "../../shared/agent-icons.ts"
import { LOCAL_ENGINE_ID, sameAgent, type GroupDetailView, type GroupSummaryView } from "../../shared/groups.ts"
import type { AgentTarget } from "../../shared/ipc.ts"
import type { AgentView, IpcError } from "../../shared/model.ts"
import { composerGate, emptyTimeline, routingWords, agentNamer, streamNote, type GroupTimeline as Timeline } from "../state/groups.ts"
import { agentMembers } from "../state/mentions.ts"
import type { GroupsApi } from "../hooks/use-groups.ts"
import { AgentAvatar } from "./AgentAvatar.tsx"
import { GroupComposer } from "./GroupComposer.tsx"
import { useQcaGroupTargets } from "../hooks/use-qca-group-targets.ts"
import { GroupWaitingDock } from "./GroupWaitingDock.tsx"
import { useGroupWaiting } from "../hooks/use-group-waiting.ts"
import { GroupMembersPanel } from "./GroupMembersPanel.tsx"
import { GroupTimeline } from "./GroupTimeline.tsx"

interface Props {
  /** The group as the list knows it (shown while its detail is read). */
  summary: GroupSummaryView | null
  detail: GroupDetailView | undefined
  detailError: IpcError | null
  timeline: Timeline | undefined
  agents: readonly AgentView[]
  /** The engine the group lives on (waiting turns are read and decided through it). */
  botId?: string | null
  api: Pick<GroupsApi, "post" | "retry" | "dismiss" | "loadEarlier" | "rename" | "setRouting" | "setWaitSeconds" | "addAgent" | "removeAgent" | "deleteGroup">
}

/** The group conversation: header, the timeline, the composer and the members panel. It has no model or effort control, no approval dock and no run details: they belong to one Agent's own conversation. */
export function GroupView({ summary, detail, detailError, timeline, agents, api, botId = null }: Props) {
  const [showMembers, setShowMembers] = useState(false)
  const tl = timeline ?? emptyTimeline
  const iconOf = useMemo(() => {
    return (agent: AgentTarget): BuiltinAgentIcon => {
      const known = agents.find((candidate) => sameAgent(candidate, agent))
      return builtinAgentIcon(known?.icon, known?.ref ?? `${agent.ownerAccountId}/${agent.agentId}`)
    }
  }, [agents])
  const view = detail ?? summary
  const name = view?.name ?? "Group"
  const members = agentMembers(detail)
  const note = streamNote(timeline)
  const gate = composerGate(timeline, detail)
  const nameOf = agentNamer(detail)
  const qca = useQcaGroupTargets(showMembers)
  const waiting = useGroupWaiting(botId, summary?.groupId ?? detail?.groupId ?? null, tl.waits)
  if (view === null && detailError !== null) return <p className="empty" role="alert">{detailError.message}</p>
  return (
    <div className="group-view">
      <header className="conversation-header group-header">
        <span className="group-glyph header-glyph" aria-hidden="true">#</span>
        <span className="title">{name}</span>
        <span className="group-avatars" aria-label={`${members.length} Agents`}>
          {members.slice(0, 5).map((member) => <AgentAvatar key={`${member.agent.ownerAccountId}/${member.agent.agentId}`} icon={iconOf(member.agent)} />)}
        </span>
        <span className="muted group-routing">{detail === undefined ? "" : routingWords(detail.routing, nameOf)}</span>
        <button type="button" className="header-cap-toggle group-members-toggle" aria-expanded={showMembers} disabled={detail === undefined} onClick={() => setShowMembers(!showMembers)}>Members{detail === undefined ? "" : ` ${detail.memberCount}`}</button>
      </header>
      {showMembers && detail !== undefined && (
        <GroupMembersPanel detail={detail} agents={agents} qca={qca} local={botId === LOCAL_ENGINE_ID} iconOf={iconOf} onClose={() => setShowMembers(false)}
          onRename={async (value) => (await api.rename(value))?.message ?? null} onRouting={async (routing) => (await api.setRouting(routing))?.message ?? null} onWaitSeconds={async (seconds) => (await api.setWaitSeconds(seconds))?.message ?? null}
          onAdd={async (agent) => (await api.addAgent(agent))?.message ?? null} onRemove={async (agent) => (await api.removeAgent(agent))?.message ?? null}
          onDelete={async () => { const error = await api.deleteGroup(); if (error === null) setShowMembers(false); return error?.message ?? null }} />
      )}
      {detailError !== null && detail === undefined && <p className="note warn" role="alert">{detailError.message}</p>}
      {note !== null && <p className={`note ${note.tone === "warn" ? "warn" : ""} group-note`} role="status">{note.text}</p>}
      <GroupTimeline timeline={tl} detail={detail} iconOf={iconOf} actions={{ retry: (id) => { void api.retry(id) }, dismiss: api.dismiss, loadEarlier: () => { void api.loadEarlier() } }} />
      <GroupWaitingDock rows={waiting.rows} nameOf={nameOf} onDecide={waiting.decide} onReply={(wait, message) => { void waiting.reply(wait, message) }} />
      <GroupComposer key={summary?.groupId ?? detail?.groupId ?? "group"} members={members} groupName={name} enabled={gate.enabled && view !== null} reason={gate.reason}
        iconOf={(agent) => agents.find((candidate) => sameAgent(candidate, agent))?.icon} iconSeedOf={(agent) => agents.find((candidate) => sameAgent(candidate, agent))?.ref ?? `${agent.ownerAccountId}/${agent.agentId}`}
        onSend={(text, mentions) => api.post(text, mentions)} />
    </div>
  )
}
