import type { GroupDeletion } from "../state/group-deletions.ts"
import { useState } from "react"
import type { BuiltinAgentIcon } from "../../shared/agent-icons.ts"
import { engineWords } from "../../shared/engine-words.ts"
import { A2A_LINE, agentKey, sameAgent, GROUP_PRESENCE_WORDS, LEGACY_GROUP_TEXT, LIVES_ON_LINE, NO_LIMITS, NO_LIMITS_HELP, QCA_LINE, ROUTING_LABELS, WAIT_CHOICES, isUnbounded, livesOnText, noOpenRoutingText, waitWords, type GroupDetailView, type GroupMachineView, type GroupPresenceState, type GroupRoutingView, type QcaGroupTargetView } from "../../shared/groups.ts"
import type { AgentTarget } from "../../shared/ipc.ts"
import type { AgentView, BotView } from "../../shared/model.ts"
import { addableAcross, addableRows, atMemberLimit, deleteWarning, managementProblem, moveTargets, qcaAddableRows, youExplanation, type AddableRow } from "../state/group-members.ts"
import { agentNamer, routingWords } from "../state/groups.ts"
import type { RoutingChoice } from "../state/group-flow.ts"
import { A2aChip } from "./A2aChip.tsx"
import { AgentAvatar } from "./AgentAvatar.tsx"
import { GroupMemorySection, type MemoryActions } from "./GroupMemorySection.tsx"
import { GroupFilesSection } from "./GroupFilesSection.tsx"
import { GroupPeopleSection } from "./GroupPeopleSection.tsx"
import { GroupFlowControl } from "./GroupFloor.tsx"
import { NO_PEOPLE_ENGINE } from "../../shared/group-people.ts"
import type { GroupFilesPatch } from "../../shared/attachments.ts"

interface Props {
  detail: GroupDetailView
  /** The engine's Agents (yours first): what can be added. */
  agents: readonly AgentView[]
  /** The bots (machines' VoxLoom capabilities): whether the machine that holds an imported A2A Agent takes it into a group. */
  bots?: readonly BotView[]
  /** The Qoder Cloud Agents of this Flybots (null while being read). */
  qca?: readonly QcaGroupTargetView[] | null
  /** The machines of this person and how each is linked (null while being read): YOUR Agents on every one of them can be added, and the group can move between them. */
  machines?: readonly GroupMachineView[] | null
  /** The Agents of a machine (by bot id), for the add list. */
  agentsOf?(botId: string): readonly AgentView[] | undefined
  /** The bot this app reads the group through (a copy, when the home is away): the machine that would take the group over. */
  readBotId?: string | null
  onMove?(to: string): Promise<string | null>
  onTakeOver?(to: string): Promise<string | null>
  iconOf(agent: AgentTarget): BuiltinAgentIcon
  /** Each answers the error to show, or null when it worked. */
  onRename(name: string): Promise<string | null>
  onRouting(routing: GroupRoutingView): Promise<string | null>
  /** How long a turn that needs you (an approval, a question) waits before it ends. */
  onWaitSeconds(seconds: number): Promise<string | null>
  onAdd(agent: AgentTarget, kind?: "qca"): Promise<string | null>
  onRemove(agent: AgentTarget): Promise<string | null>
  deletion?: GroupDeletion | undefined
  onDelete(): void
  /** The Memory section (group memory): absent where the caller has none. */
  memory?: MemoryActions
  /** The Files section (phase G4): an admin changes the limits; absent where the caller has none. */
  onFiles?(patch: GroupFilesPatch): Promise<string | null>
  /** Groups with other people (phase G5): absent where the caller has none. `supported`: this computer's VoxLoom offers them. */
  people?: { supported: boolean; onInvite(): void; onLeft(): void }
  onClose(): void
}

/** Who is in the group and why, rename, routing, add and remove your Agents, and delete (after a confirmation). */
/** A presence dot: connected, offline or unknown (the word is its label too, so colour is never the only sign). */
export function PresenceDot({ state }: { state: GroupPresenceState }) {
  return <span className={`presence presence-${state}`} role="img" aria-label={GROUP_PRESENCE_WORDS[state]} title={GROUP_PRESENCE_WORDS[state]}>●</span>
}

export function GroupMembersPanel({ detail, agents, bots = [], qca = null, machines = null, agentsOf, readBotId = null, onMove, onTakeOver, iconOf, onRename, onRouting, onWaitSeconds, onAdd, onRemove, onDelete, deletion, memory, onFiles, people, onClose }: Props) {
  const [name, setName] = useState(detail.name)
  const [error, setError] = useState<string | null>(null)
  const [changing, setBusy] = useState(false)
  const deleting = deletion?.status === "pending"
  const busy = changing || deleting
  const [confirming, setConfirming] = useState(false)
  const nameOf = agentNamer(detail)
  const members = detail.members
  const agentCount = members.filter((member) => member.kind === "agent").length
  const spans = machines !== null && machines.length > 1
  const rows: Array<AddableRow & { machine?: string }> = machines !== null && agentsOf !== undefined ? addableAcross(agentsOf, machines, detail, bots) : addableRows(agents, detail)
  const blocked = managementProblem(detail)
  const [takeoverAsk, setTakeoverAsk] = useState(false)
  const qcaRows = qcaAddableRows(qca ?? [], detail, machines ?? [])
  const limit = atMemberLimit(detail)
  const routing = detail.routing
  const [policy, setPolicy] = useState<RoutingChoice>(routing.policy === "facilitator" ? "facilitator" : routing.policy === "open" ? "open" : "mention_only")
  const [noLimits, setNoLimits] = useState(isUnbounded(routing))
  const [facilitator, setFacilitator] = useState<string>(routing.facilitator === undefined ? "" : agentKey(routing.facilitator))
  const run = async (action: () => Promise<string | null>): Promise<void> => {
    setBusy(true); setError(null)
    try { setError(await action()) } finally { setBusy(false) }
  }
  const agentMembers = members.flatMap((member) => (member.kind === "agent" ? [member] : []))
  const chosen = agentMembers.find((member) => agentKey(member.agent) === facilitator) ?? agentMembers[0]
  const routingChanged = agentCount >= 2 && (policy !== (routing.policy === "facilitator" ? "facilitator" : routing.policy === "open" ? "open" : "mention_only") || (policy === "open" && noLimits !== isUnbounded(routing)) || (policy === "facilitator" && (chosen === undefined || routing.facilitator === undefined || !sameAgent(chosen.agent, routing.facilitator))))
  return (
    <aside className="group-members card" aria-label="Members" onKeyDown={(event) => { if (event.key === "Escape") onClose() }}>
      <div className="group-members-head">
        <h2>Members</h2>
        <button className="quiet" onClick={onClose} aria-label="Close members">Close</button>
      </div>
      <p className="group-place" role="status">
        <strong>{livesOnText(detail.place.homeName ?? "a machine this Flybots does not run")}</strong>
        {detail.place.away && <span className="note warn group-home-away"> {detail.place.reason ?? `${detail.place.homeName ?? "Its home"} is away.`}</span>}
        {!detail.place.away && spans && <span className="muted"> {LIVES_ON_LINE}</span>}
      </p>
      {blocked !== null && <p className="note warn" role="status">{blocked}. You can read the group and post here; changes to members and settings wait for that machine.</p>}
      {detail.place.legacy && spans && <p className="note quiet" role="status">{LEGACY_GROUP_TEXT}</p>}
      <form className="group-rename" onSubmit={(event) => { event.preventDefault(); if (name.trim() !== "" && name.trim() !== detail.name) void run(() => onRename(name)) }}>
        <label className="field"><span>Name</span><input type="text" value={name} maxLength={120} disabled={busy || blocked !== null} onChange={(event) => setName(event.target.value)} /></label>
        <button disabled={busy || blocked !== null || name.trim() === "" || name.trim() === detail.name}>Rename</button>
      </form>
      {people !== undefined && detail.people?.multiPerson && <GroupPeopleSection detail={detail} supported={people.supported} onInvite={people.onInvite} onLeft={people.onLeft} />}
      {people !== undefined && !detail.people?.multiPerson && (
        <p className="group-invite-line">
          <button type="button" className="quiet" disabled={!people.supported || blocked !== null || detail.people?.closed !== null || detail.people?.myRole === "member"} title={!people.supported ? NO_PEOPLE_ENGINE : undefined} onClick={people.onInvite}>Invite someone…</button>
          {!people.supported && <span className="muted"> {engineWords(NO_PEOPLE_ENGINE)}</span>}
        </p>
      )}
      <ul className="member-list" hidden={people !== undefined && detail.people?.multiPerson}>
        {members.map((member, index) => member.kind === "agent" ? (
          <li key={`${member.agent.ownerAccountId}/${member.agent.agentId}`} className="member-row">
            <AgentAvatar icon={iconOf(member.agent)} />
            <span className="member-name">{member.presence !== undefined && spans && <><PresenceDot state={member.presence} />{" "}</>}{member.name}{member.machine !== undefined && spans && <> <span className="chip group-machine">{member.machine}</span></>}{member.agentKind === "qca" ? <> <span className="chip qoder-chip">Qoder</span><span className="muted"> — {QCA_LINE}</span></> : member.agentKind === "a2a" ? <> <A2aChip /><span className="muted group-a2a-line"> — {A2A_LINE}</span></> : <span className="muted"> — your Agent</span>}</span>
            <button className="quiet" disabled={busy || blocked !== null} aria-label={`Remove ${member.name}`} onClick={() => void run(() => onRemove(member.agent))}>Remove</button>
          </li>
        ) : (
          <li key={`h${index}`} className="member-row">
            <span className="group-glyph" aria-hidden="true">{member.kind === "you" ? "You" : "·"}</span>
            <span className="member-name">{member.kind === "you" ? youExplanation(detail) : member.name}</span>
          </li>
        ))}
      </ul>
      <h3 className="card-title">Add one of your Agents</h3>
      {limit && <p className="note warn">This group has the most members VoxLoom allows (32).</p>}
      {!limit && rows.length === 0 && qcaRows.length === 0 && <p className="muted">All your Agents {spans ? "on your machines" : "on this engine"} are already here.</p>}
      <ul className="member-list">
        {rows.map((row) => (
          <li key={`${row.agent.ref}`} className="member-row">
            <AgentAvatar icon={iconOf(row.target)} />
            <span className="member-name">{row.agent.name}{row.machine !== undefined && spans && <> <span className="chip group-machine">{row.machine}</span></>}{row.agent.kind === "a2a" && <> <A2aChip /><span className="muted group-a2a-line"> — {A2A_LINE}</span></>}{row.disabled !== null && <span className="muted"> — {row.disabled}</span>}</span>
            <button className="quiet" disabled={busy || limit || blocked !== null || row.disabled !== null} aria-label={`Add ${row.agent.name}`} onClick={() => void run(() => onAdd(row.target))}>Add</button>
          </li>
        ))}
      </ul>
      {qcaRows.length > 0 && (
        <>
          <h3 className="card-title">Add a Qoder Cloud Agent</h3>
          <ul className="member-list">
            {qcaRows.map((row) => (
              <li key={row.botId} className="member-row">
                <span className="group-glyph" aria-hidden="true">Q</span>
                <span className="member-name">{row.name} <span className="chip qoder-chip">Qoder</span><span className="muted"> — {row.line}</span>{row.disabled !== null && <span className="muted"> — {engineWords(row.disabled)}</span>}</span>
                <button className="quiet" disabled={busy || limit || blocked !== null || row.disabled !== null} aria-label={`Add ${row.name}`} onClick={() => void run(() => onAdd(row.target, "qca"))}>Add</button>
              </li>
            ))}
          </ul>
        </>
      )}
      {spans && machines !== null && (
        <>
          <h3 className="card-title">Where the group lives</h3>
          {moveTargets(machines, detail).map(({ machine, disabled }) => (
            <p key={machine.botId} className="member-row group-move">
              <span className="member-name">{machine.name}{disabled !== null && <span className="muted"> — {disabled}</span>}</span>
              <button className="quiet" disabled={busy || blocked !== null || disabled !== null || onMove === undefined} onClick={() => void run(() => onMove!(machine.botId))}>Move this group to {machine.name}</button>
            </p>
          ))}
          {detail.place.away && !detail.place.viaHome && readBotId !== null && onTakeOver !== undefined && (
            takeoverAsk ? (
              <div role="alertdialog" aria-label="Take the group over" className="note warn">
                <p>{detail.place.homeName ?? "The home"} cannot be reached. Taking the group over makes the machine you are reading it from the home: posts the old home logged but never sent here are lost from the group, and when it returns it is pointed at this one. Flybots asks you once more before it does it.</p>
                <div className="choices">
                  <button className="danger" disabled={busy} onClick={() => void run(async () => { setTakeoverAsk(false); return await onTakeOver(readBotId) })}>Take the group over…</button>
                  <button disabled={busy} onClick={() => setTakeoverAsk(false)}>Not now</button>
                </div>
              </div>
            ) : <button className="quiet" disabled={busy} onClick={() => setTakeoverAsk(true)}>Take this group over here…</button>
          )}
        </>
      )}
      <h3 className="card-title">Who answers a message with no @mention</h3>
      {agentCount < 2 ? (
        <>
          <p className="muted">{agentCount === 0 ? "With no Agent, nobody answers." : routing.policy === "single" ? "The one Agent answers every message." : `Now: ${routingWords(routing, nameOf)}.`}</p>
          {agentCount === 1 && routing.policy === "mention_only" && members.some(member => member.kind === "you" && member.role === "admin") &&
            <button type="button" disabled={busy || blocked !== null} onClick={() => void run(() => onRouting({ policy: "single" }))}>Let {agentMembers[0]!.name} answer every message</button>}
          {agentCount === 1 && <GroupFlowControl detail={detail} onRouting={onRouting} />}
        </>
      ) : (
        <fieldset className="choice-group" disabled={busy || blocked !== null}>
          {(["mention_only", "facilitator", "open"] as const).map((value) => (
            <label key={value} className="choice">
              <input type="radio" name="members-routing" checked={policy === value} disabled={value === "open" && !detail.openRouting} onChange={() => setPolicy(value)} />
              <span><strong>{ROUTING_LABELS[value].label}</strong><span className="muted"> — {ROUTING_LABELS[value].sentence}</span>{value === "open" && !detail.openRouting && <span className="muted"> {engineWords(noOpenRoutingText(detail.place.homeName))}</span>}</span>
            </label>
          ))}
          {policy === "open" && (
            <label className="choice group-no-limits">
              <input type="checkbox" checked={noLimits} onChange={(event) => setNoLimits(event.target.checked)} />
              <span><strong>{NO_LIMITS}</strong><span className="muted"> — {NO_LIMITS_HELP}</span></span>
            </label>
          )}
          {policy === "facilitator" && (
            <select aria-label="Agent that answers" value={chosen === undefined ? "" : agentKey(chosen.agent)} onChange={(event) => setFacilitator(event.target.value)}>
              {agentMembers.map((member) => <option key={agentKey(member.agent)} value={agentKey(member.agent)}>{member.name}</option>)}
            </select>
          )}
          <p className="muted">Now: {routingWords(routing, nameOf)}.</p>
          <button disabled={!routingChanged || (policy === "facilitator" && chosen === undefined)} onClick={() => void run(() => onRouting(policy === "facilitator" && chosen !== undefined ? { policy, facilitator: chosen.agent } : policy === "open" ? (noLimits ? { policy: "open", unbounded: true } : { policy: "open" }) : { policy: "mention_only" }))}>Save routing</button>
        </fieldset>
      )}
      <h3 className="card-title">When an Agent needs you</h3>
      <label className="field group-wait-setting">
        <span>Wait for me up to</span>
        <select aria-label="Wait for me up to" value={detail.waitSeconds} disabled={busy || blocked !== null} onChange={(event) => void run(() => onWaitSeconds(Number(event.target.value)))}>
          {!WAIT_CHOICES.some((choice) => choice.seconds === detail.waitSeconds) && <option value={detail.waitSeconds}>{waitWords(detail.waitSeconds)}</option>}
          {WAIT_CHOICES.map((choice) => <option key={choice.seconds} value={choice.seconds}>{choice.label}</option>)}
        </select>
      </label>
      <p className="muted">A turn that needs your approval or your answer stays open this long. After that it ends and the Agent says so; you can ask again.</p>
      {memory !== undefined && <GroupMemorySection detail={detail} memory={memory} blocked={blocked} />}
      {onFiles !== undefined && <GroupFilesSection detail={detail} admin={detail.members.some((member) => member.kind === "you" && member.role === "admin")} blocked={blocked} onChange={onFiles} />}
      {error !== null && <p className="note warn" role="alert">{error}</p>}
      <div className="group-delete">
        {deletion?.status === "failed" && <p className="note warn" role="alert">Could not delete this group. {engineWords(deletion.reason)} Try deleting it again when the group is available.</p>}
        {deleting ? <p className="muted" role="status">Deleting this group…</p> : !confirming ? <button className="danger-quiet" disabled={busy || blocked !== null} onClick={() => setConfirming(true)}>Delete group…</button> : (
          <div role="alertdialog" aria-label="Delete group" className="note warn">
            <p>{deleteWarning(detail.name)}</p>
            <div className="choices">
              <button className="danger" disabled={busy || blocked !== null} onClick={onDelete}>Delete group</button>
              <button disabled={busy} onClick={() => setConfirming(false)}>Keep it</button>
            </div>
          </div>
        )}
      </div>
    </aside>
  )
}
