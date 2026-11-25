import { useEffect, useRef, useState } from "react"

/** How long a working run may send nothing before the page says so. Presentation only: nothing is cancelled. */
export const QUIET_MS = 60_000
export const QUIET_WORDS = "Still waiting for the model… nothing has arrived for a minute. It may be slow, or its endpoint may not be answering. You can keep waiting, or press Stop."

/** Whether a run that last changed at `changedAt` has been quiet for `QUIET_MS` at `now`. */
export const isQuiet = (changedAt: number, now: number, active: boolean): boolean => active && now - changedAt >= QUIET_MS

/** True once `signature` (anything that changes when the run shows progress) has not changed for a minute while `active`. */
export function useQuiet(signature: string, active: boolean, quietMs = QUIET_MS): boolean {
  const changed = useRef({ signature, at: Date.now() })
  const [quiet, setQuiet] = useState(false)
  if (changed.current.signature !== signature) changed.current = { signature, at: Date.now() }
  useEffect(() => {
    setQuiet(false)
    if (!active) return
    const wait = Math.max(0, changed.current.at + quietMs - Date.now())
    const timer = setTimeout(() => setQuiet(true), wait)
    return () => clearTimeout(timer)
  }, [signature, active, quietMs])
  return quiet
}
