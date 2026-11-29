import type { Result } from "../../shared/model.ts"

export type GroupDeletion = { status: "pending" } | { status: "failed"; reason: string }

/** Requests outlive the room view, so switching away cannot unlock a pending deletion. */
export class GroupDeletions {
  #states = new Map<string, GroupDeletion>()
  #listeners = new Set<() => void>()

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener)
    return () => { this.#listeners.delete(listener) }
  }

  get(groupId: string | null): GroupDeletion | undefined {
    return groupId === null ? undefined : this.#states.get(groupId)
  }

  #set(groupId: string, deletion: GroupDeletion | undefined): void {
    if (deletion === undefined) this.#states.delete(groupId)
    else this.#states.set(groupId, deletion)
    for (const listener of this.#listeners) listener()
  }

  async run(groupId: string, remove: () => Promise<Result<unknown>>): Promise<boolean> {
    if (this.get(groupId)?.status === "pending") return false
    this.#set(groupId, { status: "pending" })
    try {
      const result = await remove()
      if (result.ok) {
        this.#set(groupId, undefined)
        return true
      }
      this.#set(groupId, { status: "failed", reason: result.error.message })
    } catch {
      this.#set(groupId, { status: "failed", reason: "Flybots could not reach the group service." })
    }
    return false
  }
}
