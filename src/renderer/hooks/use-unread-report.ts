import { useEffect, useRef } from "react"

/** Tells the main process the unread total whenever it changes (and once on mount, so a restart clears a stale badge). */
export function useUnreadReport(count: number): void {
  const sent = useRef<number | null>(null)
  useEffect(() => {
    if (sent.current === count) return
    sent.current = count
    void window.flybots.reportUnread(count)
  }, [count])
}
