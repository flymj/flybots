import { useEffect, useState } from "react"
import type { FlybotsApi } from "../../shared/ipc.ts"

export function ExitFullscreen({ api }: { api: FlybotsApi }) {
  const [fullscreen, setFullscreen] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let useInitial = true
    const unsubscribe = api.onFullscreenChanged(value => {
      useInitial = false
      setFullscreen(value)
      setError(null)
    })
    void api.fullscreenStatus().then(result => { if (useInitial && result.ok) setFullscreen(result.value) }, () => undefined)
    return () => { useInitial = false; unsubscribe() }
  }, [api])

  async function exitFullscreen() {
    setError(null)
    const result = await api.exitFullscreen().catch(() => ({ ok: false as const, error: { code: "unavailable" as const, message: "Could not exit full screen." } }))
    if (!result.ok) setError(result.error.message)
  }

  if (!fullscreen) return null
  return <span className="fullscreen-control">
    <button type="button" aria-label="Exit full screen" title="Exit full screen" onClick={() => { void exitFullscreen() }}>
      <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5"><path d="M2 6h4V2m4 0v4h4M2 10h4v4m4 0v-4h4" /></svg>
    </button>
    {error && <span role="status">{error}</span>}
  </span>
}
