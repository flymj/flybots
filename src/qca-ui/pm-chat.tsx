import { Fragment, memo, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from "react"
import { Icon } from "../shared/Icon.tsx"
import { useTimeline } from "../shared/use-timeline.ts"
import { BotTile } from "./BotList.tsx"
import { submitsMessage, useSubmitPress } from "./ConversationView.tsx"
import { MobileMarkdown } from "./MessageImages.tsx"
import { pmBot, type PmChatGateway, type PmChatInput, type PmChatSnapshot, type PmThread } from "./pm-chat-model.ts"
import { a2aBotView } from "./useQcaWorkspace.ts"
import { QcaVoiceBar } from "./QcaVoiceBar.tsx"
import { useQcaVoice } from "./use-qca-voice.ts"
import { pmMarkOf, pmRecapOf, pmVoiceReply } from "./voice-bridge.ts"
import type { VoiceClient } from "./voice-client.ts"

/** A PM is a native-owned conversation. The page sees only contact and thread handles. */
export function PmConversation({ gateway, contactId, name, voice, onBack }: { gateway: PmChatGateway; contactId: string; name: string; voice?: VoiceClient | undefined; onBack(): void }) {
  const [snapshot, setSnapshot] = useState<PmChatSnapshot>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const inFlight = useRef<PmChatInput["op"] | null>(null)
  const sequence = useRef(0)
  const live = useRef(true)
  const perform = useCallback(async (input: PmChatInput, quiet = false) => {
    const urgent = input.op === "send" || input.op === "cancel"
    if (inFlight.current && !(urgent && inFlight.current === "refresh")) { if (!quiet) setError("Another action is in progress. Try again in a moment."); return false }
    const current = ++sequence.current
    inFlight.current = input.op
    if (!quiet) setBusy(true)
    try {
      const next = await gateway.pmChat(input)
      if (!live.current || current !== sequence.current) return false
      if (next.conversation?.contactId !== contactId || !next.contacts.some(item => item.id === contactId)) {
        throw new Error("This PM conversation is unavailable. Reopen it from Agents.")
      }
      setSnapshot(next)
      if (!quiet) setError("")
      return true
    } catch (failure) {
      if (live.current && current === sequence.current) setError(previous => previous || (failure instanceof Error ? failure.message : "The PM request failed. Try again."))
      return false
    } finally { if (current === sequence.current) { inFlight.current = null; if (live.current && !quiet) setBusy(false) } }
  }, [gateway, contactId])
  useEffect(() => {
    live.current = true
    void (async () => { if (await perform({ op: "open", contactId })) await perform({ op: "refresh", contactId }, true) })()
    const timer = setInterval(() => { if (document.visibilityState === "visible") void perform({ op: "refresh", contactId }, true) }, 6000)
    const focus = () => { if (document.visibilityState === "visible") void perform({ op: "refresh", contactId }, true) }
    document.addEventListener("visibilitychange", focus)
    return () => {
      live.current = false
      sequence.current++
      inFlight.current = null
      clearInterval(timer)
      document.removeEventListener("visibilitychange", focus)
    }
  }, [contactId, perform])
  return <PmChatView key={contactId} contactId={contactId} name={name} voice={voice} onBack={onBack} snapshot={snapshot}
    busy={busy} error={error} perform={perform} />
}

const terminal = new Set(["COMPLETED", "FAILED", "CANCELED", "REJECTED"])
const canAnswer = (thread: PmThread) => thread.state === "INPUT_REQUIRED" && !thread.pending && !thread.cancelling && thread.ownerApproval !== "pending"

/** A legacy book can contain parallel tasks. Never guess which question a reply belongs to. */
export function pmReplyTarget(threads: PmThread[], selected?: string) {
  const open = threads.filter(thread => !terminal.has(thread.state))
  const target = open.length === 1 ? open[0] : open.find(thread => thread.id === selected)
  const reply = target && canAnswer(target) ? target : undefined
  return { open, reply, writable: !open.length || !!reply }
}

function taskStatus(thread: PmThread) {
  if (thread.state === "FAILED") return "Task failed"
  if (thread.state === "CANCELED") return "Cancelled"
  if (thread.state === "REJECTED") return "Request declined"
  if (thread.state === "COMPLETED") return thread.messages.some(item => item.role === "ROLE_AGENT") ? "" : "Finished without a reply"
  if (thread.cancelling) return "Cancellation queued"
  if (thread.pending) return "Queued on this phone"
  if (thread.ownerApproval === "pending" || thread.state === "SUBMITTED") return "Waiting for approval on the Mac"
  return thread.state === "INPUT_REQUIRED" ? "Waiting for your reply" : "Working…"
}

const Message = memo(function Message({ role, text }: { role: string; text: string }) {
  const Markdown = useContext(MobileMarkdown)
  return role === "ROLE_USER"
    ? <div className="msg user"><div className="bubble-user">{text}</div></div>
    : <div className="msg agent"><div className="bubble-agent">{Markdown ? <Markdown text={text} /> : text}</div></div>
})

type ChatViewProps = {
  contactId: string
  name: string
  voice?: VoiceClient | undefined
  onBack(): void
  snapshot: PmChatSnapshot | undefined
  busy: boolean
  error: string
  perform(input: PmChatInput, quiet?: boolean): Promise<boolean>
}

export function PmChatView({ contactId, name, voice, onBack, snapshot, busy, error, perform }: ChatViewProps) {
  const contact = snapshot?.contacts.find(item => item.id === contactId)
  const bot = contact && a2aBotView(pmBot(contact))
  const active = contact?.state === "active"
  const threads = snapshot?.conversation?.threads ?? []
  const [selected, setSelected] = useState<string>()
  const { open, reply, writable } = pmReplyTarget(threads, selected)
  const parallel = open.length > 1
  const single = open.length === 1 ? open[0] : undefined
  const question = reply?.messages.at(-1)?.id
  // Keep partially typed replies bound to their question, including across refreshes.
  const draftKey = reply ? JSON.stringify([reply.id, question]) : ""
  const [drafts, setDrafts] = useState(new Map<string, string>())
  const draft = writable ? drafts.get(draftKey) ?? "" : ""
  const retries = useRef(new Map<string, { text: string; submission: string }>())
  const field = useRef<HTMLTextAreaElement>(null)
  const scroll = useTimeline(contactId, snapshot)
  useLayoutEffect(() => {
    const element = field.current
    if (!element) return
    element.style.height = "auto"
    element.style.height = `${element.scrollHeight + element.offsetHeight - element.clientHeight}px`
  }, [draft, draftKey])

  const enabled = active && writable && !busy && !!draft.trim()
  const snapshotRef = useRef(snapshot)
  snapshotRef.current = snapshot
  const performRef = useRef(perform)
  performRef.current = perform
  const voiceUi = useQcaVoice(voice, {
    key: `pm:${contactId}`,
    agentName: name,
    recap: () => pmRecapOf(snapshotRef.current, name),
    ask: async (text, isActive) => {
      const currentSnapshot = snapshotRef.current
      const currentContact = currentSnapshot?.contacts.find(item => item.id === contactId)
      if (currentContact?.state !== "active") return "这个 PM 还没有授权，请用户在 Mac 端审批。"
      const targetInfo = pmReplyTarget(currentSnapshot?.conversation?.threads ?? [], selected)
      if (!targetInfo.writable) return "PM 正在处理上一个任务，请稍后再问。"
      const mark = pmMarkOf(currentSnapshot, Date.now())
      const submission = crypto.randomUUID()
      const sent = await performRef.current({
        op: "send",
        contactId,
        text,
        submission,
        ...(targetInfo.reply ? { threadId: targetInfo.reply.id } : {}),
      })
      if (!sent) return "这个要求没有送到 PM。请用户看一下屏幕上的提示。"
      let lastPoll = 0
      while (isActive()) {
        const now = Date.now()
        const reply = pmVoiceReply(snapshotRef.current, mark)
        if (reply !== null) return reply
        if (now - lastPoll >= 1_500) {
          lastPoll = now
          void performRef.current({ op: "refresh", contactId }, true)
        }
        await new Promise(resolve => setTimeout(resolve, 250))
      }
      return null
    },
    sendTranscript: text => performRef.current({ op: "send", contactId, text, submission: crypto.randomUUID() }),
  })
  const voiceActive = voiceUi.call !== null && voiceUi.call.phase !== "ended"
  const send = async () => {
    if (!enabled) return
    const text = draft.trim()
    const prior = retries.current.get(draftKey)
    const submission = prior?.text === text ? prior.submission : crypto.randomUUID()
    retries.current.set(draftKey, { text, submission })
    scroll.jump()
    if (await perform({ op: "send", contactId, text, submission, ...(reply ? { threadId: reply.id } : {}) })) {
      retries.current.delete(draftKey)
      setDrafts(current => {
        if (current.get(draftKey) !== draft) return current
        const next = new Map(current)
        next.delete(draftKey)
        return next
      })
      setSelected(undefined)
    }
  }
  const press = useSubmitPress(() => void send())
  const cancel = (thread: PmThread) => active && !thread.cancelling && (
    <button type="button" className="qbtn danger" disabled={busy}
      onClick={() => void perform({ op: "cancel", contactId, threadId: thread.id })}>Cancel task</button>
  )
  const status = !contact ? (error ? "Connection error" : "Loading…") : !active ? contact.status : parallel ? `${open.length} open tasks` : `Authorized · ${contact.fingerprint}`
  const hint = !active || !open.length ? "" : single ? taskStatus(single)
    : reply ? `Replying to task ${threads.length - threads.indexOf(reply)}`
    : open.some(canAnswer) ? "Choose a question above to reply." : "Waiting for the PM"
  const access = contact?.state === "revoked" ? "Access ended. Ask the owner for a new invitation."
    : contact?.state === "expired" ? "Invitation expired. Ask the owner for a new code."
    : contact?.state === "pending" ? "Keep this chat open. Approve this device in Aerie → Agents on the Mac."
    : undefined
  return <section className="chat" aria-label={`Conversation with ${name}`}>
    <header className="chat-head">
      <button type="button" className="icon-btn plain back-btn" aria-label="Back to Bots" title="Back to Bots" onClick={onBack}>
        <Icon name="chevron-left" size={22} />
      </button>
      {bot && <BotTile bot={bot} size="small" />}
      <div className="chat-head-title">
        <div className="chat-head-identity">
          <span className="chat-head-name">{name}</span>
          <span className="bot-kind approval-kind">PM</span>
        </div>
        <span className="chat-head-status">
          <span className={snapshot?.notice || error ? "qdot warn" : active ? "qdot ok" : "qdot waiting"} aria-hidden="true" />
          <span className="chat-head-context" title={status}>{status}</span>
        </span>
      </div>
      <div className="chat-head-actions">
        {voice && active && (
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
        <button type="button" className="icon-btn plain" aria-label="Refresh" title="Refresh" disabled={busy}
          onClick={() => void perform({ op: "refresh", contactId })}>
          {busy ? <span className="spinner" aria-hidden="true" /> : <Icon name="refresh" size={19} />}
        </button>
      </div>
    </header>
    <div className="timeline" ref={scroll.timeline} onScroll={scroll.measure}
      onLoadCapture={event => { if (event.target instanceof HTMLImageElement) scroll.follow() }}>
      <div className="timeline-inner" ref={scroll.inner}>
        {!snapshot && !error && <div className="timeline-loading" role="status"><span className="spinner" />Loading the conversation…</div>}
        {active && bot && !threads.length && <div className="timeline-empty">
          <BotTile bot={bot} size="large" /><p>What would you like to ask {name}?</p>
        </div>}
        {[...threads].reverse().map((thread, index) => {
          const ongoing = !terminal.has(thread.state)
          const label = `Task ${index + 1}`
          const line = ongoing ? (parallel && active ? taskStatus(thread) : "") : taskStatus(thread)
          return <Fragment key={thread.id}>
            {parallel && ongoing && <p className="live-line">{label}</p>}
            {thread.messages.map(message => <Message key={message.id} role={message.role} text={message.text} />)}
            {thread.pending && !thread.messages.some(item => item.id === thread.pending?.id) &&
              <Message key={thread.pending.id} role={thread.pending.role} text={thread.pending.text} />}
            {line && <div className="turn-live" role="group" aria-label={label}>
              <p className="live-line">{line}</p>
              {ongoing && active && canAnswer(thread) && <button type="button" className="qbtn"
                aria-pressed={reply?.id === thread.id} disabled={busy}
                onClick={() => { setSelected(thread.id); scroll.jump() }}>Reply to task {index + 1}</button>}
              {ongoing && cancel(thread)}
            </div>}
          </Fragment>
        })}
        {access && <div className="qnotice warn" role="status"><div className="qnotice-body"><p>{access}</p></div></div>}
      </div>
    </div>
    <div className="composer">
      {scroll.showJump && <button type="button" className="timeline-jump" aria-label="Jump to latest message"
        onPointerDown={event => event.preventDefault()} onClick={scroll.jump}><Icon name="arrow-down" size={18} /></button>}
      <div className="composer-inner">
        <QcaVoiceBar voice={voiceUi} agentName={name} />
        {error && <div className="composer-error" role="alert">{error}</div>}
        {snapshot?.notice && <div className="composer-hint" role="status"><span className="qdot warn" />{snapshot.notice}</div>}
        {hint && <div className="composer-hint" role="status">
          <span className={single?.state === "WORKING" && single.ownerApproval !== "pending" ? "qdot running" : "qdot waiting"} aria-hidden="true" />
          <span>{hint}</span>{single && cancel(single)}
        </div>}
        <div className="composer-card">
          <div className="composer-row">
            <textarea ref={field} rows={1} aria-label="Message" enterKeyHint="enter" maxLength={4096}
              placeholder={active ? reply ? "Your reply" : `Message ${name}` : "Authorization required"}
              value={draft} disabled={!active || !writable}
              onChange={event => {
                const value = event.target.value
                setDrafts(previous => new Map(previous).set(draftKey, value))
              }}
              onKeyDown={event => {
                if (submitsMessage(event.nativeEvent, true)) {
                  event.preventDefault()
                  void send()
                }
              }} />
            <button type="button" className="send-btn" aria-label="Send" title="Send" disabled={!enabled}
              onMouseDown={event => event.preventDefault()} {...press}><Icon name="arrow-up" size={19} /></button>
          </div>
        </div>
      </div>
    </div>
  </section>
}
