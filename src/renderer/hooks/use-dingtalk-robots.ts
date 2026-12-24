// The DingTalk robots of the selected engine and the robot chat that is open: read when shown, then every few seconds, because people in the
// group write whenever they like. `onActivity` tells the caller to read the conversation's runs again.
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { engineWords } from "../../shared/engine-words.ts"
import { ROBOT_CHAT_ID, type RobotChatDetailView, type RobotView } from "../../shared/dingtalk-robots.ts"

const LIST_MS = 15_000
const CHAT_MS = 4_000

export function useDingTalkRobots(input: { botId: string | null; enabled: boolean; conversation: string | null; onActivity(conversation: string): void }) {
  const { botId, enabled } = input
  const [listed, setListed] = useState<{ botId: string; robots: RobotView[] } | null>(null)
  const [opened, setOpened] = useState<{ key: string; detail: RobotChatDetailView | null; error: string | null } | null>(null)
  const conversation = enabled && input.conversation !== null && ROBOT_CHAT_ID.test(input.conversation) ? input.conversation : null
  const key = `${botId ?? ""}|${conversation ?? ""}`
  const latest = useRef({ botId, key, onActivity: input.onActivity })
  latest.current = { botId, key, onActivity: input.onActivity }

  const refresh = useCallback(async (): Promise<void> => {
    if (!enabled || botId === null) return
    const result = await window.flybots.listDingTalkRobots(botId)
    // A failed read keeps what was shown: the next one is seconds away.
    if (result.ok && latest.current.botId === botId) setListed({ botId, robots: result.value })
  }, [botId, enabled])
  useEffect(() => {
    if (!enabled) return
    void refresh()
    const timer = setInterval(() => { if (document.visibilityState === "visible") void refresh() }, LIST_MS)
    return () => clearInterval(timer)
  }, [enabled, refresh])

  const robots = useMemo(() => enabled && listed?.botId === botId ? listed.robots : [], [enabled, listed, botId])
  // A group conversation of Flybots' own has the same kind of id: only the engine knows which are DingTalk's.
  const seen = useRef("")
  const readChat = useCallback(async (): Promise<void> => {
    if (botId === null || conversation === null) return
    const result = await window.flybots.getDingTalkRobotChat(botId, conversation)
    if (latest.current.key !== key) return
    if (!result.ok) {
      setOpened((now) => result.error.code === "not_found" ? { key, detail: null, error: null } : { key, detail: now?.key === key ? now.detail : null, error: engineWords(result.error.message) })
      return
    }
    setOpened({ key, detail: result.value, error: null })
    const last = result.value.messages.at(-1)
    const mark = `${key}|${last?.id ?? ""}|${last?.status ?? ""}`
    if (seen.current !== mark) { seen.current = mark; latest.current.onActivity(conversation) }
  }, [botId, conversation, key])
  useEffect(() => {
    if (conversation === null) return
    void readChat()
    const timer = setInterval(() => { if (document.visibilityState === "visible") void readChat() }, CHAT_MS)
    return () => clearInterval(timer)
  }, [conversation, readChat])

  /** The error to show, or null when the chat was cleared. */
  const clear = useCallback(async (): Promise<string | null> => {
    if (botId === null || conversation === null) return "没有打开的钉钉群。"
    const result = await window.flybots.clearDingTalkRobotChat(botId, conversation)
    if (!result.ok) return engineWords(result.error.message)
    if (latest.current.key === key) setOpened({ key, detail: result.value, error: null })
    void refresh()
    return null
  }, [botId, conversation, key, refresh])

  const open = conversation !== null && opened?.key === key ? opened : null
  return { robots, detail: open?.detail ?? null, detailError: open?.error ?? null, clear, refresh }
}
