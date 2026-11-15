import { useEffect, useRef } from "react"
import type { IpcError, LoggedRunEvent, Result, RunViewModel } from "../../shared/model.ts"
import { runsToFollow, type ChatAction, type ChatState } from "../state/chat.ts"

/**
 * Keeps every unfinished run of every chat attached to its live stream: listen first, then attach, so the replay
 * cannot be missed. `botIdFor` says which bot a conversation belongs to. Shared by the chat and quick-ask windows.
 */
export function useRunFollower(options: {
  chats: Record<string, ChatState>
  botIdFor(conversationId: string): string | null
  dispatchChat(conversationId: string, action: ChatAction): void
  onEnd?(conversationId: string, run: RunViewModel | null): void
  /** Every event of a followed run, after it was applied to the chat. */
  onEvent?(conversationId: string, runId: string, event: LoggedRunEvent): void
}): void {
  const { chats, botIdFor, dispatchChat, onEnd, onEvent } = options
  const followed = useRef(new Map<string, () => void>())
  // The latest callbacks, without re-subscribing every render.
  const latest = useRef({ botIdFor, dispatchChat, onEnd, onEvent })
  latest.current = { botIdFor, dispatchChat, onEnd, onEvent }
  useEffect(() => {
    const wanted = new Map<string, string>()
    for (const [id, chat] of Object.entries(chats)) for (const runId of runsToFollow(chat)) wanted.set(runId, id)
    for (const [runId, conversationId] of wanted) {
      if (followed.current.has(runId)) continue
      const botId = latest.current.botIdFor(conversationId)
      if (botId === null) continue
      const off = window.flybots.onRun(runId, (message) => {
        if (message.type === "event") { latest.current.dispatchChat(conversationId, { type: "event", runId, event: message.event }); latest.current.onEvent?.(conversationId, runId, message.event) }
        else { latest.current.dispatchChat(conversationId, { type: "end", runId, run: message.run, error: message.error }); latest.current.onEnd?.(conversationId, message.run) }
      })
      followed.current.set(runId, off)
      void window.flybots.attachRun(botId, runId).then((r: Result<null>) => {
        if (!r.ok) latest.current.dispatchChat(conversationId, { type: "end", runId, run: null, error: r.error satisfies IpcError })
      })
    }
    for (const [runId, off] of followed.current) if (!wanted.has(runId)) { off(); followed.current.delete(runId) }
  }, [chats])
  useEffect(() => () => { for (const off of followed.current.values()) off() }, [])
}
