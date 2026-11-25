// The Qoder Cloud Agents of this Flybots and whether each can join a group, read from the main process while a dialog or panel that
// offers them is open (the answer changes within seconds: a connection is registered with VoxLoom a moment after it is made).
import { useEffect, useState } from "react"
import type { QcaGroupTargetView } from "../../shared/groups.ts"

const REFRESH_MS = 4_000

/** `null` until the first answer (the picker says it is reading); an empty list when there is none or main could not say. */
export function useQcaGroupTargets(active: boolean): QcaGroupTargetView[] | null {
  const [targets, setTargets] = useState<QcaGroupTargetView[] | null>(null)
  useEffect(() => {
    if (!active) return
    let live = true
    const read = async (): Promise<void> => {
      const result = await window.flybots.qcaGroupTargets()
      if (live) setTargets(result.ok ? result.value : [])
    }
    void read()
    const timer = setInterval(() => { void read() }, REFRESH_MS)
    return () => { live = false; clearInterval(timer) }
  }, [active])
  return targets
}
