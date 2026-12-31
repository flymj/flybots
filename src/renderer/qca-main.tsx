// Desktop entry for the shared QCA workspace. Adapts the preload's typed
// `window.flybots.qcaShell` surface to the platform-neutral QcaGateway: every
// Result is unwrapped, events arrive through `onQcaSession`, and the PAT and
// origin stay in the main process. A stream the main process could not open is
// reported to the workspace as a real failure banner, never guessed away.
import "katex/contrib/copy-tex" // copying a formula copies its LaTeX
import { useRef, useState } from "react"
import { createRoot } from "react-dom/client"
import { createA2aBackendProxy, type FlybotsApi } from "../shared/ipc.ts"
import { pmBot } from "../qca-ui/pm-chat-model.ts"
import type { Result } from "../shared/model.ts"
import type { A2aBotHistorySnapshot } from "../qca-ui/a2a-history.ts"
import { QcaSettingsError, type QcaEventSink, type QcaUnsubscribe } from "../qca-ui/gateway.ts"
import type { WorkspaceGateway } from "../qca-ui/useQcaWorkspace.ts"
import { QcaWorkspace } from "../qca-ui/QcaWorkspace.tsx"
import type { VoiceClient } from "../qca-ui/voice-client.ts"
import { BuiltinIme } from "./components/BuiltinIme.tsx"
import { ExitFullscreen } from "./components/DesktopWindow.tsx"
import { createDesktopVoiceClient } from "./qca-voice.ts"

type StreamFailure = { sessionId: string; message: string }

async function unwrap<T>(call: Promise<Result<T>>): Promise<T> {
  const result = await call
  if (!result.ok) throw new Error(result.error.message)
  return result.value
}

async function unwrapSettings<T>(call: Promise<Result<T>>): Promise<T> {
  const result = await call.catch(() => {
    throw new QcaSettingsError("unavailable", "Flybots could not reach Qoder settings. Reopen the Bot’s settings and try again.")
  })
  if (!result.ok) throw new QcaSettingsError(result.error.code, result.error.message)
  return result.value
}

function desktopGateway(api: FlybotsApi, reportStream: (failure: StreamFailure | undefined) => void): WorkspaceGateway {
  const shell = api.qcaShell
  const chat = api.a2aShell?.pmChat
  let saved: ReturnType<typeof pmBot>[] = []
  return {
    credentialState: input => unwrap(shell.credentialState(input.region)),
    connect: input => unwrap(shell.connect(input.region)),
    disconnect: input => unwrap(shell.disconnect(input.region)),
    addConnection: input => unwrapSettings(shell.addConnection(input)),
    workspaceConnections: input => unwrapSettings(shell.workspaceConnections(input)),
    openConnectionHelp: async input => { await unwrapSettings(shell.openConnectionHelp(input)) },
    catalog: input => unwrap(shell.catalog(input?.region === undefined ? undefined : { region: input.region })),
    ...(typeof api.marketplaceSearch === "function" && typeof api.marketplaceApply === "function" ? {
      searchMarketplace: (qcaBotId, query, refresh) => unwrap(api.marketplaceSearch({ target: { qcaBotId }, query, refresh })),
      applyMarketplace: (qcaBotId, revision, packageId, entryId, enable, importIntoQca) => unwrap(api.marketplaceApply({ target: { qcaBotId }, revision, packageId, entryId, enable, ...(importIntoQca === true && { importIntoQca }) })),
    } : {}),
    agentSettings: botId => unwrapSettings(shell.agentSettings(botId)),
    updateAgentSettings: (botId, change) => unwrapSettings(shell.updateAgentSettings(botId, change)),
    createEnvironment: input => unwrap(shell.createEnvironment(input)),
    ...(typeof shell.botModels === "function" ? { botModels: (region: "global" | "cn") => unwrap(shell.botModels(region)) } : {}),
    createBot: input => unwrap(shell.createBot(input)),
    sessions: input => unwrap(shell.sessions(input.botId)),
    session: input => unwrap(shell.session(input.sessionId)),
    history: input => unwrap(shell.history(input.sessionId, input.after)),
    ...(typeof shell.sessionModels === "function" ? { sessionModels: (botId: string) => unwrap(shell.sessionModels(botId)) } : {}),
    createSession: input => unwrap(shell.createSession({ qcaBotId: input.botId, ...(input.modelOverride === undefined ? {} : { modelOverride: input.modelOverride }), ...(input.title !== undefined ? { title: input.title } : {}), submission: input.submission })),
    send: input => unwrap(shell.send(input)),
    confirm: input => unwrap(shell.confirm(input)),
    cancel: input => unwrap(shell.cancel(input.sessionId, input.submission)),
    notificationState: () => unwrap(shell.notificationState()),
    registerNotifications: () => unwrap(shell.registerNotifications()),
    unregisterNotifications: () => unwrap(shell.unregisterNotifications()),
    // A2A (Task 4): the key, pin and Authorization header stay in the main
    // process; the page gets bot views and the vendored backend over IPC.
    ...(api.a2aShell && typeof api.a2aShell.bots === "function" ? {
      ...(chat && {pmChat: (input: Parameters<typeof chat>[0]) => unwrap(chat(input))}),
      a2aBots: async () => {
        const [ordinary, roster] = await Promise.all([
          unwrap(api.a2aShell.bots()), chat && unwrap(chat({op:"list"})).catch(() => undefined),
        ])
        if (roster) saved = roster.contacts.filter(c => c.state !== "revoked").map(pmBot)
        return [...ordinary, ...saved]
      },
      a2aPickFiles: (input: { botId: string }) => unwrap(api.a2aPickFiles(input)),
      a2aShowFile: async (input: Parameters<FlybotsApi["a2aShowFile"]>[0]) => { await unwrap(api.a2aShowFile(input)) },
      a2aSaveFiles: async (input: Parameters<FlybotsApi["a2aSaveFiles"]>[0]) => { await unwrap(api.a2aSaveFiles(input)) },
      a2aPaste: () => unwrap(api.a2aShell.paste()),
      a2aRemove: async (input: { botId: string }) => { await unwrap(api.a2aShell.remove(input.botId)) },
      a2aBackend: (input: { botId: string }) => Promise.resolve(createA2aBackendProxy(api, input.botId)),
      ...(typeof api.a2aShell.historyRead === "function" ? { a2aLoadHistory: () => unwrap(api.a2aShell.historyRead()) } : {}),
      ...(typeof api.a2aShell.historyWrite === "function" ? { a2aSaveHistory: async (input: { botId: string; snapshot: A2aBotHistorySnapshot }) => { await unwrap(api.a2aShell.historyWrite(input.botId, input.snapshot)) } } : {}),
    } : {}),
    attach(sessionId: string, after: string | undefined, onEvent: QcaEventSink): QcaUnsubscribe {
      // Subscribe first, then ask the main process to open the stream.
      const off = api.onQcaSession(sessionId, onEvent)
      let detached = false
      void shell.attach(sessionId, after).then(result => {
        // The cleanup already sent detach. A late acknowledgement must not
        // tear down a newer stream if the user reopened this session.
        if (detached) return
        if (result.ok) reportStream(undefined)
        else reportStream({ sessionId, message: result.error.message })
      }, (error: unknown) => {
        if (!detached) reportStream({ sessionId, message: error instanceof Error ? error.message : "The event stream could not be opened." })
      })
      return () => {
        detached = true
        off()
        reportStream(undefined)
        void shell.detach(sessionId)
      }
    },
  }
}

function DesktopRoot({ api }: { api: FlybotsApi }) {
  const [streamFailure, setStreamFailure] = useState<StreamFailure | undefined>(undefined)
  const gatewayRef = useRef<WorkspaceGateway | undefined>(undefined)
  if (gatewayRef.current === undefined) gatewayRef.current = desktopGateway(api, setStreamFailure)
  const voiceRef = useRef<VoiceClient | undefined>(undefined)
  if (voiceRef.current === undefined && typeof api.voiceSettings === "function" && typeof api.startVoice === "function") {
    voiceRef.current = createDesktopVoiceClient(api)
  }
  return (
    <QcaWorkspace
      windowControl={<ExitFullscreen api={api} />}
      gateway={gatewayRef.current}
      voice={voiceRef.current}
      {...(streamFailure !== undefined ? { streamFailure } : {})}
      onOpenLocal={() => { void api.appPage("local") }}
      {...(api.pmLink && { onOpenPmLinks: async () => { await unwrap(api.appPage("local", "agent-links")) } })}
      onOpenCollaboration={async (qcaBotId, signal) => {
        await unwrap(api.qcaShell.openCollaboration(qcaBotId, "prepare"))
        if (!signal.aborted) await unwrap(api.qcaShell.openCollaboration(qcaBotId, "open"))
      }}
      onSecureEnded={(listener) => api.onSecureEnded(() => listener())}
    />
  )
}

const api = (window as { flybots?: FlybotsApi }).flybots
const root = document.getElementById("root")!
if (!api || !api.qcaShell) {
  // A real, actionable state: this page only works inside the Flybots desktop app.
  root.innerHTML = ""
  const box = document.createElement("div")
  box.className = "qca"
  box.dataset.layout = "desktop"
  const note = document.createElement("div")
  note.className = "qca-placeholder"
  const title = document.createElement("h2")
  title.textContent = "Open this page inside Flybots"
  const text = document.createElement("p")
  text.textContent = "The QCA workspace talks to Qoder through the Flybots desktop app. Start Flybots and open it there."
  note.append(title, text)
  box.append(note)
  root.append(box)
} else {
  // After the workspace in the page, so it draws above its dialogs; the class gives it the workspace's theme (ime.css).
  const imeHost = document.createElement("div")
  imeHost.className = "qca ime-host"
  document.body.append(imeHost)
  createRoot(root).render(<><DesktopRoot api={api} /><BuiltinIme host={imeHost} /></>)
}
