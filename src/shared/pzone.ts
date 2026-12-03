export const PZONE_HANDLE = /^[a-z0-9_]{2,20}$/u

export type PlazaCommand =
  | { action: "status" | "connect" | "backup" | "restore" | "claim" | "visit" | "visit-notice" }
  | { action: "join"; handle: string; displayName: string }

export interface PlazaView {
  community: string
  handle: string | null
  pending?: boolean
  mounted?: boolean
  notice?: string
  latestNotice?: "mention" | "reply"
}
