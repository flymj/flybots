import type { PmHubPeerEntry } from "./pm-hub-types.ts"

export const PM_HUB_APP_SCOPE = "flybots"

export function withAppScope<T extends object>(payload: T): T & { appScope: string } {
  return { ...payload, appScope: PM_HUB_APP_SCOPE }
}

export function isFlybotsScopePeer(peer: PmHubPeerEntry): boolean {
  if (peer.appScope !== undefined) return peer.appScope === PM_HUB_APP_SCOPE
  return peer.clientKind === PM_HUB_APP_SCOPE
}

/** Clean computer/device label shown beside shared hub agents (strips mDNS `.local`). */
export function formatHubHostLabel(hostname: string | undefined): string {
  return (hostname ?? "").trim().replace(/\.local$/iu, "")
}