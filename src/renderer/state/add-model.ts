// The Add a model dialog (design D4) as a pure state machine, and the words it shows. The form is built from what the server says
// the tool takes (`ModelFieldSpec`, projected in the main process); the dialog never names a tool. The API key is not here: after
// the non-secret values are accepted, the secure-input window opens for it.
import type { IpcError, ModelAddedView, ModelAddOutcome, ModelAddValues, ModelFieldSpec, ModelSpecOutcome, SecureEndedView } from "../../shared/model.ts"

import { MODEL_PRESETS } from "./model-presets.ts"

export type AddModelOrigin = "status" | "new_agent"

export interface AddModelDialog {
  botId: string
  origin: AddModelOrigin
  preset?: "t-one"
  provider?: string
  /** loading: reading the form. unsupported: this server cannot. form: filling in. creating: the Change is being made. awaiting_key: the secure window is open. done: applied. */
  phase: "loading" | "unsupported" | "form" | "creating" | "awaiting_key" | "done"
  fields: ModelFieldSpec[]
  secretLabel: string
  /** Text as typed, per argument; a list is one text (commas or lines) turned into entries when sent. */
  values: Record<string, string>
  /** The server's own validation sentence, shown next to the form. */
  serverError: string | null
  /** Why the form could not be read or sent, or what the user can do (never a typed value). */
  notice: string | null
  changeId: string | null
  model: ModelAddedView | null
}
export type AddModelState = AddModelDialog | null

export type AddModelAction =
  | { type: "open"; botId: string; origin: AddModelOrigin; preset?: "t-one" }
  | { type: "spec_loaded"; outcome: ModelSpecOutcome }
  | { type: "spec_failed"; error: IpcError }
  | { type: "edit"; name: string; value: string }
  | { type: "provider"; id: string }
  | { type: "submit" }
  | { type: "submit_failed"; error: IpcError }
  | { type: "submitted"; outcome: ModelAddOutcome }
  | { type: "secure_ended"; ended: SecureEndedView }
  | { type: "close" }

export const SECURE_HINT = "密钥在下一步的安全窗口里输入，Flybots 不保存。"

const errorText = (error: IpcError): string => `${error.message}（${error.code}）`

/** The entries of a list typed as text: commas or line breaks separate them. */
export const listEntries = (text: string): string[] => text.split(/[\n,]+/u).map((entry) => entry.trim()).filter((entry) => entry !== "")

export function valuesOf(dialog: Pick<AddModelDialog, "fields" | "values">): ModelAddValues {
  const out: ModelAddValues = {}
  for (const field of dialog.fields) {
    const text = dialog.values[field.name] ?? ""
    out[field.name] = field.kind === "list" ? listEntries(text) : text.trim()
  }
  return out
}

/** The button is enabled when every required argument has something in it. The server decides whether it is valid. */
export const canAdd = (dialog: AddModelDialog): boolean =>
  dialog.phase === "form" && (dialog.preset === "t-one" || (dialog.fields.length > 0 && dialog.fields.every((field) => !field.required || (field.kind === "list" ? listEntries(dialog.values[field.name] ?? "").length > 0 : (dialog.values[field.name] ?? "").trim() !== ""))))

export function addModelReducer(state: AddModelState, action: AddModelAction): AddModelState {
  if (action.type === "open") return { botId: action.botId, origin: action.origin, phase: action.preset === "t-one" ? "creating" : "loading",
    ...(action.preset === undefined ? {} : { preset: action.preset }), fields: [], secretLabel: action.preset === "t-one" ? "T-One API Key" : "", values: {}, serverError: null, notice: null, changeId: null, model: null }
  if (state === null || action.type === "close") return null
  switch (action.type) {
    case "spec_loaded":
      if (action.outcome.status === "unsupported") return { ...state, phase: "unsupported", notice: action.outcome.reason }
      return { ...state, phase: "form", fields: action.outcome.fields, secretLabel: action.outcome.secretLabel, values: Object.fromEntries(action.outcome.fields.map((field) => [field.name, field.kind === "choice" ? field.choices?.[0] ?? "" : ""])) }
    case "spec_failed": return { ...state, phase: "unsupported", notice: errorText(action.error) }
    case "provider": {
      if (state.phase !== "form" || state.preset === "t-one") return state
      const preset = MODEL_PRESETS.find(p => p.providerId === action.id)
      if (action.id && !preset) return state
      const values = { ...state.values }
      for (const field of state.fields) {
        if (!Object.hasOwn(MODEL_PRESETS[0], field.name)) continue
        const value = preset?.[field.name as keyof typeof MODEL_PRESETS[number]]
        values[field.name] = field.kind === "choice" && (!value || !field.choices?.includes(value))
          ? field.choices?.[0] ?? "" : value ?? ""
      }
      return { ...state, values, provider: action.id, serverError: null, notice: null }
    }
    case "edit": return state.phase === "form" ? { ...state, values: { ...state.values, [action.name]: action.value }, serverError: null } : state
    case "submit": return canAdd(state) ? { ...state, phase: "creating", serverError: null, notice: null } : state
    // Nothing was created: back to the form, values kept.
    case "submit_failed": return state.phase === "creating" ? { ...state, phase: "form", notice: errorText(action.error) } : state
    case "submitted": {
      if (state.phase !== "creating") return state
      const { outcome } = action
      if (outcome.status === "invalid") return { ...state, phase: "form", serverError: outcome.message }
      if (outcome.status === "busy") return { ...state, phase: "form", notice: `${outcome.message}这次改动已经放进“待确认”。`, changeId: outcome.changeId }
      return { ...state, phase: "awaiting_key", changeId: outcome.changeId, notice: null }
    }
    // The secure window ended for this dialog's Change (and only for it).
    case "secure_ended": {
      if (state.changeId === null || action.ended.changeId !== state.changeId) return state
      const { ended } = action
      if (ended.status === "applied") return { ...state, phase: "done", model: ended.model ?? null, notice: ended.message }
      return { ...state, phase: "form", changeId: null, notice: ended.status === "cancelled" ? "没有输入密钥，所以还没有添加。可以再试一次；刚才的改动会留在“待确认”里，直到过期。" : ended.message }
    }
  }
}

export const DONE_TEXT = "模型已添加，Agent 现在就能用。"
