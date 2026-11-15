import { useEffect, useState } from "react"

/** The clock, advanced every `everyMs`: enough to show an expiry passing, and not a call to anyone. */
export function useNow(everyMs = 30_000): number {
  const [now, setNow] = useState(Date.now())
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), everyMs); return () => clearInterval(timer) }, [everyMs])
  return now
}
