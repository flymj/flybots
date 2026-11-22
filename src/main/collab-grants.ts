// Standing QCA <-> VoxLoom collaboration authorization: one explicit confirmation covers the whole bridge — every
// managed Qoder connection and every local assistant, both directions — and survives restarts until the user revokes
// it. The grant is a preference, not a credential: VoxLoom still records every call and every egress approval digest;
// revoking mid-turn falls back to per-result confirmation.
import type { SettingsStore } from "./settings.ts"

export interface CollabGrants {
  has(): boolean
  remember(): void
  revoke(): void
}

export function collabGrants(store: SettingsStore): CollabGrants {
  return {
    has: () => store.read().collabGrantAt !== undefined,
    remember: () => { store.update((raw) => { raw.collabGrantAt = Date.now() }) },
    revoke: () => { store.update((raw) => { delete raw.collabGrantAt }) },
  }
}