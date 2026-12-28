// The mobile A2A transport shim. The vendored A2A client (`createA2aBackend`)
// runs in the WebView over this fetch/ReadableStream shim; every request
// travels through the native authenticated transport as a typed
// {botId, path, method, body, contentType} call. The bot's key and certificate
// pin are attached by URLSession natively — this file never sees, accepts or
// forwards an Authorization header, a key, a pin or an arbitrary origin.
//
// Defense in depth mirrors the plugin guard: init fields are read only as the
// caller's own keys, so a value inherited through the prototype chain (a
// smuggled body or header bag) is dropped here even if the type system was
// bypassed.
import { createA2aBackend } from "../../vendor/voxloom-agent-client/src/a2a.ts"
import { AgentApiError } from "../../vendor/voxloom-agent-client/src/errors.ts"
import type { AgentBackend, RunFile } from "../../vendor/voxloom-agent-client/src/types.ts"
import type { A2aBot, AgentImportOutcome } from "../qca-ui/a2a-model.ts"
import { checkA2aKey, checkA2aProbeResponse } from "../shared/a2a-key-check.ts"
import { conformA2aBackend, conformA2aFetch } from "../shared/a2a-protocol.ts"

/** One SSE frame from the native transport, routed by the stream it belongs to. */
export type A2aFrame = {
  streamId: string
  kind: "chunk" | "end" | "fail"
  chunkBase64?: string
  message?: string
  code?: string
}

/** The only fields a one-shot A2A request may ever carry across the bridge. */
export type A2aRequestInput = { botId: string; path: string; method: string; body?: string; contentType?: string }
export type A2aStreamInput = A2aRequestInput & { streamId: string; lastEventId?: string }
export type A2aRequestResult = { status: number; headers: Record<string, string>; bodyBase64: string }

/** The slice of the native plugin the shim consumes. FlybotsQca satisfies it. */
export interface A2aTransportPlugin {
  a2aArtifact?(input: { botId: string; runId: string; revisionId: string; contentBase64?: string }): Promise<{ contentBase64?: string }>
  a2aReadFiles?(input: { botId: string; handles: string[]; release?: boolean }): Promise<{ files: RunFile[] }>
  a2aRequest(options: A2aRequestInput): Promise<A2aRequestResult>
  a2aStream(options: A2aStreamInput): Promise<void>
  a2aCancelStream(options: { streamId: string }): Promise<void>
  addListener(eventName: "a2aFrame", listenerFunc: (frame: A2aFrame) => void): Promise<{ remove(): Promise<void> }>
}

/** Where the shim sends: an imported peer, or the signed-in account (src/mobile/account.ts), whose Agent API takes queries. */
export type TransportPeer = Pick<A2aBot, "id" | "kind" | "name" | "agentUrl">

/** The fetch shape the vendored backend accepts (a subset of `typeof fetch`). */
export type A2aFetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>

const own = <T extends object, K extends keyof T & string>(input: T, key: K): T[K] | undefined =>
  Object.hasOwn(input, key) ? input[key] : undefined

const abortError = (signal?: AbortSignal): Error => {
  if (signal?.reason instanceof Error) return signal.reason
  const error = new Error("The A2A request was aborted.")
  error.name = "AbortError"
  return error
}

const decodeBase64 = (value: string): Uint8Array => {
  try { return Uint8Array.from(atob(value), char => char.charCodeAt(0)) }
  catch { throw new Error("The native A2A transport delivered data that is not valid base64.") }
}

/**
 * Maps a requested URL to the path relative to the bot's own agentUrl. The
 * origin and the path prefix must match exactly (a sibling path that merely
 * starts with the same text is outside); a query or fragment is refused too,
 * because the native transport accepts a path that is empty or starts with
 * "/" only — never "?x". Anything else is refused before any native call, so
 * a redirect-shaped or foreign URL can never reach the transport.
 */
function pathOf(bot: TransportPeer, rawUrl: string): string {
  const base = new URL(bot.agentUrl.replace(/\/+$/u, ""))
  let url: URL
  try { url = new URL(rawUrl) } catch {
    throw new Error("The A2A request URL is not a valid URL; the request was refused.")
  }
  const account = bot.kind === "account"
  if (url.username || url.password || (!account && url.href.includes("?")) || url.href.includes("#")) {
    throw new Error("The A2A request URL carries a query or fragment; the native transport accepts a bare path only. The request was refused.")
  }
  const prefix = base.pathname.replace(/\/+$/u, "")
  // Artifacts are siblings of /a2a/agents, addressed on the synthetic origin.
  if (!account && url.origin === base.origin && /^\/a2a\/artifacts\/[\w-]+$/u.test(url.pathname) && url.pathname.length <= 2048) {
    return url.pathname
  }
  const inside = url.origin === base.origin && (url.pathname === prefix || url.pathname.startsWith(`${prefix}/`))
  if (!inside) {
    throw new Error(`Refusing an A2A request outside bot "${bot.name}" (${bot.agentUrl}). Re-import the connection if the peer's address changed.`)
  }
  const path = url.pathname.slice(prefix.length) + (account ? url.search : "")
  // Mirror the native isValidPath guard: never a protocol-relative "//host",
  // never longer than 2048 characters.
  if (path.startsWith("//") || path.length > 2048) {
    throw new Error("The A2A request path must be empty or start with a single \"/\" (never \"//\") and be at most 2048 characters; the request was refused.")
  }
  return path
}

/** Headers are read from the caller's own init only; an inherited header bag is dropped. */
function headersOf(input: string | URL | Request, init?: RequestInit): Headers {
  const inherited = input instanceof Request ? input.headers : undefined
  return new Headers((own(init ?? {}, "headers") as ConstructorParameters<typeof Headers>[0] | undefined) ?? inherited)
}

type Prepared = { path: string; method: string; body?: string; contentType?: string; lastEventId?: string; signal?: AbortSignal }

async function prepare(bot: TransportPeer, input: string | URL | Request, init?: RequestInit): Promise<Prepared> {
  const request = input instanceof Request ? input : null
  const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
  const path = pathOf(bot, rawUrl)
  const options = init ?? {}
  const method = (own(options, "method") ?? request?.method ?? "GET").toUpperCase()
  const headers = headersOf(input, init)
  const rawBody = own(options, "body")
  let body: string | undefined
  if (typeof rawBody === "string") body = rawBody
  else if (rawBody !== undefined && rawBody !== null) throw new Error("Only a text request body can travel over the native A2A transport.")
  else if (request !== null && request.body !== null) body = await request.text()
  const contentType = headers.get("content-type") ?? undefined
  if (path.startsWith("/a2a/artifacts/") && (method !== "GET" || body !== undefined || headers.get("accept")?.toLowerCase().includes("text/event-stream"))) {
    throw new Error("A2A attachments require a single GET without a body.")
  }
  // Only content-type travels. `a2a-version` is deliberately never forwarded:
  // the vendored client sends the card's declared version (e.g. "0.3"), but the
  // vendored wire implements A2A 1.0 only, and the native transport attaches
  // the implemented `A2A-Version: 1.0` itself (A2aTransport.swift#prepared).
  const lastEventId = bot.kind === "account" ? headers.get("last-event-id") ?? undefined : undefined
  const signal = own(options, "signal") ?? undefined
  return {
    path, method,
    ...(body === undefined ? {} : { body }),
    ...(contentType === undefined ? {} : { contentType }),
    ...(lastEventId === undefined ? {} : { lastEventId }),
    ...(signal === undefined ? {} : { signal }),
  }
}

const payloadOf = (bot: TransportPeer, prepared: Prepared): A2aRequestInput => ({
  botId: bot.id, path: prepared.path, method: prepared.method,
  ...(prepared.body === undefined ? {} : { body: prepared.body }),
  ...(prepared.contentType === undefined ? {} : { contentType: prepared.contentType }),
})

/** Rejects as soon as the signal aborts; the native call's late result is discarded. */
async function raceAbort<T>(signal: AbortSignal | undefined, work: Promise<T>): Promise<T> {
  if (signal === undefined) return await work
  if (signal.aborted) {
    // The native call was already started; keep a handler on it so its late
    // rejection is discarded, never an unhandled rejection.
    void work.catch(() => { /* the late native result is discarded */ })
    throw abortError(signal)
  }
  return await new Promise<T>((resolve, reject) => {
    const onAbort = (): void => { reject(abortError(signal)) }
    signal.addEventListener("abort", onAbort, { once: true })
    work.then(
      value => { signal.removeEventListener("abort", onAbort); resolve(value) },
      error => { signal.removeEventListener("abort", onAbort); reject(error) },
    )
  })
}

/**
 * The fetch the vendored backend runs over. A one-shot request rebuilds its
 * Response from {status, headers, bodyBase64}; a request that accepts
 * `text/event-stream` opens a native stream instead. The authorization header
 * is never read: the native side attaches the bot's key from the Keychain.
 */
export function createA2aFetch(plugin: A2aTransportPlugin, bot: TransportPeer): A2aFetch {
  const streaming = createA2aStreamFetch(plugin, bot)
  return async (input, init) => {
    const accept = (headersOf(input, init).get("accept") ?? "").toLowerCase()
    if (accept.includes("text/event-stream")) return await streaming(input, init)
    const prepared = await prepare(bot, input, init)
    const result = await raceAbort(prepared.signal, plugin.a2aRequest(payloadOf(bot, prepared)))
    const bytes = decodeBase64(result.bodyBase64)
    const nullBody = result.status === 204 || result.status === 205 || result.status === 304
    const response = new Response(nullBody || bytes.length === 0 ? null : bytes, { status: result.status, headers: result.headers })
    return checkA2aProbeResponse(prepared.body, response)
  }
}

/**
 * The streaming fetch: opens `a2aStream(streamId)`, subscribes to `a2aFrame`
 * first (so no frame is lost), and enqueues each chunk into a ReadableStream
 * in arrival order. `end` closes the body, `fail` errors it with the native
 * reason; an abort or a body cancel tears down the native stream exactly once.
 * Frame handling is independent of when the open promise resolves: a terminal
 * frame that lands first settles the body, and the open resolving afterwards
 * still returns that body — only an actual abort rejects the fetch.
 */
export function createA2aStreamFetch(plugin: A2aTransportPlugin, bot: TransportPeer): A2aFetch {
  return async (input, init) => {
    const prepared = await prepare(bot, input, init)
    const { signal } = prepared
    if (signal?.aborted) throw abortError(signal)
    const streamId = crypto.randomUUID()
    let controller!: ReadableStreamDefaultController<Uint8Array>
    let settled = false
    let aborted = false
    let cancelled = false
    let torn = false
    let handle: { remove(): Promise<void> } | undefined
    const cancelNative = (): void => {
      if (cancelled) return
      cancelled = true
      void plugin.a2aCancelStream({ streamId }).catch(() => { /* the stream is already gone */ })
    }
    const teardown = (): void => {
      if (torn) return
      torn = true
      signal?.removeEventListener("abort", onAbort)
      if (handle) void handle.remove().catch(() => { /* the listener is already gone */ })
    }
    const onAbort = (): void => {
      if (settled) return
      settled = true
      aborted = true
      controller.error(abortError(signal))
      teardown()
      cancelNative()
    }
    const failBody = (message: string, code?: string): void => {
      settled = true
      // The SDK resumes its existing task projector only on "unavailable".
      // Missing codes, pin refusals and cancellations must stay terminal.
      // The account's client also tells a server's refusal, which is final, from a lost connection.
      const status = bot.kind !== "account" ? 0 : code === "account_sign_in_required" ? 401 : Number(/^http_(\d{3})$/u.exec(code ?? "")?.[1] ?? 0)
      controller.error(status > 0 ? new AgentApiError(status === 401 ? "unauthorized" : "unavailable", message, status) : code === "unavailable" ? new AgentApiError("unavailable", message, 0) : new Error(message))
      teardown()
    }
    const onFrame = (frame: A2aFrame): void => {
      if (frame.streamId !== streamId || settled) return
      if (frame.kind === "chunk") {
        let bytes: Uint8Array
        try { bytes = decodeBase64(frame.chunkBase64 ?? "") }
        catch {
          // A corrupt frame settles the body as a failure (fail semantics);
          // it must never throw out of the sink and leave the reader hanging.
          failBody("The A2A stream delivered a chunk that is not valid base64. Reopen the conversation to reconcile the task.")
          return
        }
        controller.enqueue(bytes)
      } else if (frame.kind === "end") { settled = true; controller.close(); teardown() }
      else failBody(frame.message ?? "The A2A stream failed. Reopen the conversation to reconcile the task.", frame.code)
    }
    const stream = new ReadableStream<Uint8Array>({
      start(c) { controller = c },
      cancel() { settled = true; teardown(); cancelNative() },
    })
    const response = (): Response => new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } })
    signal?.addEventListener("abort", onAbort, { once: true })
    // Listen first, then open: a frame can never arrive before its sink exists.
    const opened = await plugin.addListener("a2aFrame", onFrame)
    handle = opened
    if (torn) {
      void opened.remove().catch(() => {})
      if (aborted) throw abortError(signal)
      // A terminal frame settled the body before the open; nothing left to open.
      return response()
    }
    try {
      await plugin.a2aStream({ ...payloadOf(bot, prepared), streamId, ...(prepared.lastEventId === undefined ? {} : { lastEventId: prepared.lastEventId }) })
    } catch (error) {
      // The SDK wraps a rejected fetch as unavailable, even for a pin
      // refusal. Surface native open errors on the body like a fail frame.
      if (!settled) {
        const failure = error as { code?: string; message?: string } | null
        failBody(failure?.message ?? "The A2A stream could not open. Check the connection and try again.", failure?.code)
      }
    }
    if (aborted) throw abortError(signal)
    return response()
  }
}

/**
 * The vendored A2A backend over the native transport. No token is passed:
 * `createA2aBackend` must never build an Authorization header here, because
 * the key is attached natively and never enters JavaScript.
 */
export function createMobileA2aBackend(plugin: A2aTransportPlugin, bot: A2aBot): AgentBackend {
  const botId = bot.id
  const backend = conformA2aBackend(createA2aBackend({ agentUrl: bot.agentUrl, fetch: conformA2aFetch(createA2aFetch(plugin, bot)) as typeof fetch,
    artifactCache: {
      async get(runId, revisionId) {
        const cached = await plugin.a2aArtifact?.({ botId, runId, revisionId })
        return cached?.contentBase64 === undefined ? null : decodeBase64(cached.contentBase64)
      },
      async put(runId, revisionId, bytes) {
        await plugin.a2aArtifact?.({ botId, runId, revisionId, contentBase64: encodeBase64(bytes) })
      },
    },
  }))
  const start = backend.startRun.bind(backend)
  backend.startRun = async ({ fileRefs, ...input }) => {
    if (!fileRefs?.length) return start(input)
    if (!plugin.a2aReadFiles || input.files?.length) throw new Error("Select the attachments again in Flybots.")
    const handles = fileRefs.map(ref => ref.uploadId)
    const { files } = await plugin.a2aReadFiles({ botId, handles })
    const result = await start({ ...input, files })
    await plugin.a2aReadFiles({ botId, handles, release: true }).catch(() => {})
    return result
  }
  return backend
}

export function encodeBase64(bytes: Uint8Array): string {
  const parts: string[] = []
  for (let i = 0; i < bytes.length; i += 24576) parts.push(btoa(String.fromCharCode(...bytes.subarray(i, i + 24576))))
  return parts.join("")
}

/** Connections are staged natively. Only the vendored SDK builds the read-only ListTasks RPC. */
export async function verifyA2aImport(
  plugin: A2aTransportPlugin & { a2aFinishImport(input: { pendingId: string; accept: boolean }): Promise<void> },
  result: AgentImportOutcome & { pendingId?: string; replacing?: boolean },
): Promise<AgentImportOutcome> {
  if ("pmOpened" in result) return { pmOpened: true, contactId: result.contactId }
  const { pendingId, bot } = result
  if (!pendingId) return result
  const backend = createMobileA2aBackend(plugin, { ...bot, id: pendingId })
  try {
    await checkA2aKey(backend)
  } catch (error) {
    await plugin.a2aFinishImport({ pendingId, accept: false }).catch(() => {})
    const reason = error instanceof Error ? error.message : "The new connection could not be verified."
    const outcome = result.replacing === false ? " This connection was not added." : " Your previous connection was kept."
    throw new Error(reason + outcome + " Ask the owner for a current connection and try again.")
  }
  await plugin.a2aFinishImport({ pendingId, accept: true })
  return { bot }
}
