import { useState } from "react"
import { GROUP_LIMITS } from "../../shared/groups.ts"
import { engineWords } from "../../shared/engine-words.ts"
import { A2A_LINE, FREE_CONVERSATION, LIVES_ON_LINE, NO_LIMITS, NO_LIMITS_HELP, NO_OPEN_ROUTING, ROUTING_LABELS, type GroupMachineView } from "../../shared/groups.ts"
import { builtinAgentIcon } from "../../shared/agent-icons.ts"
import type { IpcError } from "../../shared/model.ts"
import { canCreate, createPayload, facilitatorOf, nameProblem, NAME_MAX, ownerRowText, pickedA2a, type AgentChoice, type NewGroupAction, type NewGroupDialog } from "../state/new-group.ts"
import { A2aChip } from "./A2aChip.tsx"
import { AgentAvatar } from "./AgentAvatar.tsx"
import { Modal } from "./BundleDialogs.tsx"
import { Portrait } from "./ContactsPanel.tsx"

interface Props {
  dialog: NewGroupDialog
  dispatch(action: NewGroupAction): void
  /** YOUR Agents on every connected machine (each with its machine), or null while they are being read. */
  choices: AgentChoice[] | null
  agentsError: IpcError | null
  /** The machines a group can live on; the choice is shown when there is more than one. */
  hosts: GroupMachineView[]
  onHost(botId: string): void
  /** The machine the group will live on offers free conversation (SDK 1.4.25). Absent: it does not, and the option says so. */
  openRouting?: boolean
  canInvite?: boolean
  /** People who can be brought along; null: they are on another machine than the one the group will live on. */
  friends?: readonly { contactId: string; name: string }[] | null
  onCreate(invite?: boolean): void
  onClose(): void
}

/** New group: a name, YOUR Agents on that engine or friends (at least one of either), and who answers an unaddressed message. Agents that cannot be added are shown with the reason. */
export function NewGroupDialogView({ dialog, dispatch, choices, agentsError, hosts, onHost, openRouting = false, canInvite, friends = [], onCreate, onClose }: Props) {
  const [search, setSearch] = useState("")
  const query = search.trim().toLowerCase()
  const visible = (choices ?? []).filter(choice => choice.name.toLowerCase().includes(query))
  const selectable = visible.filter(choice => choice.target !== null && choice.disabled === null)
  const remaining = GROUP_LIMITS.agentsPerRequest - dialog.picked.length
  const unpicked = selectable.filter(choice => !dialog.picked.includes(choice.key))
  const clear = unpicked.length === 0 || remaining === 0
  const working = dialog.phase === "creating"
  const problem = nameProblem(dialog.name)
  const usable = (choices ?? []).filter((choice) => choice.target !== null && choice.disabled === null)
  const picked = (choices ?? []).filter((choice) => dialog.picked.includes(choice.key))
  // A pre-picked Agent (started from its chat) is judged only once the choices are read; until then it is merely pending.
  const unavailable = choices === null ? [] : dialog.picked.filter(key => !usable.some(choice => choice.key === key))
  const ready = canCreate(dialog) && createPayload(dialog, choices ?? []) !== null && !(dialog.routing === "open" && !openRouting)
  return (
    <Modal title="New group" busy={working} onClose={onClose}>
      <label className="field">
        <span>Name</span>
        <input autoFocus value={dialog.name} maxLength={NAME_MAX + 20} disabled={working} aria-invalid={problem !== null}
          onChange={(event) => dispatch({ type: "name", value: event.target.value })}
          onKeyDown={(event) => { if (event.key === "Enter" && !event.nativeEvent.isComposing && event.keyCode !== 229 && ready) onCreate() }} />
      </label>
      {problem !== null && <p className="note warn" role="alert">{problem}</p>}
      {hosts.length > 1 && (
        <label className="field">
          <span>Lives on</span>
          <select aria-label="Lives on" value={dialog.botId} disabled={working} onChange={(event) => onHost(event.target.value)}>
            {hosts.map((candidate) => <option key={candidate.botId} value={candidate.botId}>{candidate.name}</option>)}
          </select>
          <span className="muted group-lives-on">{LIVES_ON_LINE}</span>
        </label>
      )}
      {friends === null ? <p className="muted">Friends can only join a group that lives where your account is.</p> : friends.length > 0 && (
        <fieldset className="choice-group" disabled={working}>
          <legend className="card-title">Friends</legend>
          <div className="group-picker-list">
            {friends.map((friend) => (
              <label key={friend.contactId} className="choice group-friend">
                <input type="checkbox" checked={dialog.friends.includes(friend.contactId)} onChange={(event) => dispatch({ type: "toggle_friend", contactId: friend.contactId, on: event.target.checked })} />
                <Portrait name={friend.name} />
                <strong>{friend.name}</strong>
              </label>
            ))}
          </div>
          <p className="muted">They join right away, unless they chose to be asked first. They see what is written from then on.</p>
        </fieldset>
      )}
      <fieldset className="choice-group" disabled={working}>
        <legend className="card-title">Agents</legend>
        {choices === null && agentsError === null && <p className="muted" role="status">Reading your Agents…</p>}
        {agentsError !== null && <p className="note warn" role="alert">{agentsError.message}</p>}
        {choices !== null && usable.length === 0 && <p className="note warn" role="status">You have no Agent here that can join a group yet. Create one with + next to Agents, then come back.</p>}
        {choices !== null && choices.length > 1 && <div className="group-picker-tools">
          <input type="search" aria-label="Search Agents" placeholder="Search Agents" value={search} onChange={event => setSearch(event.target.value)} />
          <span className="muted" role="status">{dialog.picked.length}/{GROUP_LIMITS.agentsPerRequest}</span>
          <button type="button" className="quiet" disabled={clear && selectable.length === unpicked.length} onClick={() => {
            for (const choice of clear ? selectable : unpicked.slice(0, remaining)) dispatch({ type: "toggle", key: choice.key, on: !clear })
          }}>{clear ? "Clear selection" : unpicked.length > remaining ? `Select ${remaining}` : "Select all"}</button>
        </div>}
        {query && !visible.length && <p role="status">No matching Agents</p>}
        <div className="group-picker-list">
        {visible.map((choice) => (
          <label key={choice.key} className={`choice group-agent ${choice.disabled === null ? "" : "disabled"}`}>
            <input type="checkbox" checked={dialog.picked.includes(choice.key)} disabled={choice.disabled !== null || choice.target === null || (remaining === 0 && !dialog.picked.includes(choice.key))} onChange={(event) => dispatch({ type: "toggle", key: choice.key, on: event.target.checked })} />
            <AgentAvatar icon={builtinAgentIcon(choice.icon, choice.key)} />
            <span>
              <strong>{choice.name}</strong>{choice.machine !== undefined && hosts.length > 1 && <> <span className="chip group-machine">{choice.machine}</span></>}{choice.qca !== undefined && <> <span className="chip qoder-chip">Qoder</span></>}{choice.a2a !== undefined && <> <A2aChip /></>}
              {choice.qca !== undefined && <span className="muted group-qca-line"> — {choice.qca.line}</span>}
              {choice.a2a !== undefined && <span className="muted group-a2a-line"> — {choice.a2a.line}</span>}
              {choice.disabled !== null && <span className="muted"> — {engineWords(choice.disabled)}</span>}
            </span>
          </label>
        ))}
        </div>
      </fieldset>
      <p className="group-owner-row" role="status"><span className="group-glyph" aria-hidden="true">You</span>{ownerRowText(dialog, choices ?? [])}</p>
      {picked.length >= 2 && (
        <fieldset className="choice-group" disabled={working}>
          <legend className="card-title">Who answers a message with no @mention</legend>
          {(["mention_only", "facilitator", "open"] as const).map((policy) => (
            <label key={policy} className="choice">
              <input type="radio" name="routing" checked={dialog.routing === policy} disabled={policy === "open" && !openRouting} onChange={() => dispatch({ type: "routing", value: policy })} />
              <span><strong>{ROUTING_LABELS[policy].label}</strong><span className="muted"> — {ROUTING_LABELS[policy].sentence}</span>{policy === "open" && !openRouting && <span className="muted"> {engineWords(NO_OPEN_ROUTING)}</span>}</span>
            </label>
          ))}
          {dialog.routing === "open" && <NoLimitsChoice dialog={dialog} dispatch={dispatch} />}
          {dialog.routing === "facilitator" && (
            <label className="field">
              <span>Answers unaddressed messages</span>
              <select aria-label="Agent that answers" value={facilitatorOf(dialog) ?? ""} onChange={(event) => dispatch({ type: "facilitator", key: event.target.value })}>
                {picked.map((choice) => <option key={choice.key} value={choice.key}>{choice.name}</option>)}
              </select>
            </label>
          )}
        </fieldset>
      )}
      {unavailable.length > 0 && <p className="note warn" role="alert">A selected Agent is no longer available. <button type="button" className="quiet" disabled={working} onClick={() => { for (const key of unavailable) dispatch({ type: "toggle", key, on: false }) }}>Remove unavailable selections</button></p>}
      {picked.length === 1 && (
        <fieldset className="choice-group group-one-agent" disabled={working}>
          <label className="choice">
            <input type="checkbox" checked={dialog.routing === "open"} disabled={!openRouting} onChange={(event) => dispatch({ type: "routing", value: event.target.checked ? "open" : "mention_only" })} />
            <span><strong>{FREE_CONVERSATION}</strong><span className="muted"> — {ROUTING_LABELS.open.sentence}</span>{!openRouting && <span className="muted"> {engineWords(NO_OPEN_ROUTING)}</span>}</span>
          </label>
          {dialog.routing === "open" && <NoLimitsChoice dialog={dialog} dispatch={dispatch} />}
        </fieldset>
      )}
      {picked.length === 1 && <p className="muted">{dialog.routing === "open" ? "With one Agent in free conversation, it decides by itself whether to answer a message with no @mention. Add more Agents later in Members." : "With one Agent, every message goes to it. Add more Agents later in Members."}</p>}
      <p className="muted">If an Agent needs your approval or has a question, it waits for you in the group.</p>
      {pickedA2a(dialog, choices ?? []) && <p className="note group-a2a-note" role="status"><A2aChip /> {A2A_LINE}</p>}
      {dialog.problem !== null && <p className="note warn" role="alert">{dialog.problem}</p>}
      {working && <p role="status">Creating the group…</p>}
      <div className="choices">
        <button className="primary" disabled={!ready} onClick={() => onCreate()}>{working ? "Creating…" : "Create"}</button>
        {canInvite && <button type="button" disabled={!ready} onClick={() => onCreate(true)}>Create and invite</button>}
        <button disabled={working} onClick={onClose}>Cancel</button>
      </div>
    </Modal>
  )
}

/** The "No limits" box of the free conversation option, with what it means. */
function NoLimitsChoice({ dialog, dispatch }: { dialog: NewGroupDialog; dispatch(action: NewGroupAction): void }) {
  return (
    <label className="choice group-no-limits">
      <input type="checkbox" checked={dialog.noLimits} onChange={(event) => dispatch({ type: "no_limits", on: event.target.checked })} />
      <span><strong>{NO_LIMITS}</strong><span className="muted"> — {NO_LIMITS_HELP}</span></span>
    </label>
  )
}
