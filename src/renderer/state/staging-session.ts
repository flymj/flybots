import type { StageResultView, StagedView } from "../../shared/attachments.ts"
import type { FlybotsApi } from "../../shared/ipc.ts"
import type { Result } from "../../shared/model.ts"
import { emptyStaging, stagingReducer, type StagingAction } from "./attachments.ts"

type StagingBridge = Pick<FlybotsApi, "attachList" | "attachRemove" | "attachPrivate">
const noExclusions: ReadonlySet<string> = new Set()

/** A reopened composer waits for the last visit's staging cleanup and skips files already being sent. */
export class StagingOwnership {
  #work = new Map<string, Set<Promise<void>>>()
  #sending = new Set<string>()

  track(scope: string, work: Promise<void>): void {
    const requests = this.#work.get(scope) ?? new Set<Promise<void>>()
    this.#work.set(scope, requests.add(work))
    const finished = () => {
      requests.delete(work)
      if (requests.size === 0) this.#work.delete(scope)
    }
    void work.then(finished, finished)
  }

  wait(scope: string): Promise<unknown> { return Promise.allSettled(this.#work.get(scope) ?? []) }
  sending(): ReadonlySet<string> { return this.#sending }
  markSending(handles: readonly string[]): void { for (const handle of handles) this.#sending.add(handle) }
  doneSending(handles: readonly string[]): void { for (const handle of handles) this.#sending.delete(handle) }
}

export class StagingSession {
  #state = emptyStaging
  #listeners = new Set<() => void>()
  #closed = false
  #loading = false
  #adding = 0
  /** Results already queued before these handles left the composer cannot restore them. */
  #withdrawn = new Set<string>()
  #privacy = new Map<string, object>()

  constructor(
    readonly scope: string,
    private readonly bridge: StagingBridge,
    private readonly ownership: StagingOwnership,
    private readonly exclusions: () => ReadonlySet<string> = () => noExclusions,
  ) {}

  snapshot = () => this.#state
  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener)
    return () => { this.#listeners.delete(listener) }
  }

  #dispatch(action: StagingAction): void {
    if (this.#closed) return
    this.#state = stagingReducer(this.#state, action)
    for (const listener of this.#listeners) listener()
  }

  #clearWithdrawn(): void {
    if (this.#loading || this.#adding > 0) return
    this.#withdrawn.clear()
  }

  #updateBusy(): void {
    this.#dispatch({ type: "busy", busy: this.#adding > 0 || this.#privacy.size > 0 })
  }

  #belongs(handle: string): boolean {
    return !this.#closed && !this.ownership.sending().has(handle) && !this.exclusions().has(handle)
      && this.#state.staged.some(file => file.handle === handle)
  }

  #release(handles: readonly string[]): Promise<void> {
    if (handles.length === 0) return Promise.resolve()
    const work = Promise.allSettled(handles.map(async handle => { await this.bridge.attachRemove(handle) })).then(() => undefined)
    this.ownership.track(this.scope, work)
    return work
  }

  async load(): Promise<void> {
    this.#loading = true
    const previouslySending = new Set(this.ownership.sending())
    const previouslyExcluded = this.exclusions()
    try {
      await this.ownership.wait(this.scope)
      if (this.#closed) return
      const result = await this.bridge.attachList(this.scope)
      if (!result.ok) { this.#dispatch({ type: "problem", text: result.error.message }); return }
      this.#dispatch({ type: "listed", staged: result.value.filter(file => !this.#withdrawn.has(file.handle)
        && !previouslySending.has(file.handle) && !this.ownership.sending().has(file.handle)
        && !previouslyExcluded.has(file.handle) && !this.exclusions().has(file.handle)) })
    } catch {
      this.#dispatch({ type: "problem", text: "Could not load attachments. Try attaching the files again." })
    } finally {
      this.#loading = false
      this.#clearWithdrawn()
    }
  }

  stage(call: (scope: string) => Promise<Result<StageResultView>>): Promise<void> {
    if (this.#closed) return Promise.resolve()
    this.#adding += 1
    this.#updateBusy()
    const work = (async () => {
      try {
        const result = await call(this.scope)
        if (!result.ok) { this.#dispatch({ type: "problem", text: result.error.message }); return }
        if (result.value.cancelled === true) return
        if (this.#closed) {
          await this.#release(result.value.staged.map(file => file.handle).filter(handle =>
            !this.#withdrawn.has(handle) && !this.ownership.sending().has(handle) && !this.exclusions().has(handle)))
        } else {
          const staged = result.value.staged.filter(file => !this.#withdrawn.has(file.handle) && !this.exclusions().has(file.handle))
          this.#dispatch({ type: "added", result: { ...result.value, staged } })
        }
      } catch {
        this.#dispatch({ type: "problem", text: "Could not attach the files. Try again." })
      } finally {
        this.#adding -= 1
        this.#updateBusy()
        this.#clearWithdrawn()
      }
    })()
    this.ownership.track(this.scope, work)
    return work
  }

  remove(handle: string): void {
    if (!this.#belongs(handle)) return
    this.#withdrawn.add(handle)
    this.#dispatch({ type: "removed", handle })
    void this.#release([handle])
    this.#clearWithdrawn()
  }

  async setPrivate(handle: string, value: boolean): Promise<void> {
    if (!this.#belongs(handle)) return
    const request = {}
    this.#privacy.set(handle, request)
    this.#updateBusy()
    const current = () => this.#privacy.get(handle) === request && this.#belongs(handle)
    try {
      const result = await this.bridge.attachPrivate(handle, value)
      if (!current()) return
      if (result.ok) this.#dispatch({ type: "updated", view: result.value })
      else this.#dispatch({ type: "problem", text: result.error.message })
    } catch {
      if (current()) this.#dispatch({ type: "problem", text: "Could not change the file’s privacy. Try again." })
    } finally {
      if (this.#privacy.get(handle) === request) {
        this.#privacy.delete(handle)
        this.#updateBusy()
      }
    }
  }

  dismissProblems(): void { this.#dispatch({ type: "dismiss_problems" }) }

  /** Reserve exactly what the user submitted until its sender settles or transfers it to a group retry. */
  async submit(files: readonly StagedView[], deliver: () => Promise<boolean>): Promise<boolean> {
    const handles = files.map(file => file.handle)
    if (this.#closed || this.#state.busy || handles.some(handle => !this.#belongs(handle))) return false
    const problems = this.#state.problems
    this.ownership.markSending(handles)
    let accepted = false
    try {
      accepted = await deliver()
      return accepted
    } finally {
      if (accepted) {
        for (const handle of handles) this.#withdrawn.add(handle)
        this.#dispatch({ type: "handed_over", handles, clearProblems: this.#state.problems === problems })
      } else if (this.#closed) {
        void this.#release(handles.filter(handle => !this.exclusions().has(handle)))
      }
      this.ownership.doneSending(handles)
      this.#clearWithdrawn()
    }
  }

  close(): void {
    this.#closed = true
    const abandoned = this.#state.staged.map(file => file.handle)
      .filter(handle => !this.ownership.sending().has(handle) && !this.exclusions().has(handle))
    for (const handle of abandoned) this.#withdrawn.add(handle)
    void this.#release(abandoned)
  }
}
