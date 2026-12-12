// Window-local, text only. In particular, an attachment is never retained here:
// the main process owns it and the staging session controls its lifetime.
interface DraftState {
  text: string
  sending: boolean
  problem: string | null
}

export class ComposerDraft {
  #state: DraftState = { text: "", sending: false, problem: null }
  #sentPrefix = ""
  #listeners = new Set<() => void>()

  constructor(private readonly onPresenceChange?: () => void) {}

  snapshot = (): DraftState => this.#state
  subscribe = (listener: () => void) => {
    this.#listeners.add(listener)
    return () => { this.#listeners.delete(listener) }
  }

  #update(state: DraftState): void {
    const before = this.hasText()
    this.#state = state
    if (before !== this.hasText()) this.onPresenceChange?.()
    for (const listener of this.#listeners) listener()
  }

  hasText(): boolean { return this.#state.text.trim() !== "" }
  edit = (text: string): void => {
    // Replacing the submitted text starts a fresh draft, even when the user
    // later types a sentence that happens to begin with the same words.
    if (!text.startsWith(this.#sentPrefix)) this.#sentPrefix = ""
    this.#update({ ...this.#state, text, problem: null })
  }

  // The lock and the eventual acknowledgement belong to this conversation,
  // even if the user switches away and returns before the send completes.
  async submit(deliver: () => Promise<boolean>): Promise<boolean> {
    if (this.#state.sending) return false
    this.#sentPrefix = this.#state.text
    this.#update({ text: this.#state.text, sending: true, problem: null })
    try {
      const accepted = await deliver()
      const current = this.#state.text
      const text = accepted ? current.slice(this.#sentPrefix.length) : current
      this.#update({ text, sending: false, problem: null })
      return accepted
    } catch {
      this.#update({ text: this.#state.text, sending: false, problem: "Could not confirm delivery. Check the conversation before sending again." })
      return false
    } finally { this.#sentPrefix = "" }
  }
}

export class ComposerDrafts {
  #drafts = new Map<string, ComposerDraft>()
  #listeners = new Set<() => void>()
  #revision = 0
  // The rail only needs to rerender when a draft appears or disappears.
  revision = () => this.#revision
  subscribe = (listener: () => void) => {
    this.#listeners.add(listener)
    return () => { this.#listeners.delete(listener) }
  }

  hasText(key: string): boolean { return this.#drafts.get(key)?.hasText() === true }

  hasAnyText(): boolean {
    for (const draft of this.#drafts.values()) if (draft.hasText()) return true
    return false
  }

  get(key: string): ComposerDraft {
    let draft = this.#drafts.get(key)
    if (!draft) {
      draft = new ComposerDraft(() => {
        this.#revision++
        for (const listener of this.#listeners) listener()
      })
      this.#drafts.set(key, draft)
    }
    return draft
  }
}
