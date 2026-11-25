import { useLayoutEffect, useRef, useState } from "react"
import { builtinAgentIcon } from "../../shared/agent-icons.ts"
import { GROUP_LIMITS } from "../../shared/groups.ts"
import type { AgentTarget } from "../../shared/ipc.ts"
import { applyMention, mentionCandidates, mentionQuery, mentionsIn, pickerStep, type AgentMember } from "../state/mentions.ts"
import { shouldSend } from "../state/composer.ts"
import { AgentAvatar } from "./AgentAvatar.tsx"

interface Props {
  members: AgentMember[]
  iconSeedOf(agent: AgentTarget): string
  iconOf?(agent: AgentTarget): string | undefined
  enabled: boolean
  /** Why it cannot send, or what to know before sending. */
  reason: string | null
  groupName: string
  onSend(text: string, mentions: AgentTarget[]): Promise<boolean>
}

/** The mention list: one option per matching Agent, the highlighted one marked. Pure markup (the keyboard is in the composer). */
export function MentionList({ candidates, index, onPick, iconOf }: { candidates: readonly AgentMember[]; index: number; onPick(member: AgentMember): void; iconOf(agent: AgentTarget): ReturnType<typeof builtinAgentIcon> }) {
  return (
    <ul id="mention-list" className="mention-list" role="listbox" aria-label="Agents to mention">
      {candidates.map((member, i) => (
        <li key={`${member.agent.ownerAccountId}/${member.agent.agentId}`} role="option" aria-selected={i === index} className={i === index ? "active" : ""}
          onMouseDown={(event) => { event.preventDefault(); onPick(member) }}>
          <AgentAvatar icon={iconOf(member.agent)} /><span>{member.handle}</span>
        </li>
      ))}
    </ul>
  )
}

/**
 * The group's composer: Enter sends, Shift+Enter is a new line, and typing `@` offers the group's Agents (arrows move, Enter or Tab take one,
 * Escape closes). Nothing is taken while an input method composes: the built-in one swallows its own keys before this sees them, and a
 * system one reports `isComposing` (or keyCode 229).
 */
export function GroupComposer({ members, iconSeedOf, iconOf, enabled, reason, groupName, onSend }: Props) {
  const [text, setText] = useState("")
  const [caret, setCaret] = useState(0)
  const [index, setIndex] = useState(0)
  const [dismissedAt, setDismissedAt] = useState<number | null>(null)
  const [sending, setSending] = useState(false)
  const composing = useRef(false)
  const inFlight = useRef(false)
  const area = useRef<HTMLTextAreaElement>(null)
  const wantCaret = useRef<number | null>(null)

  const query = composing.current ? null : mentionQuery(text, caret)
  const candidates = query === null || query.start === dismissedAt ? [] : mentionCandidates(members, query.query)
  const open = enabled && candidates.length > 0
  const active = Math.min(index, Math.max(0, candidates.length - 1))
  const iconFor = (agent: AgentTarget) => builtinAgentIcon(iconOf?.(agent), iconSeedOf(agent))

  useLayoutEffect(() => {
    if (wantCaret.current === null || area.current === null) return
    area.current.setSelectionRange(wantCaret.current, wantCaret.current)
    wantCaret.current = null
  })

  const follow = (element: HTMLTextAreaElement): void => { setCaret(element.selectionStart); setIndex(0) }
  const accept = (member: AgentMember): void => {
    if (query === null) return
    const applied = applyMention(text, caret, query.start, member)
    setText(applied.text); setCaret(applied.caret); setIndex(0); setDismissedAt(null)
    wantCaret.current = applied.caret
    area.current?.focus()
  }
  const send = async (): Promise<void> => {
    const value = text.trim()
    if (value === "" || !enabled || inFlight.current) return
    inFlight.current = true
    setSending(true)
    try {
      if (await onSend(value, mentionsIn(value, members))) { setText((current) => (current.startsWith(text) ? current.slice(text.length) : current)); setCaret(0) }
    } finally { inFlight.current = false; setSending(false) }
  }

  return (
    <div className="composer group-composer" data-ime-anchor="">
      {reason !== null && <p className={enabled ? "note" : "note warn"} role={enabled ? "status" : "alert"}>{reason}</p>}
      {open && <MentionList candidates={candidates} index={active} iconOf={iconFor} onPick={accept} />}
      <div className="composer-row">
        <textarea ref={area} rows={2} value={text} disabled={!enabled} aria-label="Message" maxLength={GROUP_LIMITS.message}
          aria-autocomplete="list" aria-expanded={open} aria-controls={open ? "mention-list" : undefined}
          placeholder={members.length === 0 ? `Message ${groupName}` : `Message ${groupName} — @ to mention an Agent`}
          onChange={(event) => { setText(event.target.value); setDismissedAt(null); follow(event.target) }}
          onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
          onClick={(event) => follow(event.currentTarget)}
          onKeyUp={(event) => { if (event.key.startsWith("Arrow") && !open) follow(event.currentTarget) }}
          onCompositionStart={() => { composing.current = true }}
          onCompositionEnd={(event) => { composing.current = false; follow(event.currentTarget) }}
          onKeyDown={(event) => {
            const key = { key: event.key, shiftKey: event.shiftKey, isComposing: event.nativeEvent.isComposing, keyCode: event.keyCode }
            if (open) {
              const step = pickerStep(key, active, candidates.length)
              if (step.kind === "move") { event.preventDefault(); setIndex(step.index); return }
              if (step.kind === "accept") { event.preventDefault(); accept(candidates[active]!); return }
              if (step.kind === "close") { event.preventDefault(); setDismissedAt(query?.start ?? null); return }
            }
            if (shouldSend(key, text, enabled)) { event.preventDefault(); void send() }
          }} />
        <button className="primary" disabled={!enabled || sending || text.trim() === ""} onClick={() => void send()}>Send</button>
      </div>
    </div>
  )
}
