// The secure-input window's state, as a pure reducer (tested without a DOM). What it holds is the one request it was opened for
// (host-written facts) and what the user is typing. The typed values exist here and nowhere else in the app until they are sent
// once; every way out of the form (sent, cancelled, expired, settled) empties them. An error is never allowed to carry them back.
import { FILE_VALUE_MAX_BYTES, utf8Bytes } from "../../shared/ipc.ts"
import type { IpcError, LoadedFileView, SecureChooseFileOutcome, SecureRequestView, SecureSubmitOutcome } from "../../shared/model.ts"

export type FinishedKind = "done" | "cancelled" | "expired" | "not_applied" | "gone"

export type SecureState =
  | { phase: "loading" }
  /** No request is open (it ended, or the window was shown with nothing to do). */
  | { phase: "none" }
  | { phase: "form"; request: SecureRequestView; values: Record<string, string>; files: Record<string, LoadedFileView>; error: string | null; notice: string | null }
  | { phase: "submitting"; request: SecureRequestView; values: Record<string, string>; files: Record<string, LoadedFileView> }
  | { phase: "finished"; kind: FinishedKind; message: string; requestId: string | null }

export const initialSecure: SecureState = { phase: "loading" }

export type SecureAction =
  | { type: "loaded"; request: SecureRequestView | null }
  | { type: "load_failed"; error: IpcError }
  | { type: "edit"; name: string; value: string }
  /** A file field's file was read by the main process: only its name and size are here. */
  | { type: "file_chosen"; field: string; outcome: SecureChooseFileOutcome }
  | { type: "file_cleared"; field: string }
  | { type: "file_failed"; error: IpcError }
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

/** How many bytes of a file field's typed text (the limit is the engine's, in bytes). */
export const typedBytes = (value: string): number => utf8Bytes(value)
export const FILE_LIMIT_TEXT = `${FILE_VALUE_MAX_BYTES / 1024} KiB`
export const formatBytes = (bytes: number): string => bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KB`

/** A field is filled when its file is loaded in the main process, or text is typed (within its limit). */
export const fieldFilled = (state: { values: Record<string, string>; files: Record<string, LoadedFileView> }, field: { name: string; kind?: "file" }): boolean => {
  if (state.files[field.name] !== undefined) return true
  const value = state.values[field.name] ?? ""
  return value.trim() !== "" && (field.kind !== "file" || typedBytes(value) <= FILE_VALUE_MAX_BYTES)
}

export const canSubmit = (state: SecureState): boolean =>
  state.phase === "form" && state.request.fields.length > 0 && state.request.fields.every((field) => fieldFilled(state, field))

/** What the page sends: the typed text of fields that have no loaded file (the main process holds the others). Empty text is not sent. */
export const valuesToSend = (state: { values: Record<string, string>; files: Record<string, LoadedFileView> }): Record<string, string> =>
  Object.fromEntries(Object.entries(state.values).filter(([name, value]) => state.files[name] === undefined && value.trim() !== ""))

const loadedOf = (request: SecureRequestView): Record<string, LoadedFileView> => ({ ...(request.loaded ?? {}) })

export function secureReducer(state: SecureState, action: SecureAction): SecureState {
  switch (action.type) {
    // A new request replaces whatever was there: typed values never carry over to another Change. The same request read again (the window was
    // brought forward) keeps what is being typed.
    case "loaded": {
      const { request } = action
      if (request === null) return state.phase === "finished" ? state : { phase: "none" }
      if ((state.phase === "form" || state.phase === "submitting") && state.request.requestId === request.requestId) return state
      return { phase: "form", request, values: Object.fromEntries(request.fields.map((field) => [field.name, ""])), files: loadedOf(request), error: null, notice: null }
    }
    case "load_failed": return { phase: "finished", kind: "gone", message: `${action.error.message} (${action.error.code}) Close this window and try again from Flybots.`, requestId: null }
    case "edit": return state.phase === "form" && state.files[action.name] === undefined && state.request.fields.some((field) => field.name === action.name) ? { ...state, values: { ...state.values, [action.name]: action.value }, error: null } : state
    // A loaded file replaces what was typed in that field (one source per field): the typed text is dropped here.
    case "file_chosen": {
      if (state.phase !== "form" || !state.request.fields.some((field) => field.name === action.field && field.kind === "file")) return state
      const { outcome } = action
      if (outcome.status === "loaded") return { ...state, values: { ...state.values, [action.field]: "" }, files: { ...state.files, [action.field]: { name: outcome.name, bytes: outcome.bytes } }, error: null }
      return outcome.status === "cancelled" ? state : { ...state, error: outcome.message }
    }
    case "file_cleared": {
      if (state.phase !== "form" || state.files[action.field] === undefined) return state
      const { [action.field]: _gone, ...rest } = state.files
      return { ...state, files: rest, error: null }
    }
    case "file_failed": return state.phase === "form" ? { ...state, error: `${action.error.message} (${action.error.code})` } : state
    case "submit": return state.phase === "form" && canSubmit(state) ? { phase: "submitting", request: state.request, values: state.values, files: state.files } : state
    // The call failed (network, a value the server refused): the user may retry; the typed values are still there and the reason does not repeat them.
    case "submit_failed": return state.phase === "submitting" ? { phase: "form", request: state.request, values: state.values, files: state.files, error: safeError(action.error, state.values), notice: null } : state
    case "submitted": {
      if (state.phase !== "submitting") return state
      const { outcome } = action
      switch (outcome.status) {
        case "done": return { phase: "finished", kind: "done", message: SECURE_WORDS.done, requestId: state.request.requestId }
        case "changed": return { phase: "form", request: outcome.request, values: Object.fromEntries(outcome.request.fields.map((field) => [field.name, state.values[field.name] ?? ""])), files: loadedOf(outcome.request), error: null, notice: SECURE_WORDS.changed }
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
