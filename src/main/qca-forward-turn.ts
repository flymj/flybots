import { setTimeout as delay } from "node:timers/promises"
import { AgentApiError, type openForwardSession } from "../../vendor/voxloom-agent-client/src/index.ts"

type ForwardSession = Awaited<ReturnType<typeof openForwardSession>>

export type QcaForwardTool = (call: {
  eventId: string
  arguments: Readonly<Record<string, unknown>>
  signal: AbortSignal
}) => { text: string; isError?: boolean } | Promise<{ text: string; isError?: boolean }>

type QcaForwardTurnOptions = {
  /** A newly opened handle or a handle reopened at the caller's durable checkpoint. */
  session: ForwardSession
  /** Caller-authorized input. Omit when resuming after this turn's user.message. */
  text?: string
  /** Provisional reply recorded at that checkpoint, if resuming. */
  initialText?: string
  submission: string
  signal: AbortSignal
  /** Each handler authorizes the action and checks egress before returning a result. */
  tools: Readonly<Record<string, QcaForwardTool>>
  /** Persist a terminal checkpoint and its reply together before publishing completion. */
  checkpoint?: (eventId: string, state: { text: string; terminal?: boolean }) => void | Promise<void>
  /** Replacement text for this turn's provisional reply. */
  onProgress?: (text: string) => void
  pollMs?: number
}

const activeSessions = new Set<string>()
const turnError = (code: string, message: string) => new AgentApiError(code, message, 0)

function record(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined
  return value as Record<string, unknown>
}

function messageText(content: unknown): string {
  if (!Array.isArray(content)) return ""
  return content.map(block => {
    const part = record(block)
    return part?.type === "text" && typeof part.text === "string" ? part.text : ""
  }).join("")
}

async function untilAbort<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  const stopped = Promise.withResolvers<never>()
  const abort = () => stopped.reject(signal.reason)
  signal.addEventListener("abort", abort, { once: true })
  if (signal.aborted) abort()
  try { return await Promise.race([work, stopped.promise]) }
  finally { signal.removeEventListener("abort", abort) }
}

/** Poll only the caller's bound Forward session, starting at its recorded cursor. */
export async function runQcaForwardTurn(options: QcaForwardTurnOptions): Promise<string> {
  const { session, submission, tools, text, checkpoint, onProgress } = options
  const deadline = AbortSignal.timeout(10 * 60 * 1000)
  const signal = AbortSignal.any([options.signal, deadline])
  signal.throwIfAborted()
  if (activeSessions.has(session.id)) throw turnError("qca_turn_active", "This Qoder session already has a turn in progress. Wait for it to finish or cancel it.")
  activeSessions.add(session.id)
  let started = text === undefined
  let reply = options.initialText ?? ""
  try {
    // Let an in-flight send settle before cancelling so a cancel request cannot overtake it.
    if (text !== undefined) await session.message(text, submission)
    for (;;) {
      signal.throwIfAborted()
      const events = await session.events()
      // The SDK reconciles result echoes across this page before returning it.
      const delivered = new Set(events.filter(event => event.type === "user.custom_tool_result").map(event => event.custom_tool_use_id))
      for (const event of events) {
        signal.throwIfAborted()
        const id = String(event.id)
        if (!started) {
          if (event.type !== "user.message" || messageText(event.content) !== text) continue
          started = true
          await checkpoint?.(id, { text: reply })
          continue
        }
        switch (event.type) {
          case "user.message":
            throw turnError("qca_unexpected_turn", "Qoder returned a message from another turn. Reopen the conversation before retrying.")
          case "agent.message": {
            const next = messageText(event.content)
            if (next.trim()) {
              reply = next
              onProgress?.(reply)
            }
            break
          }
          case "agent.custom_tool_use": {
            reply = ""
            if (delivered.has(id)) break
            const name = event.name
            if (typeof name !== "string" || !Object.hasOwn(tools, name) || typeof tools[name] !== "function") {
              const requested = typeof name === "string" && name.length <= 200 ? ` ${name}` : ""
              throw turnError("qca_tool_unsupported", `Qoder called${requested}, which Flybots does not support. Check the template’s tool configuration before retrying.`)
            }
            const input = record(event.input)
            if (!input) throw turnError("qca_tool_invalid", "Qoder sent invalid arguments for a collaboration tool. Check the template’s tool schema and retry.")
            const result = await untilAbort(Promise.resolve(tools[name]({ eventId: id, arguments: input, signal })), signal)
            signal.throwIfAborted()
            await session.result(id, name, result.text, result.isError)
            break
          }
          case "session.error":
            if (record(record(event.error)?.retry_status)?.type !== "retrying") {
              const error = record(event.error)
              const detail = [event.message, error?.message, error?.code].find(value => typeof value === "string" && value.trim() !== "")
              throw turnError("qca_session_failed", `Qoder reported an error${typeof detail === "string" ? `: ${detail.slice(0, 2_000)}` : " during this turn. Check the session in Qoder before retrying."}`)
            }
            break
          case "session.status_terminated":
          case "session.deleted":
            throw turnError("qca_session_terminated", "The Qoder session closed before this turn finished. Start a new conversation to retry.")
          case "session.status_idle": {
            const reason = record(event.stop_reason)?.type
            if (reason === "requires_action") break
            if (reason !== "end_turn") {
              throw turnError("qca_turn_interrupted", "Qoder stopped this turn before completing it. Retry the message when the session is ready.")
            }
            if (!reply) throw turnError("qca_empty_reply", "Qoder finished without a text reply. Check the session in Qoder or ask for a text response.")
            await checkpoint?.(id, { text: reply, terminal: true })
            return reply
          }
        }
        await checkpoint?.(id, { text: reply })
      }
      if (events.length < 100) await delay(options.pollMs ?? 700, undefined, { signal })
    }
  } catch (error) {
    if (!signal.aborted) throw error
    try { await session.cancel("cancel-" + submission) }
    catch { throw turnError("qca_cancel_unconfirmed", "Flybots stopped receiving updates. Check the Qoder session to confirm whether it stopped.") }
    if (deadline.aborted && !options.signal.aborted) {
      throw turnError("qca_turn_timeout", "Qoder did not finish within the turn time limit. Check the session before retrying.")
    }
    throw signal.reason
  } finally {
    activeSessions.delete(session.id)
  }
}
