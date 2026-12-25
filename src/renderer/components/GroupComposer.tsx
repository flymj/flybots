import { useLayoutEffect, useRef, useState } from "react"
import { builtinAgentIcon } from "../../shared/agent-icons.ts"
import { GROUP_LIMITS } from "../../shared/groups.ts"
import type { AgentTarget } from "../../shared/ipc.ts"
import { EVERYONE_ROW, applyEveryone, applyMention, mentionOptions, mentionQuery, mentionsIn, pickerStep, type AgentMember, type MentionOption } from "../state/mentions.ts"
import { Icon } from "../../shared/Icon.tsx"
import type { ComposerDraft } from "../state/composer-drafts.ts"
import { useComposer, useQuoteFocus } from "../hooks/use-composer.ts"
import { withQuote } from "../state/quote.ts"
import { QuoteChip } from "./MessageActions.tsx"
import { shouldSend } from "../state/composer.ts"
import type { StagedView } from "../../shared/attachments.ts"
import type { Staging } from "../hooks/use-staging.ts"
import { StagedChips } from "./Attachments.tsx"
import { AgentAvatar } from "./AgentAvatar.tsx"

interface Props {
  draft?: ComposerDraft | undefined
  members: AgentMember[]
  iconSeedOf(agent: AgentTarget): string
  iconOf?(agent: AgentTarget): string | undefined
  enabled: boolean
  /** Why it cannot send, or what to know before sending. */
  reason: string | null
  groupName: string
  onSend(text: string, mentions: AgentTarget[], files: StagedView[]): Promise<boolean>
  /** The words that address every Agent here (`@all`): empty where the engine has no such thing, so nothing offers it and typing it is plain text. */
  everyone?: readonly string[]
  /** The group is in free conversation: Agents may answer by themselves (said in the placeholder). */
  freeConversation?: boolean
  /** Files waiting to be sent. Absent: this group takes none (an engine without group files; `attachReason` says why). */
  staging?: Staging
  attachReason?: string | null
}

/** The mention list: one option per matching Agent, the highlighted one marked. Pure markup (the keyboard is in the composer). */
export function MentionList({ candidates, index, onPick, iconOf }: { candidates: readonly (MentionOption | AgentMember)[]; index: number; onPick(option: MentionOption): void; iconOf(agent: AgentTarget): ReturnType<typeof builtinAgentIcon> }) {
  // A bare Agent is a plain row (the list of Agents the picker offered before `@all` existed).
  const options = candidates.map((candidate): MentionOption => ("member" in candidate || candidate.kind === "all" ? candidate : { kind: "agent", member: candidate }) as MentionOption)
  const list = useRef<HTMLUListElement>(null)
  useLayoutEffect(() => {
    list.current?.children[index]?.scrollIntoView({ block: "nearest" })
  }, [index])
  return (
    <ul ref={list} id="mention-list" className="mention-list" role="listbox" aria-label="可以 @ 的 Agent">
      {options.map((option, i) => option.kind === "all" ? (
        <li key="everyone" id={`mention-option-${i}`} role="option" aria-selected={i === index} className={`mention-everyone${i === index ? " active" : ""}`} data-everyone={option.word}
          onMouseDown={(event) => { event.preventDefault(); onPick(option) }}>
          <span className="group-glyph" aria-hidden="true">@</span><span><strong>{option.word}</strong>: {EVERYONE_ROW}</span>
        </li>
      ) : (
        <li key={`${option.member.agent.ownerAccountId}/${option.member.agent.agentId}`} id={`mention-option-${i}`} role="option" aria-selected={i === index} className={i === index ? "active" : ""}
          onMouseDown={(event) => { event.preventDefault(); onPick(option) }}>
          <AgentAvatar icon={iconOf(option.member.agent)} /><span>{option.member.handle}{option.member.mine === false && !option.member.handle.includes(option.member.ownerName ?? "") && <span className="muted"> · {option.member.ownerName}</span>}</span>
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
export function GroupComposer({ draft, members, iconSeedOf, iconOf, enabled, reason, groupName, onSend, staging, attachReason = null, everyone = [], freeConversation = false }: Props) {
  const { text, setText, quote, setQuote, send, sending, canSend, hasFiles, problem } = useComposer(draft, enabled, staging,
    (value, files) => onSend(value, mentionsIn(value, members), files))
  const [caret, setCaret] = useState(0)
  const [index, setIndex] = useState(0)
  const [dismissedAt, setDismissedAt] = useState<number | null>(null)
  const composing = useRef(false)
  const area = useRef<HTMLTextAreaElement>(null)
  useQuoteFocus(quote, area)
  const wantCaret = useRef<number | null>(null)

  const query = composing.current ? null : mentionQuery(text, caret)
  const candidates = query === null || query.start === dismissedAt ? [] : mentionOptions(members, query.query, everyone)
  const open = enabled && candidates.length > 0
  const active = Math.min(index, Math.max(0, candidates.length - 1))
  const iconFor = (agent: AgentTarget) => builtinAgentIcon(iconOf?.(agent), iconSeedOf(agent))

  useLayoutEffect(() => {
    if (wantCaret.current === null || area.current === null) return
    area.current.setSelectionRange(wantCaret.current, wantCaret.current)
    wantCaret.current = null
  })

  const follow = (element: HTMLTextAreaElement): void => { setCaret(element.selectionStart); setIndex(0) }
  const accept = (option: MentionOption): void => {
    if (query === null) return
    const applied = option.kind === "all" ? applyEveryone(text, caret, query.start, option.word) : applyMention(text, caret, query.start, option.member)
    setText(applied.text); setCaret(applied.caret); setIndex(0); setDismissedAt(null)
    wantCaret.current = applied.caret
    area.current?.focus()
  }
  return (
    <div className="composer group-composer" data-ime-anchor="">
      {reason !== null && <p className={enabled ? "note" : "note warn"} role={enabled ? "status" : "alert"}>{reason}</p>}
      {open && <MentionList candidates={candidates} index={active} iconOf={iconFor} onPick={accept} />}
      {problem !== null && <p className="note warn" role="alert">{problem}</p>}
      {staging?.busy && <p className="note" role="status">Preparing attachments…</p>}
      {staging !== undefined && staging.problems.length > 0 && (
        <div className="note warn attach-problems" role="alert">{staging.problems.map((problem) => <p key={problem}>{problem}</p>)}<button type="button" className="quiet" onClick={staging.dismissProblems}>Dismiss</button></div>
      )}
      {staging === undefined && attachReason !== null && <p className="note attach-reason">{attachReason}</p>}
      {staging !== undefined && <StagedChips staged={staging.staged} progress={staging.progress} locked={sending} privacy onRemove={staging.remove} onPrivate={staging.setPrivate} />}
      {quote !== null && <QuoteChip quote={quote} disabled={sending} onRemove={() => setQuote(null)} />}
      <div className="composer-row">
        {staging !== undefined && <button type="button" className="attach-button" aria-label="Attach files" title="Attach files (or drop them here, or paste a picture)" disabled={!enabled || sending || staging.busy} onClick={() => void staging.choose()}>
          <Icon name="paperclip" size={18} />
        </button>}
        <textarea ref={area} rows={2} value={text} disabled={!enabled} aria-label="Message" aria-description="Enter to send, Shift+Enter for a new line" maxLength={GROUP_LIMITS.message - (quote === null ? 0 : withQuote(quote, "").length + 2)}
          aria-autocomplete="list" aria-activedescendant={open ? `mention-option-${active}` : undefined} aria-expanded={open} aria-controls={open ? "mention-list" : undefined}
          placeholder={members.length === 0 ? `发消息给 ${groupName}` : `发消息给 ${groupName}，@ 可以点名 Agent${everyone.length > 0 ? "，@all 点名所有 Agent" : ""}${freeConversation ? "。Agent 也可能自己回答" : ""}`}
          onChange={(event) => { setText(event.target.value); setDismissedAt(null); follow(event.target) }}
          onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
          onPaste={(event) => {
            // A picture on the clipboard is read by the main process when asked (the page never sees its bytes); text pastes as it always did.
            if (staging === undefined || !enabled) return
            if (Array.from(event.clipboardData.items).some((item) => item.kind === "file" && item.type.startsWith("image/"))) { event.preventDefault(); void staging.paste() }
          }}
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
            if (shouldSend(key, text, enabled, hasFiles)) { event.preventDefault(); if (!event.repeat) void send() }
          }} />
        <button type="button" className="primary" disabled={!canSend} aria-keyshortcuts="Enter" title="Enter to send, Shift+Enter for a new line"
          onMouseDown={(event) => event.preventDefault()} onClick={() => void send()}>发送</button>
      </div>
    </div>
  )
}
