import { useLayoutEffect, type ReactNode } from "react"
import { Icon } from "../../shared/Icon.tsx"
import { useTimeline } from "../../shared/use-timeline.ts"

/** Each conversation mounts its own reader. Only an explicit send or a jump
 * resumes following while the user is reading earlier messages. */
export function MessageList({ compact, group, content, extra, outgoing, children }: {
  compact?: boolean
  group?: boolean
  content: unknown
  extra?: unknown
  outgoing?: string | undefined
  children: ReactNode
}) {
  const scroll = useTimeline(undefined, content, extra)
  useLayoutEffect(() => {
    if (outgoing !== undefined) scroll.jump()
  }, [outgoing, scroll.jump])
  return (
    <div className={group ? "chat group-chat" : compact ? "chat chat-compact" : "chat"}
      ref={scroll.timeline} onScroll={scroll.measure}
      onLoadCapture={event => { if (event.target instanceof HTMLImageElement) scroll.follow() }}>
      <div className={group ? "group-timeline" : "chat-timeline"} ref={scroll.inner}>{children}</div>
      {!compact && scroll.showJump && (
        <div className="chat-jump">
          <button type="button" aria-label="Jump to latest message" title="Jump to latest message"
            onPointerDown={event => event.preventDefault()} onClick={scroll.jump}>
            <Icon name="arrow-down" size={18} /> Latest
          </button>
        </div>
      )}
    </div>
  )
}
