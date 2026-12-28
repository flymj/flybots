// A2A 1.0.1 client conformance applied on Flybots-owned transports. The vendored
// `@voxloom/agent-client` 1.5.17 speaks A2A 1.0 JSON-RPC but does not yet:
//  - require `jsonrpc: "2.0"` and a matching `id` on every response;
//  - copy `AgentInterface.tenant` onto RPC `params`;
//  - map JSON-RPC `-32008` (ExtensionSupportRequired) and `-32009`
//    (VersionNotSupported) to anything other than an internal error.
// This wrapper sits in front of `fetch` so desktop `guardedFetch`, the mobile
// shim, contacts and teams all close those gaps without editing the vendor copy.
// Existing `A2A-Version: 1.0` clamping and redirect refusal stay in the callers.

import { AgentApiError } from "../../vendor/voxloom-agent-client/src/errors.ts"
import type { AgentBackend, EventsOptions } from "../../vendor/voxloom-agent-client/src/types.ts"

export type A2aFetchLike = (input: Request | string | URL, init?: RequestInit) => Promise<Response>

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const INVALID_RPC = "The A2A peer answered with a JSON-RPC response that was missing jsonrpc 2.0 or a matching id."

/** The JSON-RPC `tenant` advertised by the same interface the vendored client selects. */
export function tenantOfCard(card: unknown): string | undefined {
  if (!isRecord(card) || !Array.isArray(card.supportedInterfaces)) return undefined
  const chosen = card.supportedInterfaces.find(item =>
    isRecord(item) && typeof item.protocolBinding === "string" && item.protocolBinding.toUpperCase() === "JSONRPC")
  return isRecord(chosen) && typeof chosen.tenant === "string" ? chosen.tenant : undefined
}

function urlOf(input: Request | string | URL): string {
  return typeof input === "string" ? input : input instanceof URL ? input.href : input.url
}

function methodOf(input: Request | string | URL, init?: RequestInit): string {
  return (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase()
}

function parseJson(text: string): unknown {
  try { return JSON.parse(text) } catch { return undefined }
}

function rpcRequestOf(body: unknown): { id: unknown; method: string; params: unknown; raw: Record<string, unknown> } | undefined {
  if (typeof body !== "string") return undefined
  const raw = parseJson(body)
  if (!isRecord(raw) || raw.jsonrpc !== "2.0" || typeof raw.method !== "string") return undefined
  return { id: raw.id, method: raw.method, params: raw.params, raw }
}

function withTenant(body: string, tenant: string | undefined): string {
  if (tenant === undefined) return body
  const rpc = rpcRequestOf(body)
  if (rpc === undefined) return body
  const params = isRecord(rpc.params) ? { ...rpc.params, tenant } : { tenant }
  return JSON.stringify({ ...rpc.raw, params })
}

function idsMatch(expected: unknown, actual: unknown): boolean {
  return expected === actual
}

function validRpcFrame(frame: unknown, requestId: unknown): frame is Record<string, unknown> {
  if (!isRecord(frame) || frame.jsonrpc !== "2.0" || !idsMatch(requestId, frame.id)) return false
  const hasResult = Object.hasOwn(frame, "result")
  const hasError = Object.hasOwn(frame, "error")
  if (hasResult === hasError) return false
  if (!hasError) return true
  return isRecord(frame.error) && Number.isInteger(frame.error.code) && typeof frame.error.message === "string"
}

/** `-32008` / `-32009` are A2A 1.0.1 errors; the vendored map currently collapses them to internal. */
export function remapA2aRpcError(error: unknown): unknown {
  if (!isRecord(error) || (error.code !== -32008 && error.code !== -32009)) return error
  const original = error.code
  const message = typeof error.message === "string" && error.message !== "" ? error.message : "The peer reported an error."
  return { ...error, code: -32004, message: `${message} (JSON-RPC ${original})` }
}

function remapFrame(frame: Record<string, unknown>, method: string): Record<string, unknown> {
  if (!Object.hasOwn(frame, "error")) return frame
  // The vendor treats every "unsupported" SubscribeToTask result as a signal
  // to GetTask and may re-subscribe indefinitely. Preserve compatibility
  // refusals here so that loop stops; the backend facade below classifies them.
  if (method === "SubscribeToTask") return frame
  const remapped = remapA2aRpcError(frame.error)
  return remapped === frame.error ? frame : { ...frame, error: remapped }
}

function rpcErrorResponse(requestId: unknown, message: string, status = 200): Response {
  return Response.json({ jsonrpc: "2.0", id: requestId ?? null, error: { code: -32603, message } }, { status })
}

function cloneResponse(response: Response, body: string | null): Response {
  return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers })
}

async function conformJsonResponse(response: Response, requestId: unknown, method: string): Promise<Response> {
  const text = await response.text()
  const frame = parseJson(text)
  if (!validRpcFrame(frame, requestId)) {
    // The vendor consumes a body.error before checking the HTTP status.
    // Never forward an uncorrelated RPC verdict, even on non-2xx. Normal
    // non-RPC HTTP failures must instead retain their status classification.
    const looksLikeRpc = isRecord(frame) && (Object.hasOwn(frame, "jsonrpc") ||
      Object.hasOwn(frame, "id") || Object.hasOwn(frame, "result") ||
      (isRecord(frame.error) && typeof frame.error.code === "number"))
    if (!response.ok && !looksLikeRpc) return cloneResponse(response, null)
    return rpcErrorResponse(requestId, INVALID_RPC, response.ok ? 200 : response.status)
  }
  const remapped = remapFrame(frame, method)
  return remapped === frame ? cloneResponse(response, text) : Response.json(remapped, { status: response.status, statusText: response.statusText, headers: response.headers })
}

function sseErrorFrame(requestId: unknown): string {
  return `data: ${JSON.stringify({ jsonrpc: "2.0", id: requestId ?? null, error: { code: -32603, message: INVALID_RPC } })}\n\n`
}

function conformSsePayload(data: string, requestId: unknown, method: string): string {
  const frame = parseJson(data)
  if (!validRpcFrame(frame, requestId)) return sseErrorFrame(requestId)
  const remapped = remapFrame(frame, method)
  return remapped === frame ? `data: ${data}\n\n` : `data: ${JSON.stringify(remapped)}\n\n`
}

function conformSseStream(body: ReadableStream<Uint8Array>, requestId: unknown, method: string): ReadableStream<Uint8Array> {
  const decoder = new TextDecoder()
  const encoder = new TextEncoder()
  let buffer = ""
  const emit = (controller: TransformStreamDefaultController<Uint8Array>, chunk: string, flush: boolean): void => {
    buffer += chunk
    for (;;) {
      const match = /\r\n\r\n|\n\n|\r\r/u.exec(buffer)
      if (match === null || match.index === undefined) break
      const raw = buffer.slice(0, match.index)
      buffer = buffer.slice(match.index + match[0].length)
      const data = raw.split(/\r\n|\n|\r/u).flatMap(line => {
        if (!line.startsWith("data:")) return []
        return [line.slice(5).startsWith(" ") ? line.slice(6) : line.slice(5)]
      }).join("\n")
      if (data === "") {
        controller.enqueue(encoder.encode(`${raw}\n\n`))
        continue
      }
      controller.enqueue(encoder.encode(conformSsePayload(data, requestId, method)))
    }
    if (flush) buffer = ""
  }
  return body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) { emit(controller, decoder.decode(chunk, { stream: true }), false) },
    flush(controller) { emit(controller, decoder.decode(), true) },
  }))
}

async function rememberCard(response: Response, setTenant: (tenant: string | undefined) => void): Promise<Response> {
  if (!response.ok) return response
  const text = await response.clone().text()
  const card = parseJson(text)
  if (isRecord(card)) setTenant(tenantOfCard(card))
  return response
}

/**
 * Wraps `fetch` so every JSON-RPC call is A2A 1.0.1 conformant: tenant is copied
 * from the Agent Card (or the provided card), responses must carry `jsonrpc:
 * "2.0"` and the request `id`, and `-32008`/`-32009` are remapped to
 * UnsupportedOperation so the vendored client surfaces `unsupported`.
 */
export function conformA2aFetch(base: A2aFetchLike, options?: { card?: unknown }): A2aFetchLike {
  let tenant = tenantOfCard(options?.card)
  return async (input, init) => {
    const url = urlOf(input)
    const method = methodOf(input, init)
    const originalBody = typeof init?.body === "string" ? init.body : undefined
    const rpc = rpcRequestOf(originalBody)
    const rewritten = originalBody === undefined ? undefined : withTenant(originalBody, tenant)
    const nextInit = rewritten === undefined || rewritten === originalBody ? init : { ...init, body: rewritten }
    const response = await base(input, nextInit)
    if (method === "GET" && /agent-card\.json/u.test(url)) return await rememberCard(response, value => { tenant = value })
    if (rpc === undefined) return response
    const type = (response.headers.get("content-type") ?? "").toLowerCase()
    if (response.ok && type.includes("text/event-stream") && response.body !== null) {
      return new Response(conformSseStream(response.body, rpc.id, rpc.method), { status: response.status, statusText: response.statusText, headers: response.headers })
    }
    return await conformJsonResponse(response, rpc.id, rpc.method)
  }
}

/** Keep the pinned vendor unchanged. Its unknown-code error includes the exact
 * RPC code as a suffix; reclassify only those two compatibility verdicts once
 * the subscription loop has unwound, not before its generic unsupported catch.
 */
export function conformA2aBackend<T extends AgentBackend>(backend: T): T {
  if (typeof backend.events !== "function") return backend
  const events = backend.events.bind(backend)
  backend.events = async function* (id: string, options?: EventsOptions) {
    try {
      yield* events(id, options)
    } catch (error) {
      if (error instanceof AgentApiError && error.code === "internal_error" &&
          /\(JSON-RPC -3200[89]\)$/u.test(error.message)) {
        throw new AgentApiError("unsupported", error.message, 501)
      }
      throw error
    }
  }
  return backend
}
