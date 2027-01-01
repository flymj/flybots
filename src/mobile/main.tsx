// The Capacitor entry: the very same shared workspace, on the native gateway
// (QCA plus the A2A surface: the vendored client over the native transport).
import "katex/contrib/copy-tex" // copying a formula copies its LaTeX
import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { createRoot } from "react-dom/client"
import type { WorkspaceGateway } from "../qca-ui/useQcaWorkspace.ts"
import { QcaWorkspace } from "../qca-ui/QcaWorkspace.tsx"
import { mobileDictation } from "./dictation.ts"
import { mobileVoice } from "./voice.ts"
import { FlybotsQca, mobileGateway, type StreamFailure } from "./gateway.ts"

import { MobileMarkdown } from "../qca-ui/MessageImages.tsx"
import { MobileAgentMarkdown } from "../qca-ui/MobileAgentMarkdown.tsx"

function MobileRoot() {
  const [streamFailure, setStreamFailure] = useState<StreamFailure | undefined>(undefined)
  const [pmHubRefreshKey, setPmHubRefreshKey] = useState(0)
  const gatewayRef = useRef<WorkspaceGateway | undefined>(undefined)
  if (gatewayRef.current === undefined) gatewayRef.current = mobileGateway(setStreamFailure)
  useEffect(() => {
    let active = true
    let handle: { remove(): Promise<void> } | undefined
    void FlybotsQca.addListener("pmHubChanged", () => {
      if (active) setPmHubRefreshKey(k => k + 1)
    }).then(h => {
      if (!active) void h.remove()
      else handle = h
    }).catch(() => undefined)
    return () => {
      active = false
      void handle?.remove()
    }
  }, [])
  useLayoutEffect(() => {
    const viewport = window.visualViewport
    const root = document.getElementById("root")
    if (!viewport || !root) return
    const fit = () => {
      if (viewport.scale !== 1) return
      root.style.setProperty("--visible-height", viewport.height + "px")
      root.style.setProperty("--visible-top", viewport.offsetTop + "px")
    }
    fit()
    viewport.addEventListener("resize", fit)
    viewport.addEventListener("scroll", fit)
    return () => {
      viewport.removeEventListener("resize", fit)
      viewport.removeEventListener("scroll", fit)
    }
  }, [])
  return <QcaWorkspace dictation={mobileDictation} voice={mobileVoice} gateway={gatewayRef.current} a2aRefreshKey={pmHubRefreshKey} onOpenPmLinks={() => FlybotsQca.pmLinks()}
    copyText={async (text) => { await FlybotsQca.copyText({ text }) }}
    {...(streamFailure !== undefined ? { streamFailure } : {})} />
}

createRoot(document.getElementById("root")!).render(<MobileMarkdown.Provider value={MobileAgentMarkdown}><MobileRoot /></MobileMarkdown.Provider>)
