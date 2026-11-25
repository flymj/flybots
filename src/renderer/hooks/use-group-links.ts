// The machines groups can live on and how each is linked to the others, read from the main process while a dialog or panel that offers
// them is open (a machine's state changes within seconds: it connects, it is linked, it fails).
import { useEffect, useState } from "react"
import type { GroupLinksView } from "../../shared/groups.ts"

const REFRESH_MS = 4_000

/** `null` until the first answer. */
export function useGroupLinks(active: boolean): GroupLinksView | null {
  const [view, setView] = useState<GroupLinksView | null>(null)
  useEffect(() => {
    if (!active) return
    let live = true
    const read = async (): Promise<void> => {
      const result = await window.flybots.groupLinks()
      if (live && result.ok) setView(result.value)
    }
    void read()
    const timer = setInterval(() => { void read() }, REFRESH_MS)
    return () => { live = false; clearInterval(timer) }
  }, [active])
  return view
}
