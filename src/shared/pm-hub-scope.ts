import type { PmHubPeerEntry } from "./pm-hub-types.ts"

export const PM_HUB_APP_SCOPE = "flybots"
export const PM_HUB_APP_SCOPE_HEADER = "appScope"

export function withAppScope<T extends object>(payload: T): T & { appScope: string } {
  return { ...payload, appScope: PM_HUB_APP_SCOPE }
}

export function appScopeHeaders(headers: Record<string, string> = {}): Record<string, string> {
  return { ...headers, [PM_HUB_APP_SCOPE_HEADER]: PM_HUB_APP_SCOPE }
}

export function isFlybotsScopePeer(peer: PmHubPeerEntry): boolean {
  if (peer.appScope !== undefined) return peer.appScope === PM_HUB_APP_SCOPE
  return peer.clientKind === PM_HUB_APP_SCOPE
}