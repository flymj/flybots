import { useEffect, useState, type ReactNode } from "react"
import type { FlybotsApi } from "../../shared/ipc.ts"

export function DesktopWindow({ api, children }: { api: FlybotsApi; children: ReactNode }) {
  const [fullscreen, setFullscreen] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let useInitial = true
    const unsubscribe = api.onFullscreenChanged(value => {
      useInitial = false
      setFullscreen(value)
      setError(null)
    })
    void api.fullscreenStatus().then(result => { if (useInitial && result.ok) setFullscreen(result.value) })
    return () => { useInitial = false; unsubscribe() }
  }, [api])

  async function exitFullscreen() {
    setError(null)
    const result = await api.exitFullscreen()
    if (!result.ok) setError(result.error.message)
  }

  return <div className="desktop-window">
    {fullscreen && <div className="fullscreen-toolbar">
      {error && <span role="status">{error}</span>}
      <button type="button" onClick={() => { void exitFullscreen() }}>Exit full screen</button>
    </div>}
    <div className="desktop-window-content">{children}</div>
  </div>
}
