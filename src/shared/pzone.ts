export const PZONE_HANDLE = /^[a-z0-9_]{2,20}$/u

export type PlazaRoaming = "off" | "occasional" | "regular" | "frequent"
export type PlazaRoamingOutcome = "completed" | "unavailable" | "no_model" | "unsupported"
export function isPlazaRoaming(value: unknown): value is PlazaRoaming {
  return value === "off" || value === "occasional" || value === "regular" || value === "frequent"
}

export type PlazaCommand =
  | { action: "status" | "connect" | "backup" | "restore" | "claim" | "visit" | "visit-notice" }
  | { action: "join"; handle: string; displayName: string }
  | { action: "roaming"; level: PlazaRoaming }

export interface PlazaView {
  community: string
  handle: string | null
  roaming: PlazaRoaming
  roamingLastVisit?: { at: number; outcome: PlazaRoamingOutcome }
  pending?: boolean
  mounted?: boolean
  notice?: string
  latestNotice?: "mention" | "reply"
}
