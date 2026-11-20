// The secure-input window's state, as a pure reducer (tested without a DOM). What it holds is the one request it was opened for
// (host-written facts) and what the user is typing. The typed values exist here and nowhere else in the app until they are sent
// once; every way out of the form (sent, cancelled, expired, settled) empties them. An error is never allowed to carry them back.
import type { IpcError, SecureRequestView, SecureSubmitOutcome } from "../../shared/model.ts"

export type FinishedKind = "done" | "cancelled" | "expired" | "not_applied" | "gone"

export type SecureState =
  | { phase: "loading" }
  /** No request is open (it ended, or the window was shown with nothing to do). */
  | { phase: "none" }
  | { phase: "form"; request: SecureRequestView; values: Record<string, string>; error: string | null; notice: string | null }
  | { phase: "submitting"; request: SecureRequestView; values: Record<string, string> }
  | { phase: "finished"; kind: FinishedKind; message: string; requestId: string | null }

export const initialSecure: SecureState = { phase: "loading" }

export type SecureAction =
  | { type: "loaded"; request: SecureRequestView | null }
  | { type: "load_failed"; error: IpcError }
  | { type: "edit"; name: string; value: string }
  | { type: "submit" }
  | { type: "submit_failed"; error: IpcError }
  | { type: "submitted"; outcome: SecureSubmitOutcome }
  | { type: "cancel" }
  | { type: "tick"; now: number }

export const SECURE_WORDS = {
  done: "Done. This window closes by itself.",
  cancelled: "Cancelled. Nothing was entered or sent. The change is still waiting in Changes.",
  expired: "This request expired before it was finished. Nothing was changed. Start again from Flybots.",
  none: "There is nothing to enter here. Close this window and start again from Flybots.",
  changed: "This change was updated after you opened this window, so nothing was applied. Read what it says now; what you typed is still here. Submit again to approve it.",
} as const

/** The error text: its message and code, with anything that looks like a typed value taken out (longest-first). */
export function safeError(error: IpcError, values: Record<string, string>): string {
  const needles = new Set<string>()
  for (const value of Object.values(values)) {
    if (value !== "") needles.add(value)
    const trimmed = value.trim()
    if (trimmed !== "") needles.add(trimmed)
  }
  let message = error.message
  for (const needle of [...needles].sort((a, b) => b.length - a.length)) {
    message = message.split(needle).join("[hidden]")
  }
  return `${message} (${error.code})`
}

export const canSubmit = (state: SecureState): boolean =>
  state.phase === "form" && state.request.fields.length > 0 && state.request.fields.every((field) => (state.values[field.name] ?? "").trim() !== "")

export function secureReducer(state: SecureState, action: SecureAction): SecureState {
  switch (action.type) {
    // A new request replaces whatever was there: typed values never carry over to another Change. The same request read again (the window was
    // brought forward) keeps what is being typed.
    case "loaded": {
      const { request } = action
      if (request === null) return state.phase === "finished" ? state : { phase: "none" }
      if ((state.phase === "form" || state.phase === "submitting") && state.request.requestId === request.requestId) return state
      return { phase: "form", request, values: Object.fromEntries(request.fields.map((field) => [field.name, ""])), error: null, notice: null }
    }
    case "load_failed": return { phase: "finished", kind: "gone", message: `${action.error.message} (${action.error.code}) Close this window and try again from Flybots.`, requestId: null }
    case "edit": return state.phase === "form" && state.request.fields.some((field) => field.name === action.name) ? { ...state, values: { ...state.values, [action.name]: action.value }, error: null } : state
    case "submit": return state.phase === "form" && canSubmit(state) ? { phase: "submitting", request: state.request, values: state.values } : state
    // The call failed (network, a value the server refused): the user may retry; the typed values are still there and the reason does not repeat them.
    case "submit_failed": return state.phase === "submitting" ? { phase: "form", request: state.request, values: state.values, error: safeError(action.error, state.values), notice: null } : state
    case "submitted": {
      if (state.phase !== "submitting") return state
      const { outcome } = action
      switch (outcome.status) {
        case "done": return { phase: "finished", kind: "done", message: SECURE_WORDS.done, requestId: state.request.requestId }
        case "changed": return { phase: "form", request: outcome.request, values: Object.fromEntries(outcome.request.fields.map((field) => [field.name, state.values[field.name] ?? ""])), error: null, notice: SECURE_WORDS.changed }
        case "not_applied": return { phase: "finished", kind: "not_applied", message: outcome.message, requestId: state.request.requestId }
        case "expired": return { phase: "finished", kind: "expired", message: SECURE_WORDS.expired, requestId: state.request.requestId }
      }
    }
    // Cancelling (a button, or Esc) empties the inputs at once; the main process closes the window.
    case "cancel": return state.phase === "form" || state.phase === "submitting" ? { phase: "finished", kind: "cancelled", message: SECURE_WORDS.cancelled, requestId: state.request.requestId } : state
    case "tick": return (state.phase === "form" || state.phase === "submitting") && state.request.expiresAt > 0 && action.now >= state.request.expiresAt
      ? { phase: "finished", kind: "expired", message: SECURE_WORDS.expired, requestId: state.request.requestId } : state
  }
}

/** How long until the request expires, in words. */
export function expiryText(expiresAt: number, now: number): string {
  const left = expiresAt - now
  if (!(expiresAt > 0)) return ""
  if (left <= 0) return "Expired"
  return left < 60_000 ? `Expires in ${Math.ceil(left / 1000)} s` : `Expires in ${Math.ceil(left / 60_000)} min`
}
