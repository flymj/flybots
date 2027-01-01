import { useCallback, useEffect, useRef, useState } from "react"
import { builtinAgentIcon } from "../../shared/agent-icons.ts"
import type { PmChatSnapshot, PmMessage, PmTraceItem } from "../../qca-ui/pm-chat-model.ts"
import { formatHubHostLabel } from "../../shared/pm-hub-scope.ts"
import type { PmHubSnapshot } from "../../shared/pm-hub-types.ts"
import type { ComposerDraft } from "../state/composer-drafts.ts"
import type { ComposerGate } from "../state/chat.ts"
import { AgentMessage } from "./Chat.tsx"
import { Composer } from "./Composer.tsx"
import { ConversationHeader } from "./ConversationHeader.tsx"
import { Markdown } from "./Markdown.tsx"
import { MessageActions, UserText } from "./MessageActions.tsx"
import { MessageList } from "./MessageList.tsx"

function TraceDetails({ items, live }: { items: readonly PmTraceItem[]; live?: boolean }) {
  if (items.length === 0) return null
  const latestRunning = [...items].reverse().find((t) => t.status === "running")
  const summaryLabel = live
    ? (latestRunning ? latestRunning.label : `执行中 · ${items.length} 步`)
    : `${items.length} 步`
  return (
    <details className={`turn-process pm-trace${live ? " pm-trace-live" : ""}`} open={live} style={{ marginBottom: 6 }}>
      <summary className="process-head" style={{ cursor: "pointer", fontSize: 12, opacity: 0.78 }}>
        {summaryLabel}
      </summary>
      <div style={{ display: "grid", gap: 4, marginTop: 4, fontSize: 12, opacity: 0.85 }}>
        {items.map((step) => (
          <div key={step.id} style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
            <span style={{ minWidth: 0, overflowWrap: "anywhere" }}>
              <strong>{step.label}</strong>
              {step.detail ? ` · ${step.detail}` : ""}
            </span>
            <span style={{ flex: "none", opacity: 0.7 }}>{step.status}</span>
          </div>
        ))}
      </div>
    </details>
  )
}

export function PmHubConversation({
  contactId,
  pmHubState,
  draft,
  manage,
}: {
  contactId: string
  pmHubState: PmHubSnapshot | null
  draft: ComposerDraft
  manage(): void
}) {
  const api = typeof window !== "undefined" ? window.flybots?.pmHubChat : undefined
  const rawPmId = contactId.startsWith("hub:") ? contactId.slice(4) : contactId
  const peer = pmHubState?.pms.find((p) => p.pmId === rawPmId) ?? null
  const [snapshot, setSnapshot] = useState<PmChatSnapshot | null>(null)
  const [optimistic, setOptimistic] = useState<PmMessage[]>([])
  const [notice, setNotice] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const loadSeq = useRef(0)
  const liveRef = useRef(true)

  const contact = snapshot?.contacts.find((c) => c.id === contactId)
  const displayName = peer?.name || contact?.name || rawPmId.slice(0, 12)
  const hostLabel = formatHubHostLabel(peer?.hostname || contact?.hostname)
  const peerOnline = peer ? peer.online : (contact?.online ?? true)
  const thread = snapshot?.conversation?.threads[0]
  const nativeMessages = thread?.messages ?? []
  const nativeIds = new Set(nativeMessages.map((m) => m.id))
  const pendingOptimistic = optimistic.filter((m) => !nativeIds.has(m.id))
  const working = thread?.state === "WORKING"
  const queuedCount = thread?.queuedCount ?? 0

  const fetchChat = useCallback(async (op: "open" | "refresh", quiet = false) => {
    if (!api) return
    const seq = ++loadSeq.current
    if (!quiet) setLoading(true)
    try {
      const res = await api({ op, contactId })
      if (!liveRef.current || seq !== loadSeq.current) return
      if (res.ok) {
        setSnapshot(res.value)
        if (!quiet) setNotice(null)
      } else if (!quiet) {
        setNotice(res.error.message)
      }
    } finally {
      if (liveRef.current && seq === loadSeq.current && !quiet) setLoading(false)
    }
  }, [api, contactId])

  useEffect(() => {
    liveRef.current = true
    setSnapshot(null)
    setOptimistic([])
    setNotice(null)
    void fetchChat("open")
    const off = window.flybots?.onPmHubChat?.((payload) => {
      if (!liveRef.current || payload.contactId !== contactId) return
      setSnapshot(payload.snapshot)
    })
    return () => {
      liveRef.current = false
      loadSeq.current += 1
      off?.()
    }
  }, [contactId, fetchChat])

  useEffect(() => {
    if (working || queuedCount > 0) return
    const timer = setInterval(() => {
      void fetchChat("refresh", true)
    }, 8_000)
    return () => clearInterval(timer)
  }, [fetchChat, working, queuedCount])

  useEffect(() => {
    if (optimistic.length === 0) return
    const ids = new Set(nativeMessages.map((m) => m.id))
    const remaining = optimistic.filter((m) => !ids.has(m.id))
    if (remaining.length !== optimistic.length) setOptimistic(remaining)
  }, [nativeMessages, optimistic])

  const send = async (value: string) => {
    const text = value.trim()
    if (!text) return false
    if (!api) {
      setNotice("当前版本暂不支持账号 PM 对话。")
      return false
    }
    if (text.length > 4096) {
      setNotice("单条消息最多 4096 个字符，请分开发送。")
      return false
    }
    const submission = crypto.randomUUID()
    setNotice(null)
    setOptimistic((prev) => [
      ...prev,
      { id: submission, role: "ROLE_USER", text, delivery: peerOnline ? "sending" : "queued" },
    ])
    // Return immediately so Composer clears the input with native feel.
    void api({ op: "send", contactId, text, submission }).then((res) => {
      if (!liveRef.current) return
      if (res.ok) {
        setSnapshot(res.value)
      } else {
        setNotice(res.error.message)
      }
    }).finally(() => {
      if (liveRef.current) setOptimistic((prev) => prev.filter((m) => m.id !== submission))
    })
    return true
  }

  const gate: ComposerGate = {
    enabled: !!api,
    reason: !api
      ? "账号 PM 对话需要桌面客户端。"
      : peerOnline
        ? null
        : "对方当前离线，发送后会排队并在对方上线时自动送达",
    canCancel: false,
  }
  const onQuote = api ? draft.answer : undefined
  const allMessages = [...nativeMessages, ...pendingOptimistic]
  const lastSent = allMessages.findLast((m) => m.role === "ROLE_USER")
  const statusLine = !peerOnline
    ? (hostLabel ? `离线 · 来自 ${hostLabel} · 发送后会排队并在上线时自动送达` : "离线 · 发送后会排队并在上线时自动送达")
    : snapshot?.notice || (hostLabel ? `来自 ${hostLabel} · P2P` : peer ? `${peer.clientKind} · P2P` : "")

  return (
    <div className="conversation-layout">
      <div className="conversation-chat">
        <ConversationHeader
          agentName={displayName}
          sourceHost={hostLabel || undefined}
          agentRef={`pm:${contactId}`}
          onOpenSettings={manage}
        />
        <MessageList content={snapshot ?? allMessages} outgoing={lastSent?.id}>
          {loading && allMessages.length === 0 && (
            <p className="note" role="status">正在连接 {displayName}…</p>
          )}
          {!loading && allMessages.length === 0 && (
            <p className="note">{peerOnline ? `给 ${displayName} 发消息` : `对方离线 · 给 ${displayName} 发的消息会排队`}</p>
          )}
          {allMessages.map((m) => {
            if (m.role === "ROLE_USER") {
              const meta = m.delivery === "queued"
                ? "排队中"
                : m.delivery === "sending"
                  ? "发送中…"
                  : m.delivery === "working"
                    ? "处理中…"
                    : m.delivery === "failed"
                      ? (m.error || "发送失败")
                      : ""
              return (
                <article className="turn" key={m.id}>
                  <div className="user-message" data-message="">
                    <div className="bubble user"><UserText text={m.text} /></div>
                    <div className="user-meta">
                      {meta && <span style={{ marginRight: 8, opacity: m.delivery === "failed" ? 1 : 0.72, color: m.delivery === "failed" ? "#dc2626" : undefined }}>{meta}</span>}
                      <MessageActions name="我" text={m.text} onQuote={onQuote} />
                    </div>
                  </div>
                </article>
              )
            }
            return (
              <article className="turn" key={m.id}>
                <AgentMessage icon={builtinAgentIcon(undefined, contactId)} name={displayName}>
                  <div data-message="">
                    {m.trace && m.trace.length > 0 && <TraceDetails items={m.trace} />}
                    <div className="bubble agent"><Markdown text={m.text} /></div>
                    <MessageActions name={displayName} text={m.text} onQuote={onQuote} />
                  </div>
                </AgentMessage>
              </article>
            )
          })}
          {working && (
            <article className="turn" key="live-trace">
              <AgentMessage icon={builtinAgentIcon(undefined, contactId)} name={displayName}>
                <div data-message="">
                  {thread?.trace && thread.trace.length > 0
                    ? <TraceDetails items={thread.trace} live />
                    : <div className="note" role="status">对方正在处理中…</div>}
                  {thread?.partialReply && (
                    <div className="bubble agent"><Markdown text={thread.partialReply} /></div>
                  )}
                </div>
              </AgentMessage>
            </article>
          )}
        </MessageList>
        {(statusLine || queuedCount > 0) && (
          <div className="note" role="status">
            {statusLine}
            {queuedCount > 0 ? ` · ${queuedCount} 条待发送` : ""}{" "}
            <button type="button" className="quiet" onClick={() => void fetchChat("refresh")}>刷新</button>
            <button type="button" className="quiet" onClick={manage}>连接设置</button>
          </div>
        )}
        <Composer
          draft={draft}
          gate={gate}
          agentName={displayName}
          notice={notice}
          onDismissNotice={() => setNotice(null)}
          onSend={send}
          onCancel={() => {}}
        />
      </div>
    </div>
  )
}
