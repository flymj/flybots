// The global quick-ask shortcut. Electron's `globalShortcut` is injected, so the rules (validate, replace, keep the old
// one when the new is refused, report a failure instead of swallowing it) are tested without Electron.
import { checkAccelerator } from "../shared/accelerator.ts"
import type { ShortcutStatus } from "../shared/model.ts"

export interface ShortcutApi {
  /** True when registered; false when the system refused (typically: another app owns the shortcut). May throw for an invalid accelerator. */
  register(accelerator: string, callback: () => void): boolean
  unregister(accelerator: string): void
}

export const TAKEN_REASON = "Another application already uses this shortcut, or the system refused it. Choose another in Settings."

export class ShortcutManager {
  readonly #api: ShortcutApi
  readonly #onTrigger: () => void
  readonly #onChange: () => void
  #status: ShortcutStatus
  /** The accelerator actually registered with the system (it can differ from `status` after a refused change). */
  #active: string | null = null

  constructor(api: ShortcutApi, onTrigger: () => void, onChange: () => void = () => undefined) {
    this.#api = api
    this.#onTrigger = onTrigger
    this.#onChange = onChange
    this.#status = { accelerator: "", state: "off" }
  }

  get status(): ShortcutStatus { return this.#status }

  #set(status: ShortcutStatus): ShortcutStatus { this.#status = status; this.#onChange(); return status }

  /** Registers `accelerator` (null or "" turns the shortcut off). On failure the previous shortcut keeps working and the failure is the returned status. */
  apply(accelerator: string | null): ShortcutStatus {
    const previous = this.#active
    if (accelerator === null || accelerator === "") {
      if (previous !== null) this.#api.unregister(previous)
      this.#active = null
      return this.#set({ accelerator: "", state: "off" })
    }
    const checked = checkAccelerator(accelerator)
    if (!checked.ok) return this.#fail(accelerator, previous, checked.message)
    if (previous === checked.accelerator) return this.#set({ accelerator: previous, state: "registered" })
    if (previous !== null) this.#api.unregister(previous)
    this.#active = null
    let ok = false
    let reason = TAKEN_REASON
    try { ok = this.#api.register(checked.accelerator, this.#onTrigger) } catch { reason = "The system rejected this shortcut as invalid." }
    if (ok) { this.#active = checked.accelerator; return this.#set({ accelerator: checked.accelerator, state: "registered" }) }
    // Restore what worked before, so a refused change never leaves the user without a shortcut.
    if (previous !== null) { try { if (this.#api.register(previous, this.#onTrigger)) this.#active = previous } catch { /* reported below */ } }
    return this.#fail(checked.accelerator, previous, reason)
  }

  #fail(accelerator: string, previous: string | null, reason: string): ShortcutStatus {
    // `failed` describes the requested shortcut; the still-registered previous one is mentioned in the reason.
    const note = previous === null || this.#active !== previous ? reason : `${reason} The previous shortcut (${previous}) stays active.`
    return this.#set({ accelerator, state: "failed", reason: note })
  }

  dispose(): void {
    if (this.#active !== null) this.#api.unregister(this.#active)
    this.#active = null
    this.#status = { accelerator: "", state: "off" }
  }
}
