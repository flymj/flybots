// The VoxLoom listener binds the wildcard address, but uses its configured HTTPS
// origin as the exact audience of each scoped key. Changing that name on every
// DHCP renewal would invalidate otherwise valid invitations on the next boot.
import { existsSync } from "node:fs"
import { join } from "node:path"
import type { A2aInviteInfo } from "../../vendor/voxloom-agent-client/src/index.ts"
import { parseAbsoluteUrl } from "../shared/agent-url.ts"
import { loadA2aCertificate, prepareA2aIdentity } from "./a2a-connection.ts"
import { isA2aIPv4 } from "./a2a-dial.ts"
import { a2aLanName, primaryLan } from "./a2a-lan.ts"
import { readProfileFile, writeProfileFile } from "./profile-file.ts"

type Identity = NonNullable<ReturnType<typeof prepareA2aIdentity>>
export type A2aHosting = Identity & {
  liveOrigin?: () => string | null
  upgrade?: (invites: A2aInviteInfo[]) => void
}

export function prepareHosting(directory: string, host: string | undefined, port: number,
  address: () => string | undefined = () => primaryLan()?.address): A2aHosting | null {
  if (host?.trim()) return prepareA2aIdentity(directory, host, port)
  const existing = existsSync(join(directory, "certificate.pem"))
  // Generate an identity even if opened offline. No loopback/SSH identity is used here.
  const identity = loadA2aCertificate(directory)
  const stable = a2aLanName(identity.pin)
  const file = join(directory, "automatic-host")
  const saved = readProfileFile(file)?.trim()
  const upgrading = existing && saved === undefined
  const initial = upgrading ? address() : undefined
  const audience = saved && isA2aIPv4(saved) ? saved : initial && isA2aIPv4(initial) ? initial : stable
  // An offline upgrade uses the stable name immediately, but cannot tell
  // whether old invitations exist yet. Keep this check pending across a
  // crash, a timeout, or an exit that skipped the check after a new share.
  const pending = "pending:" + stable
  const stored = audience === stable && (upgrading || saved === pending) ? pending : audience
  if (saved !== stored) writeProfileFile(file, stored + "\n")
  const origin = `https://${audience}:${port}`
  return {
    ...identity, origin,
    liveOrigin: () => {
      const ip = address()
      return ip && isA2aIPv4(ip) ? `https://${ip}:${port}` : null
    },
    // Preserve keys issued by an older Flybots under its numeric audience.
    // An upgrade can happen after the first move or even while offline. An
    // unambiguous prior issuer from the owner's SDK can recover those keys
    // at the next restart. Never switch away from a working audience.
    ...(stored === stable ? {} : { upgrade(invites: A2aInviteInfo[]) {
      const now = Date.now()
      const live = invites.filter(row => row.revokedAt === null && row.expiresAt > now)
      if (live.some(row => row.audience === origin)) {
        if (stored === pending) writeProfileFile(file, stable + "\n")
        return
      }
      const prior = new Set<string>()
      for (const row of live) {
        const url = parseAbsoluteUrl(row.audience)
        if (url?.protocol === "https:" && url.origin === row.audience && url.port === String(port) && isA2aIPv4(url.hostname)) {
          prior.add(url.hostname)
        }
      }
      if (prior.size > 1) return
      const next = prior.values().next().value ?? stable
      if (next !== stored) writeProfileFile(file, next + "\n")
    } }),
  }
}
