import type { MouseEvent, PointerEvent, ReactNode } from "react"
// The conversation workspace: user bubbles, quiet agent text, collapsible
// execution steps, inline allow/deny approvals and a persistent composer.
// Every visible state comes from the projection or a real load/action failure —
// nothing here seeds a success. A running turn accepts a draft but never sends.
// An imported A2A peer reuses the same timeline: committed bodies, a question
// card for INPUT_REQUIRED (answered, never approved), and an actionable banner
// when the connection itself is invalid or unreachable.
import { memo, useCallback, useContext, useLayoutEffect, useMemo, useRef, useState } from "react"
import { Icon } from "../shared/Icon.tsx"
import { formatBytes, shownFiles } from "../shared/attachments.ts"
import { useTimeline } from "../shared/use-timeline.ts"
import { PeerActions } from "./A2aConnection.tsx"
import { ACCOUNT_TURNS, type AccountAsk } from "./account-runs.ts"
import { peerKind, type A2aBot } from "./a2a-model.ts"
import type { RunArtifact } from "../../vendor/voxloom-agent-client/src/types.ts"
import type { ConversationEntry } from "./useQcaWorkspace.ts"
import type { QcaBot, QcaMessage, QcaStep, QcaTool } from "./model.ts"
import { BotTile, outcomeDotClass, outcomeLabel } from "./BotList.tsx"
import { canRespond, canSend, latestSessionOf, relativeTime, rowBusy, type QcaLayout, type WorkspaceApi } from "./useQcaWorkspace.ts"

import { ComposerTools, type ComposerDictation } from "./ComposerTools.tsx"
import { QcaVoiceBar } from "./QcaVoiceBar.tsx"
import { useQcaVoice } from "./use-qca-voice.ts"
import { qcaMarkOf, qcaRecapOf, qcaVoiceReply } from "./voice-bridge.ts"
import { VOICE_WAIT_MESSAGE, VOICE_WAIT_MS } from "../shared/voice-call-state.ts"
import type { VoiceClient } from "./voice-client.ts"
import type { QcaGateway } from "./gateway.ts"
import { renderMarkdown } from "../renderer/state/markdown.ts"
import { useMath } from "../renderer/components/math.ts"
import { selectA2aMonologueStages } from "../../vendor/voxloom-agent-client/src/narration.ts"
import { processSummary, stepCount } from "../shared/process-summary.ts"
import { ReaderAway, useFold } from "../shared/use-fold.ts"

import { MobileMarkdown, MessageImages } from "./MessageImages.tsx"
import { MessageCopyButton } from "./MessageCopy.tsx"

function AnswerMarkdown({ text }: { text: string }) {
  const html = useMemo(() => renderMarkdown(text), [text])
  const root = useRef<HTMLDivElement>(null)
  useMath(root, html)
  return <div ref={root} className="qca-markdown" dangerouslySetInnerHTML={{ __html: html }} onClick={event => {
    const anchor = (event.target as Element).closest("a")
    if (!anchor) return
    if (!/^https?:\/\//i.test(anchor.getAttribute("href") ?? "")) {
      event.preventDefault()
      return
    }
    anchor.target = "_blank"
    anchor.rel = "noopener noreferrer"
  }} />
}

const INPUT_PREVIEW_MAX = 2000

function ToolText({ text, label }: { text: string; label: "input" | "result" | "details" }) {
  const [expanded, setExpanded] = useState(false)
  if (text.length <= INPUT_PREVIEW_MAX) return <pre>{text}</pre>
  return <>
    <pre>{expanded ? text : `${text.slice(0, INPUT_PREVIEW_MAX)}…`}</pre>
    <button type="button" className="tool-expand" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
      {expanded ? "Show less" : `Show full ${label} (${text.length.toLocaleString()} characters)`}
    </button>
  </>
}

function toolKindLabel(tool: QcaTool): string {
  if (tool.kind === "mcp") return tool.server ? `MCP · ${tool.server}` : "MCP tool"
  if (tool.kind === "custom") return "Custom tool"
  return "Built-in tool"
}

// Finished steps are stable throughout subsequent deltas. Avoid formatting
// every earlier tool payload each time the current answer grows.
const StepDetails = memo(function StepDetails({ step }: { step: QcaStep }) {
  const tool = step.tool
  return (
    <details className={`step state-${tool.status}`}>
      <summary>
        <span className="step-chevron" aria-hidden="true">▸</span>
        <span className="step-name">{tool.name || "tool"}</span>
        <span className="step-state">{tool.status}</span>
      </summary>
      <div className="step-body">
        <span className="step-label">{toolKindLabel(tool)} · input</span>
        <ToolText label="input" text={JSON.stringify(tool.input, null, 2) ?? ""} />
        {tool.result !== undefined && (
          <>
            <span className="step-label">result</span>
            <ToolText label="result" text={tool.result} />
          </>
        )}
      </div>
    </details>
  )
})

function ApprovalCard({ tool, busy, disabled, onDecide }: { tool: QcaTool; busy: boolean; disabled: boolean; onDecide: (decision: "allow" | "deny") => void }) {
  // A custom tool is blocked by definition: it needs a client integration
  // Flybots does not have. No Allow/Deny is offered — a confirmation here
  // would pretend to resolve something this client cannot run.
  const blocked = tool.status === "blocked" || tool.kind === "custom"
  const name = tool.name || "this tool"
  return (
    <div className={`approval${blocked ? " blocked" : ""}`} role="group" aria-label={blocked ? `Blocked tool ${name}` : `Approval for ${name}`}>
      <div className="approval-head">
        <span className={blocked ? "qdot warn" : "qdot waiting"} aria-hidden="true" />
        <span className="approval-title">{blocked ? `${name} needs another client` : `Allow ${name} to run?`}</span>
        <span className="approval-kind">{toolKindLabel(tool)}</span>
      </div>
      <ToolText label="input" text={JSON.stringify(tool.input, null, 2) ?? ""} />
      {blocked
        ? <p className="approval-note">This step must be handled in a client that supports the “{name}” tool. Flybots does not provide that integration, so nothing can run or be resolved here.</p>
        : (
          <>
            <p className="approval-note">The bot is waiting for your decision before it continues.</p>
            <div className="approval-actions">
              <button type="button" className="qbtn accent" disabled={disabled} onClick={() => onDecide("allow")}>{busy ? "Sending…" : "Allow"}</button>
              <button type="button" className="qbtn" disabled={disabled} onClick={() => onDecide("deny")}>{busy ? "Sending…" : "Deny"}</button>
            </div>
          </>
        )}
    </div>
  )
}

// Touch must submit before WebKit can dismiss the keyboard and move the button.
// A tap may still generate a click. Only the first event should deliver the
// message, even if a fast failure has already re-enabled the button.
export function useSubmitPress(submit: () => void) {
  const submittedOnTouch = useRef(false)
  const lastTouchSubmitAt = useRef(0)
  return {
    onPointerDown(event: PointerEvent<HTMLButtonElement>) {
      if (!event.isPrimary || event.button !== 0) return
      submittedOnTouch.current = event.pointerType === "touch"
      if (submittedOnTouch.current) {
        lastTouchSubmitAt.current = Date.now()
        event.preventDefault()
        submit()
      }
    },
    onPointerCancel() {
      submittedOnTouch.current = false
    },
    onClick(event: MouseEvent<HTMLButtonElement>) {
      const recentTouch = submittedOnTouch.current && Date.now() - lastTouchSubmitAt.current <= 500
      if (!submittedOnTouch.current || (event.detail === 0 && !recentTouch)) submit()
      submittedOnTouch.current = false
    },
  }
}

// WebKit sometimes clears isComposing before the Return that confirms a CJK
// candidate. That event still carries the IME key code. A phone's Return
// inserts a newline. A hardware keyboard can send with Command/Ctrl + Return.
export function submitsMessage(event: Pick<KeyboardEvent, "key" | "keyCode" | "isComposing" | "shiftKey" | "altKey" | "metaKey" | "ctrlKey" | "repeat">, multiline: boolean): boolean {
  if (event.key !== "Enter" || event.isComposing || event.keyCode === 229 || event.repeat || event.shiftKey || event.altKey) return false
  return !multiline || event.metaKey || event.ctrlKey
}

/** The A2A INPUT_REQUIRED card: the peer's question, answered in plain text. No Allow/Deny — A2A has no approvals. */
/** One decision that an account's agent waits for. The desktop shows the same one: whoever answers first decides. */
function AccountAskCard({ ask, busy, disabled, onDecide }: { ask: AccountAsk; busy: boolean; disabled: boolean; onDecide: (decision: "approve" | "reject") => void }) {
  return (
    <div className="approval" role="group" aria-label={ask.title}>
      <div className="approval-head">
        <span className="qdot waiting" aria-hidden="true" />
        <span className="approval-title">{ask.title}</span>
      </div>
      {ask.lines.length > 0 && <ToolText label="details" text={ask.lines.join("\n")} />}
      <p className="approval-note">{ask.elsewhere ?? "Nothing happens until you decide."}</p>
      <div className="approval-actions">
        {ask.elsewhere === undefined && <button type="button" className="qbtn accent" disabled={disabled} onClick={() => onDecide("approve")}>{busy ? "Sending…" : "Approve"}</button>}
        <button type="button" className="qbtn" disabled={disabled} onClick={() => onDecide("reject")}>{busy ? "Sending…" : "Reject"}</button>
      </div>
    </div>
  )
}

function A2aQuestionCard({ kind, question, answer, busy, disabled, onEdit, onAnswer }: {
  kind: string
  question: string
  answer: string
  busy: boolean
  disabled: boolean
  onEdit: (text: string) => void
  onAnswer: () => void
}) {
  const ready = answer.trim() !== "" && !disabled
  // A successful reply removes this card. Keep the text for a failed retry.
  const submit = () => { if (ready) onAnswer() }
  const press = useSubmitPress(submit)
  return (
    <div className="approval" role="group" aria-label="Question from the agent">
      <div className="approval-head">
        <span className="qdot waiting" aria-hidden="true" />
        <span className="approval-title">The agent asks</span>
        <span className="approval-kind">{kind}</span>
      </div>
      <pre>{question}</pre>
      <p className="approval-note">Answer to let the agent continue.</p>
      <div className="approval-actions">
        <input
          type="text" aria-label="Answer" placeholder="Your answer" value={answer} disabled={disabled}
          onChange={event => onEdit(event.target.value)}
          onKeyDown={event => { if (submitsMessage(event.nativeEvent, false)) { event.preventDefault(); submit() } }}
        />
        <button
          type="button" className="qbtn accent" disabled={!ready}
          {...press}
        >
          {busy ? "Sending…" : "Send answer"}
        </button>
      </div>
    </div>
  )
}

type TimelineItem = { kind: "message"; at: number; message: QcaMessage } | { kind: "step"; at: number; step: QcaStep } | { kind: "stage"; at: number; id: string; text: string }
type TurnActivity = { id: string; prompt?: QcaMessage; activity: TimelineItem[] }

function timelineTurns(items: readonly TimelineItem[]): TurnActivity[] {
  const turns: TurnActivity[] = []
  let turn: TurnActivity | undefined
  for (const item of items) {
    if (item.kind === "message" && item.message.role === "user") {
      turn = { id: item.message.id, prompt: item.message, activity: [] }
      turns.push(turn)
    } else {
      if (!turn) {
        turn = { id: item.kind === "message" ? item.message.id : item.kind === "step" ? item.step.eventId : item.id, activity: [] }
        turns.push(turn)
      }
      turn.activity.push(item)
    }
  }
  return turns
}

const AgentMessage = memo(function AgentMessage({ message }: { message: QcaMessage }) {
  const Markdown = useContext(MobileMarkdown) ?? AnswerMarkdown
  return <div className="msg agent"><div className="bubble-agent"><Markdown text={message.text} /><MessageImages images={message.images} label="Agent image" />{message.streaming && <span className="caret" aria-hidden="true" />}</div>{!message.streaming && <MessageCopyButton text={message.text} />}</div>
})

/** The files one side sent in a turn: small chips side by side, and one ZIP of them all when there are several. */
function A2aFiles({ files, botId, runId, show, saveAll }: {
  files: readonly RunArtifact[]; botId: string; runId: string; show: WorkspaceApi["a2aShowFile"]; saveAll: WorkspaceApi["a2aSaveFiles"]
}) {
  /** The revision being worked on, or "all". */
  const [busy, setBusy] = useState<string>()
  const [error, setError] = useState("")
  const [open, setOpen] = useState(false)
  const run = async (key: string, call: () => Promise<void>) => {
    if (busy !== undefined) return
    setBusy(key)
    setError("")
    try {
      await call()
    } catch (cause) {
      setError(cause instanceof Error && cause.message ? cause.message : "Could not open the attachment. Try again.")
    } finally {
      setBusy(undefined)
    }
  }
  const held = files.filter(file => file.source?.unavailable !== true)
  const shown = open ? files.length : shownFiles(files.length)
  return <div className="a2a-files">
    {files.slice(0, shown).map(file => {
      const image = /^image\//i.test(file.mediaType)
      const act = (action: "preview" | "save") => run(file.revisionId, () => show!({ botId, runId, revisionId: file.revisionId, name: file.name, action }))
      const usable = show !== undefined && file.source?.unavailable !== true
      return <div key={file.revisionId} className="a2a-file" aria-busy={busy === file.revisionId}>
        <Icon name={image ? "image" : "file"} size={16} /><bdi title={file.name}>{file.name}</bdi>
        {usable ? <>
          <small>{formatBytes(file.sizeBytes)}</small>
          {image && <button type="button" title="Preview" aria-label={`Preview ${file.name}`} disabled={busy !== undefined} onClick={() => act("preview")}><Icon name="zoom-in" size={16} /></button>}
          <button type="button" title="Save" aria-label={`Save ${file.name}`} disabled={busy !== undefined} onClick={() => act("save")}><Icon name="download" size={16} /></button>
        </> : show && <small>Unavailable</small>}
      </div>
    })}
    {(shown < files.length || open) && <button type="button" className="a2a-files-button" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "Show fewer" : `+${files.length - shown} more`}</button>}
    {saveAll && held.length > 1 && <button type="button" className="a2a-files-button" title="Save all of them as one ZIP file" disabled={busy !== undefined}
      onClick={() => run("all", () => saveAll({ botId, runId, files: held.map(({ revisionId, name }) => ({ revisionId, name })) }))}>
      <Icon name="download" size={16} />{busy === "all" ? "Saving ZIP…" : `Save all ${held.length} (ZIP)`}
    </button>}
    {!show ? <small className="a2a-files-note">Open this conversation on a device that supports attachments.</small>
      : held.length < files.length && <small className="a2a-files-note">Some attachments are unavailable. Request a new copy.</small>}
    {error && <small className="a2a-files-note" role="alert">{error}</small>}
  </div>
}

const FILE_WRITERS = /^(?:write|edit|write_file|edit_file)$/iu

/** Files a turn's tools certainly changed: successful writes that name their path. */
function changedFiles(tools: readonly QcaTool[]): number {
  return new Set(tools.flatMap(tool => {
    const path = tool.input.file_path ?? tool.input.path
    return tool.status === "done" && FILE_WRITERS.test(tool.name) && typeof path === "string" && path !== "" ? [path] : []
  })).size
}

/** Failures nothing made good later, and tools no one here can run: shown even while the process is folded. */
function attentionSteps(steps: readonly QcaStep[]): ReadonlySet<string> {
  const ids = new Set<string>()
  const succeeded = new Set<string>()
  for (const { eventId, tool } of [...steps].reverse()) {
    if (tool.status === "done") succeeded.add(tool.name)
    else if (tool.status === "blocked" || tool.status === "waiting" || (tool.status === "failed" && !succeeded.has(tool.name))) ids.add(eventId)
  }
  return ids
}

type ProcessItem = { kind: "prose"; key: string; message: QcaMessage } | { kind: "step"; key: string; step: QcaStep }

const TurnTimeline = memo(function TurnTimeline({ turn, live, complete, endAt, pending, confirming, disabled, onDecide, botName, botId, files, show, saveAll }: {
  botName: string
  botId: string
  files: NonNullable<ConversationEntry["a2aFiles"]>[string] | undefined
  show: WorkspaceApi["a2aShowFile"]
  saveAll: WorkspaceApi["a2aSaveFiles"]
  turn: TurnActivity
  /** The turn is working now. */
  live: boolean
  /** It is known to have completed, and when (if that was seen). */
  complete: boolean
  endAt: number | undefined
  pending: QcaTool | undefined
  confirming: string | undefined
  disabled: boolean
  onDecide: (toolUseId: string, decision: "allow" | "deny") => void
}) {
  const { activity, prompt } = turn
  const hasTools = activity.some(item => item.kind === "step")
  const Markdown = useContext(MobileMarkdown) ?? AnswerMarkdown
  // Generic stage markers ("Started", "Running tools") are only ever said on the live line, never kept as history.
  const stages = selectA2aMonologueStages(activity.flatMap(item => item.kind === "stage" && !item.id.includes(":stage:") ? [item] : []), 200)
  const last = activity.at(-1)
  const reply = hasTools && last?.kind === "message" ? last.message : undefined
  const answers = hasTools ? (reply ? [reply] : []) : activity.flatMap(item => item.kind === "message" ? [item.message] : [])
  const approval = pending && activity.some(item => item.kind === "step" && item.step.tool.toolUseId === pending.toolUseId) ? pending : undefined
  const process: ProcessItem[] = activity.flatMap((item): ProcessItem[] => {
    if (item.kind === "step") return item.step.tool.toolUseId === approval?.toolUseId ? [] : [{ kind: "step", key: item.step.eventId, step: item.step }]
    if (item.kind === "message") return answers.includes(item.message) ? [] : [{ kind: "prose", key: item.message.id, message: item.message }]
    return stages.includes(item) ? [{ kind: "prose", key: item.id, message: { id: item.id, role: "agent", text: item.text, at: item.at, streaming: false } }] : []
  })
  const steps = process.flatMap(item => item.kind === "step" ? [item.step] : [])
  const prose = process.length - steps.length
  const answered = !!files?.received.length || answers.some(message => message.text.trim() !== "" || !!message.images?.length)
  const foldable = complete && answered && !approval
  const { choice, held, choose } = useFold(foldable)
  // A turn without an answer stays open; a working one shows its prose and keeps the tools behind the activity line.
  const open = choice ?? (!foldable && !live)
  const pinned = attentionSteps(steps)
  const visible = (item: ProcessItem) => open || (item.kind === "step" ? pinned.has(item.key) : !foldable || held)
  const expanded = open || (held && steps.length === 0 && prose > 0)
  const failed = steps.filter(step => step.tool.status === "failed").length
  const filesChanged = changedFiles(steps.map(step => step.tool))
  const summary = processSummary({
    ...(prompt && prompt.at > 0 && endAt !== undefined ? { durationMs: endAt - prompt.at } : {}),
    // A peer that reports no tools may have done work this app never saw, so only its prose is counted.
    ...(hasTools ? { steps: stepCount(process.map(item => item.kind === "step" ? "work" : "prose")) } : {}),
    updates: prose, failed, filesChanged,
  })
  const caret = <span className={`process-caret${expanded ? " open" : ""}`} aria-hidden="true">▸</span>
  const running = steps.at(-1)?.tool
  const stage = last?.kind === "stage" && last.id.includes(":stage:") && !["Started", "Tools returned"].includes(last.text) ? `${last.text}…` : undefined
  const activityText = running?.status === "running" ? `Running ${running.name || "a tool"}…`
    : stage ?? (answers.some(message => message.streaming) ? "Writing the reply…" : `${botName} is working…`)
  const head = !live && (steps.length > 0 || (foldable && prose > 0))
    ? <button key="head" type="button" className="process-head" aria-expanded={expanded} onClick={() => choose(!expanded)}>{caret}{summary}</button>
    : null
  const list = process.length === 0 ? null : (
    <div key="list" className="turn-process" hidden={!process.some(visible)}>
      {process.map(item => <div key={item.key} hidden={!visible(item)}>
        {item.kind === "step" ? <StepDetails step={item.step} /> : <AgentMessage message={item.message} />}
      </div>)}
    </div>
  )
  return <>
    {prompt && <div className="msg user"><div className="bubble-user">{prompt.text}<MessageImages images={prompt.images} label="Attached image" />
      {!!files?.sent.length && <A2aFiles files={files.sent} botId={botId} runId={files.runId} show={show} saveAll={saveAll} />}
    </div><MessageCopyButton text={prompt.text} /></div>}
    {held ? [list, head] : [head, list]}
    {approval && <ApprovalCard tool={approval} disabled={disabled} busy={confirming === approval.toolUseId} onDecide={decision => onDecide(approval.toolUseId, decision)} />}
    {answers.map(message => <AgentMessage key={message.id} message={message} />)}
    {!!files?.received.length && <div className="msg agent"><div className="bubble-agent">
      <A2aFiles files={files.received} botId={botId} runId={files.runId} show={show} saveAll={saveAll} />
    </div></div>}
    {live && (
      <div className="turn-live">
        {steps.length > 0 && <button type="button" className="process-head" aria-expanded={expanded} onClick={() => choose(!expanded)}>{caret}Steps</button>}
        <p className="live-line" role="status">{activityText}</p>
      </div>
    )}
  </>
})

export function ConversationView({ dictation, voice, loadModels, windowControl, api, bot, a2a, layout, streamFailure, onBack, onNewConversation, onToggleInspector, inspectorVisible }: {
  dictation?: ComposerDictation | undefined
  voice?: VoiceClient | undefined
  loadModels?: QcaGateway["sessionModels"]
  api: WorkspaceApi
  bot: QcaBot
  /** The imported A2A peer behind this bot, when it is one. */
  a2a?: A2aBot | undefined
  layout: QcaLayout
  streamFailure?: string | undefined
  onBack: () => void
  onNewConversation?: () => void
  windowControl?: ReactNode
  onToggleInspector: () => void
  inspectorVisible?: boolean
}) {
  const { state, dispatch } = api
  const sessionId = state.selectedSessionId
  const entry = sessionId !== undefined ? state.conversations[sessionId] : undefined
  const conversation = entry?.projection?.conversation
  const sessions = state.sessionsByBot[bot.id]
  const modelOverride = entry?.session ? entry.session.modelOverride : sessions?.rows.find(row => row.id === sessionId)?.modelOverride
  const requestedModel = entry?.unconfirmedModelOverride
  const modelUnconfirmed = requestedModel !== undefined && (modelOverride?.model !== requestedModel.model
    || (requestedModel.effort !== undefined && modelOverride.effort !== requestedModel.effort))
  const draft = sessionId !== undefined ? state.drafts[sessionId] ?? "" : ""
  const [dictating, setDictating] = useState(false)
  const sendable = sessionId !== undefined && !dictating && !entry?.pickingAttachment && canSend(state, sessionId) && (draft.trim() !== "" || !!entry?.attachments?.length)
  const busyTurn = conversation?.outcome === "running" || entry?.session?.outcome === "running" || entry?.cancelling === true
  const scroll = useTimeline(entry ? sessionId : undefined, entry)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const { confirm } = api
  const decide = useCallback((toolUseId: string, decision: "allow" | "deny") => {
    if (sessionId !== undefined) confirm(sessionId, toolUseId, decision)
  }, [sessionId, confirm])

  const entryRef = useRef(entry)
  entryRef.current = entry
  const readOnly = entry?.session?.readOnly === true
  const voiceUi = useQcaVoice(voice, {
    key: sessionId !== undefined && entry && !readOnly ? JSON.stringify([state.region, bot.id, sessionId]) : null,
    agentName: bot.name,
    recap: () => qcaRecapOf(entryRef.current?.projection?.conversation, bot.name),
    ask: async (text, isActive) => {
      if (sessionId === undefined || !api.sendText || !isActive()) return "当前会话暂时无法接收语音指令。"
      // The previous reply may appear a render before the session refresh
      // releases the send gate. Keep the next utterance until then.
      const start = Date.now()
      while (isActive()) {
        const entry = entryRef.current
        if (!entry || entry.actionError || entry.load === "error" || entry.a2a?.asks?.length || entry.projection?.conversation.pendingTool) break
        if (canRespond(entry) && (entry.a2a?.question || (!rowBusy(entry.session) && entry.projection?.conversation.outcome !== "running"))) break
        if (Date.now() - start >= VOICE_WAIT_MS) return "会话已忙碌两分钟，这句话没有发送。请检查会话后再试。"
        await new Promise(resolve => setTimeout(resolve, 250))
      }
      if (!isActive()) return null
      const current = entryRef.current
      if (current?.a2a?.asks?.length || current?.projection?.conversation.pendingTool) {
        return "请先在屏幕上确认待处理的操作。这句话没有发送。"
      }
      const mark = qcaMarkOf(entryRef.current, text, Date.now())
      const sent = current?.a2a?.question ? api.a2aReply?.(sessionId, text) : api.sendText(sessionId, text)
      if (!sent) return "这句话没有送到 Bot。请检查会话状态后再试。"
      while (isActive()) {
        await new Promise(resolve => setTimeout(resolve, 250))
        if (!isActive()) return null
        const reply = qcaVoiceReply(entryRef.current, mark, Date.now())
        if (reply !== null) return reply
        if (Date.now() - mark.at >= VOICE_WAIT_MS) return VOICE_WAIT_MESSAGE
      }
      return null
    },
  })
  const voiceActive = voiceUi.call !== null && voiceUi.call.phase !== "ended"

  const items = useMemo<TimelineItem[]>(() => {
    if (!conversation) return []
    const merged: TimelineItem[] = [
      ...conversation.messages.map(message => ({ kind: "message" as const, at: message.at, message })),
      ...conversation.steps.map(step => ({ kind: "step" as const, at: step.at, step })),
      ...[...(conversation.earlierTrace ?? []), ...(conversation.trace ?? [])].map(line => ({ kind: "stage" as const, at: line.at, id: line.id, text: line.text })),
    ]
    // Preserve Forward event order when a timestamp is shared by a message and a tool call.
    let eventOrder: Map<string, number> | undefined
    const orderOf = (item: TimelineItem) => {
      eventOrder ??= new Map(Array.from(entry?.projection?.applied ?? [], (id, index) => [id, index]))
      return eventOrder.get(item.kind === "message" ? item.message.id : item.kind === "step" ? item.step.eventId : item.id) ?? (item.kind === "message" && item.message.role === "user" ? -1 : Number.MAX_SAFE_INTEGER)
    }
    merged.sort((a, b) => a.at - b.at || orderOf(a) - orderOf(b))
    return merged
  }, [conversation, entry?.projection?.applied])
  const turns = useMemo(() => timelineTurns(items), [items])

  useLayoutEffect(() => {
    const element = textareaRef.current
    if (!element) return
    element.style.height = "auto"
    element.style.height = `${element.scrollHeight + element.offsetHeight - element.clientHeight}px`
  }, [draft, sessionId, state.width, inspectorVisible])

  const refresh = () => { if (sessionId !== undefined) dispatch({ type: "refresh", sessionId }) }
  const newConversation = onNewConversation ?? (() => api.createSession(bot.id))
  const creation = state.sessionCreations[bot.id]
  const creating = creation?.status === "pending"
  const sessionError = creation?.status === "failed" ? creation.message : undefined
  const outcome = entry?.session?.outcome ?? conversation?.outcome
  // A brand-new conversation with no events has no state to be unclear about.
  const untouched = conversation?.status === "idle" && (outcome === "unknown" || outcome === "complete")
    && items.length === 0 && entry?.a2a?.question === undefined
  const send = () => {
    if (sessionId === undefined || !sendable) return
    scroll.jump()
    api.send(sessionId)
  }
  const press = useSubmitPress(send)

  const composerApi: WorkspaceApi = { ...api }
  if (a2a) { delete composerApi.pickAttachment; delete composerApi.updateSessionModel }
  // The account server takes no files from this device yet.
  if (a2a?.kind !== "a2a") delete composerApi.a2aPickFiles

  const sessionTitle = (entry?.session?.title || sessions?.rows.find(row => row.id === sessionId)?.title)?.trim()
  const issue = entry?.stale ? "Saved messages" : streamFailure ? "Live updates paused" : undefined
  const statusText = issue ?? (untouched ? "No activity yet" : outcomeLabel(outcome))
  const context = !sessionTitle || untouched ? statusText
    : !issue && outcome === "complete" ? `${sessionTitle} · ${statusText}` : `${statusText} · ${sessionTitle}`
  const createLabel = creating ? "Creating…" : sessionError === undefined ? "New conversation" : "Retry new conversation"
  const header = (
    <header className="chat-head">
      <button type="button" className="icon-btn plain back-btn" aria-label={layout === "phone" ? "Back to Bots" : "Back to home"}
        title={layout === "phone" ? "Back to Bots" : "Back to home"} onClick={onBack}>
        <Icon name="chevron-left" size={layout === "phone" ? 22 : 19} />
      </button>
      <BotTile bot={bot} size="small" />
      <div className="chat-head-title">
        <div className="chat-head-identity">
          <span className="chat-head-name">{bot.name}</span>
          {a2a && <span className="bot-kind approval-kind">{peerKind(a2a)}</span>}
        </div>
        <span className="chat-head-status">
          <span className={issue ? "qdot warn" : untouched ? "qdot" : outcomeDotClass(outcome)} aria-hidden="true" />
          <span className="chat-head-context" title={context}>{context}</span>
        </span>
      </div>
      <div className="chat-head-actions">
        {windowControl}
        {voice && sessionId !== undefined && entry && !readOnly && (
          <button
            type="button"
            className="icon-btn plain"
            aria-label={voiceActive ? "End realtime voice" : "Realtime voice"}
            title={voiceActive ? "挂断实时语音" : "实时语音"}
            aria-pressed={voiceActive}
            disabled={voiceUi.busy && !voiceActive}
            onClick={voiceUi.startOrConfigure}
          >
            <Icon name="phone" size={19} />
          </button>
        )}
        <button type="button" className="icon-btn plain" onClick={newConversation} disabled={creating} aria-label={createLabel} title={createLabel}>
          {creating ? <span className="spinner" aria-hidden="true" /> : <Icon name={sessionError ? "refresh" : "edit"} size={19} />}
        </button>
        <button type="button" className="icon-btn plain" aria-label="Bot details" title="Bot details" aria-expanded={inspectorVisible ?? state.inspectorOpen} onClick={onToggleInspector}>
          <Icon name="panel" size={19} />
        </button>
      </div>
    </header>
  )

  // A saved card alone does not imply a healthy task stream. Also expose
  // recovery on an actual task failure, even when the adapter lists it as ready.
  const recovery = a2a?.state === "ready" ? <PeerActions api={api} bot={a2a} /> : null
  const a2aNotice = a2a && a2a.state !== "ready" ? (
    <div className="chat-banners">
      <div className="qnotice bad peer-alert" role="alert">
        <div className="qnotice-body">
          <p className="qnotice-title">{a2a.kind === "account" ? a2a.state === "invalid" ? "Your sign-in has ended" : "The account server is unreachable" : a2a.state === "invalid" ? "This connection needs re-import" : "This A2A peer is unreachable"}</p>
          <p>{a2a.problem ?? "The peer did not answer. Retry, or import the connection again."}</p>
        </div>
        <PeerActions api={api} bot={a2a} />
      </div>
    </div>
  ) : null

  // A bot with no open conversation yet: its sessions are loading, empty or failed.
  if (sessionId === undefined || !entry) {
    const latest = latestSessionOf(sessions?.rows ?? [])
    return (
      <section className="chat" aria-label={`Conversation with ${bot.name}`}>
        {header}
        {a2aNotice}
        <div className="qca-placeholder">
          {sessions?.load === "loading" && <><span className="spinner" aria-hidden="true" /><p>Loading conversations…</p></>}
          {(sessions?.error !== undefined || sessions?.load === "error") && (
            <div role="alert">
              <h2>{latest ? "Conversations could not refresh" : "Conversations did not load"}</h2>
              <p>{sessions.error}</p>
              <button type="button" className="qbtn" onClick={() => api.reloadSessions(bot.id)}>Retry</button>
            </div>
          )}
          {sessions?.load === "ready" && !sessions.error && sessions.rows.length === 0 && (
            <>
              <BotTile bot={bot} size="large" />
              <h2>{bot.name}</h2>
              <p>No conversations yet.</p>
              <button type="button" className="qbtn primary" onClick={newConversation} disabled={creating}>{createLabel}</button>
            </>
          )}
          {latest !== undefined && (
            <button type="button" className="qbtn primary" onClick={() => dispatch({ type: "selectSession", sessionId: latest.id })}>
              Open latest conversation
            </button>
          )}
          {sessionError !== undefined && <div className="qnotice bad" role="alert"><div className="qnotice-body">{sessionError}</div></div>}
        </div>
      </section>
    )
  }

  const pending = conversation?.pendingTool
  const { runId, question, answerDraft, asks = [] } = entry.a2a ?? {}
  const responseDisabled = !canRespond(entry)
  const composerDisabled = readOnly || !conversation || conversation.outcome === "unavailable"
  const multiline = layout === "phone" || dictation !== undefined
  const hint = readOnly ? "An earlier conversation. It can only be read."
    : entry.sending !== undefined ? "Sending…"
    : entry.stale ? "Saved messages are shown. Refresh to continue."
    : entry.load === "loading" && (question !== undefined || pending) ? "Checking the latest state before you respond…"
    : busyTurn ? `${bot.name} is working — you can keep writing.`
    : pending?.status === "blocked" ? "A step above needs a client that supports that tool."
    : conversation?.outcome === "waiting" ? (entry.a2a?.question !== undefined ? "Answer the question above to continue." : "Waiting for your decision above.")
    : conversation?.outcome === "unavailable" ? "This conversation is unavailable."
    : conversation?.outcome === "unknown" && conversation.messages.length > 0 ? "Refresh to see where this turn ended."
    : undefined

  return (
    <section className="chat" aria-label={`Conversation with ${bot.name}`}>
      {header}
      {a2aNotice}
      {modelOverride && (
        <div className="chat-session-model">
          <span><strong>Session model override</strong> · {modelOverride.model}{modelOverride.effort !== undefined && ` · Reasoning ${modelOverride.effort}`}</span>
          <button type="button" className="icon-btn plain" onClick={refresh} disabled={entry.load === "loading"} aria-label="Refresh session model override" title="Refresh session model override"><Icon name="refresh" size={16} /></button>
        </div>
      )}
      {(entry.stale || streamFailure !== undefined || sessionError !== undefined || modelUnconfirmed) && (
        <div className="chat-banners">
          {modelUnconfirmed && (
            <div className="qnotice warn" role="alert">
              <div className="qnotice-body">Qoder created this conversation. The requested override is unconfirmed. Refresh to check the model and reasoning.</div>
              {!modelOverride && <button type="button" className="qbtn" onClick={refresh} disabled={entry.load === "loading"}>Refresh</button>}
            </div>
          )}
          {entry.stale && (
            <div className={a2a ? "qnotice warn peer-alert" : "qnotice warn"} role="alert">
              <div className="qnotice-body"><p className="qnotice-title">Showing saved messages</p><p>{entry.error ?? "The latest state could not be read."}</p></div>
              {a2a ? recovery : <button type="button" className="qbtn" onClick={refresh} disabled={entry.load === "loading"}>Refresh</button>}
            </div>
          )}
          {streamFailure !== undefined && (
            <div className="qnotice warn" role="alert">
              <div className="qnotice-body"><p className="qnotice-title">Live updates paused</p><p>{streamFailure}</p></div>
              <button type="button" className="qbtn" onClick={refresh} disabled={entry.load === "loading"}>Refresh</button>
            </div>
          )}
          {sessionError !== undefined && (
            <div className="qnotice bad" role="alert"><div className="qnotice-body">{sessionError}</div></div>
          )}
        </div>
      )}
      <div
        className="timeline" ref={scroll.timeline}
        onLoadCapture={event => { if (event.target instanceof HTMLImageElement) scroll.follow() }}
        onScroll={scroll.measure}
      >
        <div className="timeline-inner" key={sessionId} ref={scroll.inner}>
          {entry.load === "loading" && !conversation && (
            <div className="timeline-loading" role="status"><span className="spinner" aria-hidden="true" /> Loading the conversation…</div>
          )}
          {entry.load === "error" && !conversation && (
            <div className={a2a ? "qnotice bad peer-alert" : "qnotice bad"} role="alert">
              <div className="qnotice-body"><p className="qnotice-title">The conversation did not load</p><p>{entry.error}</p></div>
              {a2a ? recovery : <button type="button" className="qbtn" onClick={refresh}>Retry</button>}
            </div>
          )}
          {untouched && entry.load !== "loading" && (
            <div className="timeline-empty">
              <BotTile bot={bot} size="large" />
              <p>What would you like to ask {bot.name}?</p>
            </div>
          )}
          {a2a?.kind === "account" && turns.length >= ACCOUNT_TURNS &&
            <p className="live-line">Earlier messages are in Flybots on a computer.</p>}
          <ReaderAway.Provider value={scroll.away}>
            {turns.map((turn, index) => {
              const latest = index === turns.length - 1
              const ended = conversation?.turnEnds?.[turn.prompt?.id ?? ""]
              return <TurnTimeline key={turn.id} turn={turn}
                botName={bot.name} botId={bot.id} files={entry.a2aFiles?.[turn.id]} show={api.a2aShowFile} saveAll={api.a2aSaveFiles}
                live={latest && conversation?.outcome === "running" && !entry.stale && streamFailure === undefined}
                complete={ended?.outcome === "complete" || (latest && conversation?.outcome === "complete")} endAt={ended?.at}
                pending={pending && (conversation?.outcome === "waiting" || pending.status === "blocked") ? pending : undefined}
                confirming={entry.confirming} disabled={responseDisabled}
                onDecide={decide} />
            })}
          </ReaderAway.Provider>
          {a2a && runId !== undefined && question !== undefined && (
            <A2aQuestionCard kind={peerKind(a2a)} key={JSON.stringify([sessionId, runId, question])}
              question={question} answer={answerDraft ?? ""} busy={entry.sending !== undefined} disabled={responseDisabled || !api.a2aReply}
              onEdit={text => dispatch({ type: "a2aAnswerDraft", sessionId, runId, question, text })}
              onAnswer={() => api.a2aReply?.(sessionId)} />
          )}
          {asks.map(ask => <AccountAskCard key={ask.id} ask={ask} busy={entry.confirming === ask.id} disabled={responseDisabled || !api.accountDecide}
            onDecide={decision => api.accountDecide?.(sessionId, ask, decision)} />)}
          {conversation && conversation.outcome === "failed" && (
            <div className="qnotice bad" role="alert">
              <div className="qnotice-body"><p className="qnotice-title">This turn failed</p><p>{conversation.error ?? (a2a ? "The agent ended the turn with an error." : "Qoder ended the turn with an error.")}</p></div>
              <button type="button" className="qbtn" onClick={refresh} disabled={entry.load === "loading"}>Refresh</button>
            </div>
          )}
          {conversation && conversation.outcome === "unavailable" && (
            <div className="qnotice bad" role="alert">
              <div className="qnotice-body"><p className="qnotice-title">This conversation is unavailable</p><p>Qoder can no longer reach it. Refresh to check again.</p></div>
              <button type="button" className="qbtn" onClick={refresh} disabled={entry.load === "loading"}>Refresh</button>
            </div>
          )}
          {conversation && conversation.outcome === "unknown" && conversation.messages.length > 0 && entry.load !== "loading" && (
            <div className="qnotice warn" role="status">
              <div className="qnotice-body"><p className="qnotice-title">The latest state is unclear</p><p>Refresh to see where this turn ended.</p></div>
              <button type="button" className="qbtn" onClick={refresh}>Refresh</button>
            </div>
          )}
        </div>
      </div>
      <div className="composer">
        {scroll.showJump && (
          <button type="button" className="timeline-jump" aria-label="Jump to latest message" title="Jump to latest message"
            onPointerDown={event => event.preventDefault()} onClick={scroll.jump}>
            <Icon name="arrow-down" size={18} />
          </button>
        )}
        <div className="composer-inner">
          <QcaVoiceBar voice={voiceUi} agentName={bot.name} />
          {entry.actionError !== undefined && <div className="composer-error" role="alert">
            {entry.actionError}
            {!entry.stale && recovery}
          </div>}
          {hint !== undefined && (
            <div className="composer-hint" role="status">
              <span className={busyTurn ? "qdot running" : entry.stale || conversation?.outcome === "unknown" ? "qdot waiting" : "qdot"} aria-hidden="true" />
              <span>{hint}</span>
              {(busyTurn || entry.cancelling === true) && (
                <button type="button" className="qbtn danger" onClick={() => api.cancel(sessionId)} disabled={entry.cancelling === true}>
                  {entry.cancelling === true ? "Cancelling…" : "Cancel"}
                </button>
              )}
            </div>
          )}
          <div className="composer-card">
            <div className="composer-row">
              <textarea
                key={sessionId} ref={textareaRef} rows={1} aria-label="Message" enterKeyHint={multiline ? "enter" : "send"}
                placeholder={`Message ${bot.name}`}
                value={draft} disabled={composerDisabled}
                onChange={event => dispatch({ type: "draft", sessionId, text: event.target.value })}
                onKeyDown={event => {
                  if (submitsMessage(event.nativeEvent, multiline)) {
                    event.preventDefault()
                    send()
                  }
                }}
              />
              <button
                type="button" className="send-btn" aria-label="Send" title="Send" disabled={!sendable}
                onMouseDown={event => event.preventDefault()} {...press}
              >
                <Icon name="arrow-up" size={19} />
              </button>
            </div>
            {(dictation || composerApi.a2aPickFiles || composerApi.pickAttachment || composerApi.updateSessionModel) && !composerDisabled &&
              <ComposerTools key={sessionId} api={composerApi} sessionId={sessionId} botId={bot.id} model={modelOverride}
                load={loadModels} dictation={dictation} field={textareaRef} listening={dictating} setListening={setDictating} />}
          </div>
        </div>
      </div>
    </section>
  )
}
