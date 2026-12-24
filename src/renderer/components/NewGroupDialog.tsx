import { useState } from "react"
import { GROUP_LIMITS } from "../../shared/groups.ts"
import { engineWords } from "../../shared/engine-words.ts"
import { A2A_LINE, FREE_CONVERSATION, LIVES_ON_LINE, NO_LIMITS, NO_LIMITS_HELP, NO_OPEN_ROUTING, ROUTING_LABELS, type GroupMachineView } from "../../shared/groups.ts"
import { builtinAgentIcon } from "../../shared/agent-icons.ts"
import type { IpcError } from "../../shared/model.ts"
import { canCreate, createPayload, facilitatorOf, nameProblem, NAME_MAX, pickedA2a, type AgentChoice, type NewGroupAction, type NewGroupDialog } from "../state/new-group.ts"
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
    <Modal title="新建群聊" busy={working} onClose={onClose}>
      <label className="field">
        <span>群名</span>
        <input autoFocus value={dialog.name} maxLength={NAME_MAX + 20} disabled={working} aria-invalid={problem !== null}
          onChange={(event) => dispatch({ type: "name", value: event.target.value })}
          onKeyDown={(event) => { if (event.key === "Enter" && !event.nativeEvent.isComposing && event.keyCode !== 229 && ready) onCreate() }} />
      </label>
      {problem !== null && <p className="note warn" role="alert">{problem}</p>}
      {hosts.length > 1 && (
        <label className="field">
          <span>放在哪台电脑</span>
          <select aria-label="放在哪台电脑" value={dialog.botId} disabled={working} onChange={(event) => onHost(event.target.value)}>
            {hosts.map((candidate) => <option key={candidate.botId} value={candidate.botId}>{candidate.name}</option>)}
          </select>
          <span className="muted group-lives-on">{LIVES_ON_LINE}</span>
        </label>
      )}
      {friends === null ? <p className="muted">要拉好友，群聊得放在你账号所在的电脑上。</p> : friends.length > 0 && (
        <fieldset className="choice-group" disabled={working}>
          <legend className="card-title">好友</legend>
          <div className="group-picker-list">
            {friends.map((friend) => (
              <label key={friend.contactId} className="choice group-friend">
                <input type="checkbox" checked={dialog.friends.includes(friend.contactId)} onChange={(event) => dispatch({ type: "toggle_friend", contactId: friend.contactId, on: event.target.checked })} />
                <Portrait name={friend.name} />
                <strong>{friend.name}</strong>
              </label>
            ))}
          </div>
          <p className="muted">选中的好友会直接进群，进群后可以自己加 Agent。</p>
        </fieldset>
      )}
      <fieldset className="choice-group" disabled={working}>
        <legend className="card-title">我的 Agent</legend>
        {choices === null && agentsError === null && <p className="muted" role="status">正在读取你的 Agent…</p>}
        {agentsError !== null && <p className="note warn" role="alert">{agentsError.message}</p>}
        {choices !== null && usable.length === 0 && <p className="note warn" role="status">你还没有能进群的 Agent。可以先只拉好友，以后再加。</p>}
        {choices !== null && choices.length > 1 && <div className="group-picker-tools">
          <input type="search" aria-label="搜索 Agent" placeholder="搜索 Agent" value={search} onChange={event => setSearch(event.target.value)} />
          <span className="muted" role="status">{dialog.picked.length}/{GROUP_LIMITS.agentsPerRequest}</span>
          <button type="button" className="quiet" disabled={clear && selectable.length === unpicked.length} onClick={() => {
            for (const choice of clear ? selectable : unpicked.slice(0, remaining)) dispatch({ type: "toggle", key: choice.key, on: !clear })
          }}>{clear ? "清除" : unpicked.length > remaining ? `选 ${remaining} 个` : "全选"}</button>
        </div>}
        {query && !visible.length && <p role="status">没有匹配的 Agent</p>}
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
      {picked.length >= 2 && (
        <fieldset className="choice-group" disabled={working}>
          <legend className="card-title">没有 @ 的消息谁来回答</legend>
          {(["mention_only", "facilitator", "open"] as const).map((policy) => (
            <label key={policy} className="choice">
              <input type="radio" name="routing" checked={dialog.routing === policy} disabled={policy === "open" && !openRouting} onChange={() => dispatch({ type: "routing", value: policy })} />
              <span><strong>{ROUTING_LABELS[policy].label}</strong><span className="muted"> — {ROUTING_LABELS[policy].sentence}</span>{policy === "open" && !openRouting && <span className="muted"> {engineWords(NO_OPEN_ROUTING)}</span>}</span>
            </label>
          ))}
          {dialog.routing === "open" && <NoLimitsChoice dialog={dialog} dispatch={dispatch} />}
          {dialog.routing === "facilitator" && (
            <label className="field">
              <span>由谁回答</span>
              <select aria-label="由谁回答" value={facilitatorOf(dialog) ?? ""} onChange={(event) => dispatch({ type: "facilitator", key: event.target.value })}>
                {picked.map((choice) => <option key={choice.key} value={choice.key}>{choice.name}</option>)}
              </select>
            </label>
          )}
        </fieldset>
      )}
      {unavailable.length > 0 && <p className="note warn" role="alert">选中的 Agent 已不可用。 <button type="button" className="quiet" disabled={working} onClick={() => { for (const key of unavailable) dispatch({ type: "toggle", key, on: false }) }}>取消选择</button></p>}
      {picked.length === 1 && (
        <fieldset className="choice-group group-one-agent" disabled={working}>
          <label className="choice">
            <input type="checkbox" checked={dialog.routing === "open"} disabled={!openRouting} onChange={(event) => dispatch({ type: "routing", value: event.target.checked ? "open" : "mention_only" })} />
            <span><strong>{FREE_CONVERSATION}</strong><span className="muted"> — {ROUTING_LABELS.open.sentence}</span>{!openRouting && <span className="muted"> {engineWords(NO_OPEN_ROUTING)}</span>}</span>
          </label>
          {dialog.routing === "open" && <NoLimitsChoice dialog={dialog} dispatch={dispatch} />}
        </fieldset>
      )}
      {picked.length === 1 && <p className="muted">{dialog.routing === "open" ? "它会自己决定要不要回答。以后可以在「成员」里加更多 Agent。" : "只有一个 Agent 时，它会回答每条消息。以后可以在「成员」里加更多。"}</p>}
      {pickedA2a(dialog, choices ?? []) && <p className="note group-a2a-note" role="status"><A2aChip /> {A2A_LINE}</p>}
      {dialog.problem !== null && <p className="note warn" role="alert">{dialog.problem}</p>}
      {working && <p role="status">正在建群…</p>}
      <div className="choices">
        <button className="primary" disabled={!ready} onClick={() => onCreate()}>{working ? "正在建群…" : "建群"}</button>
        {canInvite && <button type="button" disabled={!ready} onClick={() => onCreate(true)}>建群并用邀请码邀请</button>}
        <button disabled={working} onClick={onClose}>取消</button>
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
