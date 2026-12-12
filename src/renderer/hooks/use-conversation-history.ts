import { useCallback, useRef } from "react"
import type { ChatAction } from "../state/chat.ts"

/** Tag the read before IPC so both windows reconcile against the same reducer boundary. */
export function useConversationHistory(
  dispatchChat: (conversationId: string, action: ChatAction) => void,
  hasTurns: (conversationId: string) => boolean,
) {
  const inFlight = useRef(new Map<string, { joined: boolean }>())
  return useCallback(async (botId: string, conversationId: string, skipEmpty = false): Promise<void> => {
    const key = JSON.stringify([botId, conversationId])
    const pending = inFlight.current.get(key)
    if (!hasTurns(conversationId) && pending !== undefined) {
      // The Open in Flybots request and selection effect often read the same cold chat.
      pending.joined = true
      return
    }
    const read = { joined: false }
    inFlight.current.set(key, read)
    try {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const request = Symbol()
        dispatchChat(conversationId, { type: "history_started", request })
        let result: Awaited<ReturnType<typeof window.flybots.conversationRuns>> | undefined
        try { result = await window.flybots.conversationRuns(botId, conversationId) } catch { /* A failed read leaves live history intact. */ }
        if (result?.ok && (!skipEmpty || result.value.length > 0)) {
          dispatchChat(conversationId, { type: "history", request, turns: result.value })
        } else {
          // Quick ask deliberately ignores an empty snapshot. That is not a failed read.
          const error = result?.ok ? undefined : result?.error ?? { code: "unavailable", message: "The app did not answer." }
          dispatchChat(conversationId, { type: "history_failed", request, error })
        }
        // A joined caller may know about a newer turn. Apply the first useful view
        // immediately and take one fresh snapshot for the joined request.
        if (!read.joined || inFlight.current.get(key) !== read) break
      }
    } finally {
      if (inFlight.current.get(key) === read) inFlight.current.delete(key)
    }
  }, [dispatchChat, hasTurns])
}
