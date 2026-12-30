import { useState } from "react"
import { engineWords } from "../../shared/engine-words.ts"
import type { JoinEngineChoice, JoinPreviewView } from "../../shared/group-people.ts"
import { A2A_LINE, ROUTING_LABELS } from "../../shared/groups.ts"
import type { AgentTarget } from "../../shared/ipc.ts"
import { Modal } from "./BundleDialogs.tsx"
import { A2aChip } from "./A2aChip.tsx"

const MB = 1024 * 1024
const sizeWords = (bytes: number): string => (bytes >= 1024 * MB ? `${Math.round(bytes / (1024 * MB))} GB` : `${Math.max(1, Math.round(bytes / MB))} MB`)
const RETENTION: Record<string, string> = { forever: "永久保留", "90d": "保留 90 天", "30d": "保留 30 天" }
const ROUTING_WORDS: Record<string, string> = { mention_only: "只有被 @ 时才回复", open: "自由对话（Agent 自主判断是否回复）", facilitator: "由指定 Agent 回复未 @ 的消息", single: "唯一 Agent 回复所有消息", all: "所有 Agent 都回复" }

export interface JoinChoice { botId: string; agents: AgentTarget[]; justMe: boolean }
const keyOf = (agent: AgentTarget): string => `${agent.ownerAccountId}/${agent.agentId}`
export const canJoin = (choice: JoinChoice): boolean => choice.justMe || choice.agents.length > 0

interface CardProps {
  preview: JoinPreviewView
  choice: JoinChoice
  busy: boolean
  error: string | null
  onChoice(choice: JoinChoice): void
  onAccept(): void
  onDecline(): void
  onClose(): void
}

/**
 * Clean Chinese Team Card confirmation: shows the team name, who is already in,
 * optional own-Agent selection (defaults to Just me), and folds detailed rules + fingerprint.
 */
export function JoinConsentCard({ preview, choice, busy, error, onChoice, onAccept, onDecline, onClose }: CardProps) {
  const engine: JoinEngineChoice | undefined = preview.engines.find((item) => item.botId === choice.botId)
  const g = preview.group
  const toggle = (agent: AgentTarget, on: boolean): void => {
    const others = choice.agents.filter((item) => keyOf(item) !== keyOf(agent))
    const nextAgents = on ? [...others, agent] : others
    onChoice({ ...choice, justMe: nextAgents.length === 0, agents: nextAgents })
  }
  const hasAgents = (engine?.myAgents ?? []).length > 0
  return (
    <Modal title={`加入「${g.name}」`} busy={busy} onClose={onClose}>
      <div className="join-card">
        <p><strong>{preview.invitedBy.name}</strong> 邀请你加入团队。</p>
        {preview.note !== null && <p className="muted">“{preview.note}”</p>}
        <h3 className="card-title">当前成员</h3>
        {preview.people.length === 0 ? <p className="muted">{g.peopleCount} 位成员 · {g.agentCount} 个 Agent</p> : (
          <ul className="member-list join-people">
            {preview.people.map((person) => (
              <li key={person.handle} className="member-row">
                <span className="member-name"><strong>{person.name}</strong>{person.role === "admin" && <> <span className="chip">管理员</span></>}
                  <span className="muted">{person.agents.length === 0 ? "" : ` — ${person.agents.map((agent) => agent.name).join("、")}`}</span></span>
              </li>
            ))}
          </ul>
        )}
        {preview.alreadyMember && <p className="note warn" role="alert">你已经在这个团队里了。</p>}
        {preview.engines.length > 1 && (
          <label className="field">
            <span>加入设备</span>
            <select aria-label="加入设备" value={choice.botId} disabled={busy} onChange={(event) => onChoice({ botId: event.target.value, agents: [], justMe: true })}>
              {preview.engines.map((item) => <option key={item.botId} value={item.botId}>{item.name}</option>)}
            </select>
          </label>
        )}
        {hasAgents && (
          <fieldset className="choice-group" disabled={busy}>
            <legend className="card-title">带自己的 Agent 一起加入（可选）</legend>
            {(engine?.myAgents ?? []).map((item) => (
              <label key={keyOf(item.agent)} className="choice">
                <input type="checkbox" checked={choice.agents.some((agent) => keyOf(agent) === keyOf(item.agent))} onChange={(event) => toggle(item.agent, event.target.checked)} />
                <span><strong>{item.name}</strong>{item.a2a === true && <> <A2aChip /><span className="muted group-a2a-line"> — {A2A_LINE}</span></>}</span>
              </label>
            ))}
            <label className="choice">
              <input type="checkbox" checked={choice.justMe} onChange={(event) => onChoice({ ...choice, justMe: event.target.checked, agents: event.target.checked ? [] : choice.agents })} />
              <span><strong>仅自己加入</strong><span className="muted"> — 以后随时可在成员里添加 Agent</span></span>
            </label>
          </fieldset>
        )}
        <details className="transfer-details">
          <summary>群聊规则与设备指纹（可选）</summary>
          <ul className="join-terms">
            <li><strong>回复方式：</strong>{ROUTING_WORDS[g.routing] ?? ROUTING_LABELS.mention_only.sentence}</li>
            <li><strong>记忆策略：</strong>{g.memory === "stays_here" ? "群内对话仅留在本群，不会写入 Agent 长期记忆" : "Agent 可学习本群内容（可随时关闭或遗忘）"}</li>
            <li><strong>文件限制：</strong>单个上限 {sizeWords(g.files.maxFileBytes)}，总计 {sizeWords(g.files.quotaBytes)}，{RETENTION[g.files.retention] ?? g.files.retention}</li>
            <li><strong>历史消息：</strong>{g.history === "all" ? "加入后可见全部历史消息" : "仅可见加入后的新消息"}</li>
            <li><strong>邀请人设备指纹：</strong><code>{preview.invitedBy.fingerprint}</code></li>
          </ul>
          <p className="muted">你的 Agent 仍使用你自己的模型和工具，仅在被 @ 时执行。</p>
        </details>
        {error !== null && <p className="note warn" role="alert">{error}</p>}
        <div className="choices">
          <button type="button" className="primary" disabled={busy || preview.alreadyMember || !canJoin(choice)} onClick={onAccept}>加入团队</button>
          <button type="button" disabled={busy} onClick={onClose}>取消</button>
          <button type="button" className="quiet" disabled={busy} onClick={onDecline}>拒绝邀请</button>
        </div>
      </div>
    </Modal>
  )
}

interface Props { onJoined(botId: string, groupId: string): void; onClose(): void }

/** "Join with an invitation…": the code is read by the main process from the clipboard on a press (or typed), the card is read from the home, and nothing is joined until Accept. */
export function JoinGroupDialog({ onJoined, onClose }: Props) {
  const [code, setCode] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [preview, setPreview] = useState<JoinPreviewView | null>(null)
  const [choice, setChoice] = useState<JoinChoice>({ botId: "", agents: [], justMe: true })
  const allowPrivate = true

  const read = async (source: { mode: "clipboard" } | { mode: "text"; code: string }): Promise<void> => {
    setBusy(true); setError(null)
    const result = await window.flybots.previewGroupInvitation({ source, ...(allowPrivate ? { allowPrivate: true } : {}) })
    setBusy(false)
    if (!result.ok) { setError(engineWords(result.error.message)); return }
    if (result.value.status === "empty") { setError(result.value.reason); return }
    setPreview(result.value.preview)
    setChoice({ botId: result.value.preview.botId, agents: [], justMe: true })
  }
  const accept = async (): Promise<void> => {
    if (preview === null) return
    setBusy(true); setError(null)
    const result = await window.flybots.acceptGroupInvitation({ handle: preview.handle, botId: choice.botId, agents: choice.agents, asHumanOnly: choice.justMe })
    setBusy(false)
    if (!result.ok) { setError(engineWords(result.error.message)); return }
    onJoined(result.value.botId, result.value.groupId)
  }
  const decline = async (): Promise<void> => {
    if (preview === null) return
    setBusy(true)
    const result = await window.flybots.declineGroupInvitation(preview.handle)
    setBusy(false)
    if (!result.ok) setError(engineWords(result.error.message)); else onClose()
  }
  if (preview !== null) {
    return <JoinConsentCard preview={preview} choice={choice} busy={busy} error={error} onChoice={setChoice} onAccept={() => { void accept() }} onDecline={() => { void decline() }} onClose={onClose} />
  }
  return (
    <Modal title="加入团队" busy={busy} onClose={onClose}>
      <p className="muted">粘贴团队名片（<code>vxgi1_…</code>）或从剪贴板读取，确认后即可直接进入同一个团队群聊。</p>
      <div className="choices">
        <button type="button" className="primary" disabled={busy} onClick={() => { void read({ mode: "clipboard" }) }}>从剪贴板读取</button>
      </div>
      <label className="field">
        <span>或粘贴团队名片</span>
        <input autoFocus value={code} placeholder="vxgi1_…" spellCheck={false} autoComplete="off" disabled={busy} onChange={(event) => setCode(event.target.value)}
          onKeyDown={(event) => { if (event.key === "Enter" && !event.nativeEvent.isComposing && code.trim() !== "") void read({ mode: "text", code }) }} />
      </label>
      {error !== null && <p className="note warn" role="alert">{error}</p>}
      <div className="choices">
        <button type="button" disabled={busy || code.trim() === ""} onClick={() => { void read({ mode: "text", code }) }}>查看团队</button>
        <button type="button" disabled={busy} onClick={onClose}>取消</button>
      </div>
    </Modal>
  )
}
