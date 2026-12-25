// What a voice call needs from Electron: a WebSocket on Chromium's network stack (so the system's proxy counts, or the one chosen in
// Settings), and the microphone. Requests go out in a session of their own, which keeps nothing.
import { net, session, systemPreferences, type Session } from "electron"
import type { ProxySettings } from "../shared/model.ts"
import type { VoiceTransport } from "./voice.ts"

/** Chromium's form of the proxy preference. */
export function voiceProxy(proxy: ProxySettings | undefined): Electron.ProxyConfig {
  if (proxy?.mode === "direct") return { mode: "direct" }
  const https = proxy?.httpsProxy?.trim() || proxy?.httpProxy?.trim(), http = proxy?.httpProxy?.trim() || https
  if (proxy?.mode !== "manual" || https === undefined || http === undefined) return { mode: "system" }
  return { mode: "fixed_servers", proxyRules: `http=${http};https=${https}`, proxyBypassRules: proxy.noProxy ?? "" }
}

export function electronVoiceTransport(proxy: () => ProxySettings | undefined): VoiceTransport {
  const ready = async (): Promise<Session> => {
    const own = session.fromPartition("flybots-voice")
    await own.setProxy(voiceProxy(proxy()))
    return own
  }
  return {
    connect(url, headers, on) {
      let socket: Electron.WebSocket | null = null
      let ended = false
      const finish = (code: number, reason: string): void => { if (!ended) { ended = true; on.closed(code, reason) } }
      void ready().then((own) => {
        if (ended) return
        socket = new net.WebSocket(url, { headers, session: own })
        socket.onopen = () => on.open()
        socket.onmessage = (event: { data: unknown }) => { on.message(typeof event.data === "string" ? event.data : String(event.data)) }
        socket.onclose = (event: { code: number; reason: string }) => finish(event.code, event.reason)
      }).catch(() => finish(1006, ""))
      return {
        send: (text) => { if (socket?.readyState === 1) socket.send(text) },
        close: () => { ended = true; socket?.close() },
      }
    },
    async status(url, headers) {
      try {
        const answer = await (await ready()).fetch(url, { headers, redirect: "manual", credentials: "omit", signal: AbortSignal.timeout(5_000) })
        void answer.body?.cancel()
        return answer.status
      } catch { return null }
    },
    async microphone() { return process.platform !== "darwin" || await systemPreferences.askForMediaAccess("microphone") },
  }
}
