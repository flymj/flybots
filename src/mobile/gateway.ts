// The Capacitor side of the QCA gateway. Every operation is a typed call into
// the native FlybotsQca plugin (Task 5): the PAT is entered in SwiftUI, stored
// in the Keychain and attached by URLSession — it never crosses this bridge,
// and no method here accepts a token, an origin, a URL or a header bag.
// Until the native plugin is installed, calls reject with the platform's real
// "not implemented" error, which the workspace shows as a real failure state.
import { QCA_SETTINGS_EFFORT_ID, QCA_SETTINGS_MODEL_ID } from "../shared/agent-settings.ts"
import type { PluginListenerHandle } from "@capacitor/core"
import type { QcaGateway, QcaEventSink, QcaUnsubscribe } from "../qca-ui/gateway.ts"
import { FlybotsQca, type MobileQcaPlugin } from "./plugin.ts"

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

/** Builds the shared gateway on top of the native plugin. */
export function mobileGateway(reportStream?: (failure: StreamFailure | undefined) => void): QcaGateway {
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
    createSession: input => {
      const title = own(input, "title")
      const override = own(input, "modelOverride")
      const typedOverride = typeof override === "object" && override !== null ? override : undefined
      const model = typedOverride && own(typedOverride, "model")
      const effort = typedOverride && own(typedOverride, "effort")
      if ((override !== undefined && (typeof model !== "string" || !QCA_SETTINGS_MODEL_ID.test(model)))
        || (effort !== undefined && (typeof effort !== "string" || !QCA_SETTINGS_EFFORT_ID.test(effort)))) {
        return Promise.reject(new Error("Choose a valid Qoder model and supported reasoning effort."))
      }
      return call(FlybotsQca.createSession({
        botId: input.botId, submission: input.submission,
        ...(title === undefined ? {} : { title }),
        ...(model === undefined ? {} : { model }),
        ...(effort === undefined ? {} : { effort }),
      }))
    },
    send: input => call(FlybotsQca.send(input)),
    confirm: input => call(FlybotsQca.confirm(input)),
    cancel: input => call(FlybotsQca.cancel(input)),
    notificationState: () => call(FlybotsQca.notificationState()),
    registerNotifications: () => call(FlybotsQca.registerNotifications()),
    unregisterNotifications: () => call(FlybotsQca.unregisterNotifications()),
    attach(sessionId: string, after: string | undefined, onEvent: QcaEventSink): QcaUnsubscribe {
      let closed = false
      let listenerFailed = false
      let handle: PluginListenerHandle | undefined
      // Listen first, then open the native stream; native owns reconnect recovery.
      // A listener that never registered means no event can ever arrive: that
      // failure is reported even when the stream itself opens cleanly.
      void FlybotsQca.addListener("qcaEvent", frame => {
        if (frame.sessionId === sessionId) onEvent(frame.event)
      }).then(listener => {
        handle = listener
        if (closed) void listener.remove()
      }, (error: unknown) => {
        listenerFailed = true
        if (!closed) reportStream?.({ sessionId, message: `Live updates could not be opened. ${bridgeError(error).message}` })
      })
      void FlybotsQca.attach({ sessionId, ...(after !== undefined ? { after } : {}) }).then(
        () => { if (!closed && !listenerFailed) reportStream?.(undefined) },
        (error: unknown) => { if (!closed) reportStream?.({ sessionId, message: bridgeError(error).message }) },
      )
      return () => {
        closed = true
        if (handle) void handle.remove()
        reportStream?.(undefined)
        void FlybotsQca.detach({ sessionId }).catch(() => { /* the stream is already gone */ })
      }
    },
  }
}