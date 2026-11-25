// Replies of YOUR Agents held for you ("Ask me first"), per group, for the badge on a group's row while it is not open. The engine reports them
// on the group itself, so the main process reads each group; this polls when the list changes and every 30 s (and when the window is focused).
import { useEffect, useState } from "react"

export function useHeldDrafts(listKey: string, enabled: boolean): Readonly<Record<string, number>> {
  const [held, setHeld] = useState<Readonly<Record<string, number>>>({})
  useEffect(() => {
    if (!enabled) { setHeld({}); return }
    let live = true
    const read = (): void => { if (document.hidden) return; void window.flybots.heldGroupDrafts().then((result) => { if (live && result.ok) setHeld(result.value) }) }
    read()
    const timer = setInterval(read, 30_000)
    window.addEventListener("focus", read)
    return () => { live = false; clearInterval(timer); window.removeEventListener("focus", read) }
  }, [listKey, enabled])
  return held
}
