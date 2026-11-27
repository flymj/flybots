// The Capacitor entry: the very same shared workspace, on the native gateway.
import { useRef, useState } from "react"
import { createRoot } from "react-dom/client"
import type { QcaGateway } from "../qca-ui/gateway.ts"
import { QcaWorkspace } from "../qca-ui/QcaWorkspace.tsx"
import { mobileGateway, type StreamFailure } from "./gateway.ts"

function MobileRoot() {
  const [streamFailure, setStreamFailure] = useState<StreamFailure | undefined>(undefined)
  const gatewayRef = useRef<QcaGateway | undefined>(undefined)
  if (gatewayRef.current === undefined) gatewayRef.current = mobileGateway(setStreamFailure)
  return <QcaWorkspace gateway={gatewayRef.current} {...(streamFailure !== undefined ? { streamFailure } : {})} />
}

createRoot(document.getElementById("root")!).render(<MobileRoot />)