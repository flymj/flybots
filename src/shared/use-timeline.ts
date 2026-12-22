import { useCallback, useLayoutEffect, useRef, useState } from "react"

// Follow live text and keyboard/composer resizes only while the reader is at
// the end. Manual expansion of a run changes the content height without a
// message event, so measuring it must not scroll the opened details away.
export function useTimeline(sessionId: string | undefined, entry: unknown, extra?: unknown) {
  const timeline = useRef<HTMLDivElement>(null)
  const inner = useRef<HTMLDivElement>(null)
  const pinned = useRef(true)
  const [showJump, setShowJump] = useState(false)
  const measure = useCallback(() => {
    const element = timeline.current
    if (!element) return
    const atEnd = element.scrollHeight - element.scrollTop - element.clientHeight < 48
    pinned.current = atEnd
    setShowJump(!atEnd)
  }, [])
  const jump = useCallback(() => {
    pinned.current = true
    setShowJump(false)
    if (timeline.current) timeline.current.scrollTop = timeline.current.scrollHeight
  }, [])
  const follow = useCallback(() => { if (pinned.current) jump() }, [jump])
  useLayoutEffect(() => {
    jump()
    if (!timeline.current || !inner.current) return
    const viewport = new ResizeObserver(follow)
    const messages = new ResizeObserver(measure)
    viewport.observe(timeline.current)
    messages.observe(inner.current)
    return () => { viewport.disconnect(); messages.disconnect() }
  }, [sessionId, jump, follow, measure])
  useLayoutEffect(follow, [entry, extra, follow])
  const away = useCallback(() => !pinned.current, [])
  return { timeline, inner, jump, showJump, follow, measure, away }
}
