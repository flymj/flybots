import type { PmHubSnapshot } from "../../shared/pm-hub-types.ts"
import { formatHubHostLabel, isFlybotsScopePeer } from "../../shared/pm-hub-scope.ts"

export interface HubRailContact {
  id: string
  direction: "out"
  state: "active"
  name: string
  fingerprint: string
  hostname?: string
}

export function hubRailContacts(snapshot: PmHubSnapshot | null): HubRailContact[] {
  if (!snapshot?.loggedIn) return []
  return snapshot.pms
    .filter(
      (p) =>
        p.online &&
        isFlybotsScopePeer(p) &&
        p.pmId !== snapshot.selfPmId &&
        !(snapshot.selfPmId !== "" && p.pmId.startsWith(`${snapshot.selfPmId}::`)),
    )
    .map((p) => {
      const hostname = formatHubHostLabel(p.hostname)
      return {
        id: `hub:${p.pmId}`,
        direction: "out" as const,
        state: "active" as const,
        name: p.name,
        fingerprint: p.pmId,
        ...(hostname ? { hostname } : {}),
      }
    })
}