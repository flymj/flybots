// The Capacitor side of the QCA gateway. Every operation is a typed call into
// the native FlybotsQca plugin (Task 5): the PAT is entered in SwiftUI, stored
// in the Keychain and attached by URLSession — it never crosses this bridge,
// and no method here accepts a token, an origin, a URL or a header bag.
// Until the native plugin is installed, calls reject with the platform's real
// "not implemented" error, which the workspace shows as a real failure state.
import { QCA_SETTINGS_EFFORT_ID, QCA_SETTINGS_MODEL_ID } from "../shared/agent-settings.ts"
import type { AgentSessionModelOverride } from "../shared/agent-settings.ts"
import type { PluginListenerHandle } from "@capacitor/core"
import type { A2aGateway, AccountGateway } from "../qca-ui/a2a-gateway.ts"
import { sanitizeA2aBotHistory, sanitizeA2aHistoryMap } from "../qca-ui/a2a-history.ts"
import { SAVE_ALL_NAME } from "../shared/attachments.ts"
import { zipOf } from "../shared/zip.ts"
import type { QcaGateway, QcaEventSink, QcaUnsubscribe } from "../qca-ui/gateway.ts"
import { isAccountBot } from "../qca-ui/account-runs.ts"
import { mobileAccount } from "./account.ts"
import { createMobileA2aBackend, encodeBase64 } from "./a2a-transport.ts"
import { FlybotsQca, pmSnapshot, type MobileQcaPlugin } from "./plugin.ts"
import { pmBot, type PmChatGateway } from "../qca-ui/pm-chat-model.ts"

export { FlybotsQca, type MobileQcaPlugin }
export type { PluginListenerHandle }

export type StreamFailure = { sessionId: string; message: string }

const messageOf = (error: unknown): string =>
  error instanceof Error && error.message ? error.message : typeof error === "object" && error !== null && "message" in error && typeof (error as { message: unknown }).message === "string" ? (error as { message: string }).message : "The native QCA bridge refused the call."

/** Capacitor's own "not implemented" wording is developer jargon; the user gets a reason and a way out. */
const bridgeError = (error: unknown): Error => {
  const message = messageOf(error)
  if (/not implemented/iu.test(message)) return new Error("The Flybots bridge is not available on this device yet. Open this workspace inside the Flybots mobile app.")
  return error instanceof Error ? error : new Error(message)
}

const call = <T>(promise: Promise<T>): Promise<T> => promise.catch((error: unknown) => { throw bridgeError(error) })

/**
 * Reads a rebuilt whitelist field only when it is the input's own key. A plain
 * property read would pick up a value inherited through the prototype chain
 * and rebuild it as an own key of the payload, slipping past the plugin's
 * Object.hasOwn guard; inherited values are dropped here instead.
 */
const own = <T extends object, K extends keyof T & string>(input: T, key: K): T[K] | undefined =>
  Object.hasOwn(input, key) ? input[key] : undefined

function modelFields(override: AgentSessionModelOverride): AgentSessionModelOverride {
  const fields = override && typeof override === "object" ? override : undefined
  const model = fields && own(fields, "model")
  const effort = fields && own(fields, "effort")
  if (typeof model !== "string" || !QCA_SETTINGS_MODEL_ID.test(model)
    || (effort !== undefined && (typeof effort !== "string" || !QCA_SETTINGS_EFFORT_ID.test(effort)))) {
    throw new Error("Choose a valid Qoder model and supported reasoning effort.")
  }
  return { model, ...(effort === undefined ? {} : { effort }) }
}

/** The native side knows the account, not its single agents. */
const nativeId = (botId: string): string => isAccountBot(botId) ? "account" : botId

/** Builds the shared gateway on top of the native plugin, including the A2A surface (Task 4). */
export function mobileGateway(reportStream?: (failure: StreamFailure | undefined) => void): QcaGateway & A2aGateway & AccountGateway & PmChatGateway {
  const account = mobileAccount(FlybotsQca)
  // Keep the last local PM projection if a later read fails; ordinary A2A
  // contacts remain available and a transient native error cannot erase rows.
  let cachedPmBots: import("../qca-ui/a2a-model.ts").A2aBot[] = []
  const a2aBackend = async ({ botId }: { botId: string }) => {
    if (isAccountBot(botId)) return account.backend(botId)
    const bots = (await call(FlybotsQca.a2aBots())).bots
    const bot = bots.find(candidate => candidate.id === botId)
    if (bot === undefined) throw new Error("This A2A agent is no longer imported on this device. Import the connection again.")
    return createMobileA2aBackend(FlybotsQca, bot)
  }
  return {
    credentialState: input => call(FlybotsQca.credentialState(input)),
    connect: input => call(FlybotsQca.connect(input)),
    disconnect: input => call(FlybotsQca.disconnect(input)),
    catalog: input => {
      const region = own(input, "region")
      return call(FlybotsQca.catalog(region === undefined ? {} : { region }))
    },
    createBot: input => call(FlybotsQca.createBot(input)),
    sessions: async input => (await call(FlybotsQca.sessions(input))).sessions,
    session: input => call(FlybotsQca.session(input)),
    history: input => {
      const after = own(input, "after")
      return call(FlybotsQca.history({ sessionId: input.sessionId, ...(after !== undefined ? { after } : {}) }))
    },
    sessionModels: async botId => (await call(FlybotsQca.sessionModels({ botId }))).models,
    createSession: async input => {
      const title = own(input, "title")
      const override = own(input, "modelOverride")
      return call(FlybotsQca.createSession({
        botId: input.botId, submission: input.submission,
        ...(title === undefined ? {} : { title }),
        ...(override === undefined ? {} : modelFields(override)),
      }))
    },
    updateSessionModel: async input => {
      const sessionId = own(input, "sessionId")
      const submission = own(input, "submission")
      if (typeof sessionId !== "string" || typeof submission !== "string") {
        throw new Error("Changing a model needs a valid session id and a submission key.")
      }
      const override = own(input, "modelOverride")
      if (override === undefined) throw new Error("Choose a Qoder model or use the bot default.")
      return call(FlybotsQca.updateSessionModel({
        sessionId, submission,
        ...(override === null ? { model: null } : modelFields(override)),
      }))
    },
    send: input => call(FlybotsQca.send(input)),
    pickAttachment: async input => (await call(FlybotsQca.pickAttachment(input))).attachment,
    removeAttachment: input => call(FlybotsQca.removeAttachment(input)),
    confirm: input => call(FlybotsQca.confirm(input)),
    cancel: input => call(FlybotsQca.cancel(input)),
    notificationState: () => call(FlybotsQca.notificationState()),
    registerNotifications: () => call(FlybotsQca.registerNotifications()),
    unregisterNotifications: () => call(FlybotsQca.unregisterNotifications()),
    // A2A (Task 4): the key and pin stay in the Keychain; the vendored client
    // runs in the WebView over the native authenticated transport shim.
    account: () => call(account.view()),
    accountSignIn: async () => { await call(FlybotsQca.accountSignIn()) },
    accountSignOut: async () => { await call(FlybotsQca.accountSignOut()) },
    pmChat: input => call(FlybotsQca.pmChat(input)),
    onPmChatUpdate: (contactId, listener) => {
      let active = true
      let handle: { remove(): Promise<void> } | undefined
      void FlybotsQca.addListener("pmChatUpdated", payload => {
        if (!active) return
        try {
          const clean = pmSnapshot(payload)
          if (clean.conversation?.contactId === contactId) listener(clean)
        } catch {
          // Ignore malformed push payload.
        }
      }).then(h => {
        if (!active) void h.remove()
        else handle = h
      }).catch(() => undefined)
      return () => {
        active = false
        void handle?.remove()
      }
    },
    a2aBots: async () => {
      const [ordinary, pm] = await Promise.all([call(FlybotsQca.a2aBots()), call(FlybotsQca.pmChat({ op: "list" })).catch(() => undefined)])
      if (pm) {
        // Keep old pairings available in connection settings, without presenting a
        // revoked copy next to the usable Agent. Never merge two capabilities.
        const active = new Set(pm.contacts.filter(c => c.state === "active").map(c => c.fingerprint))
        cachedPmBots = pm.contacts.filter(c => c.state !== "revoked" && (c.state !== "expired" || !active.has(c.fingerprint)))
          .sort((a,b) => Number(b.state === "active") - Number(a.state === "active")).map(pmBot)
      }
      return [...ordinary.bots, ...cachedPmBots]
    },
    a2aScan: () => call(FlybotsQca.a2aScan()),
    a2aPaste: () => call(FlybotsQca.a2aPaste()),
    a2aRemove: input => call(FlybotsQca.a2aRemove({ botId: input.botId })),
    a2aLoadHistory: async () => sanitizeA2aHistoryMap((await call(FlybotsQca.a2aHistoryRead())).history),
    a2aSaveHistory: async input => {
      const botId = own(input, "botId")
      const rawSnapshot = own(input, "snapshot")
      if (typeof botId !== "string" || !botId) throw new Error("Saving A2A history needs a valid agent id.")
      const snapshot = sanitizeA2aBotHistory(rawSnapshot, botId)
      if (!snapshot) throw new Error("Invalid A2A history snapshot.")
      await call(FlybotsQca.a2aHistoryWrite({ botId, snapshot }))
    },
    a2aBackend,
    a2aPickFiles: async input => (await call(FlybotsQca.a2aPickFiles(input))).files,
    a2aShowFile: async ({ botId, runId, revisionId, name, action }) => {
      const backend = await a2aBackend({ botId })
      if (!backend.getRunArtifactContent) throw new Error("Update Flybots to open attachments.")
      const { bytes } = await backend.getRunArtifactContent(runId, revisionId)
      await call(FlybotsQca.a2aShowFile({ botId: nativeId(botId), name, action, contentBase64: encodeBase64(bytes) }))
    },
    a2aSaveFiles: async ({ botId, runId, files }) => {
      const backend = await a2aBackend({ botId })
      if (!backend.getRunArtifactContent) throw new Error("Update Flybots to open attachments.")
      const packed: Array<{ name: string; bytes: Uint8Array }> = []
      for (const { revisionId, name } of files) packed.push({ name, bytes: (await backend.getRunArtifactContent(runId, revisionId)).bytes })
      const zip = zipOf(packed, new Date())
      // The native sheet takes one file of at most 8 MiB.
      if (zip.length > 8 * 1024 * 1024) throw new Error("These files are more than 8 MB together, too much for one ZIP on this device. Save them one at a time.")
      await call(FlybotsQca.a2aShowFile({ botId: nativeId(botId), name: SAVE_ALL_NAME, action: "save", contentBase64: encodeBase64(zip) }))
    },
    attach(sessionId: string, after: string | undefined, onEvent: QcaEventSink): QcaUnsubscribe {
      let closed = false
      let handle: PluginListenerHandle | undefined
      // Listen first, then open the native stream; native owns reconnect recovery.
      // A listener that never registered means no event can ever arrive: that
      // failure is reported even when the stream itself opens cleanly.
      void FlybotsQca.addListener("qcaEvent", frame => {
        if (!closed && frame.sessionId === sessionId && frame.event.sessionId === sessionId) onEvent(frame.event)
      }).then(listener => {
        if (closed) {
          void listener.remove().catch(() => {})
          return
        }
        handle = listener
        void FlybotsQca.attach({ sessionId, ...(after !== undefined ? { after } : {}) }).then(
          () => { if (!closed) reportStream?.(undefined) },
          (error: unknown) => { if (!closed) reportStream?.({ sessionId, message: bridgeError(error).message }) },
        )
      }, (error: unknown) => {
        if (!closed) reportStream?.({ sessionId, message: `Live updates could not be opened. ${bridgeError(error).message}` })
      })
      return () => {
        if (closed) return
        closed = true
        reportStream?.(undefined)
        if (!handle) return // no attach issued, so no detach can race the next subscription
        void handle.remove().catch(() => {})
        void FlybotsQca.detach({ sessionId }).catch(() => { /* the stream is already gone */ })
      }
    },
  }
}
