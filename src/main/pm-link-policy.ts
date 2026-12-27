/** Preserve an explicit old relay choice; ambiguous or malformed settings fail closed. */
export function legacyPmNetwork(raw: unknown, env: Readonly<Record<string, string | undefined>>): { enabled: boolean; url?: string; certPin?: string } | undefined {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return { enabled: false }
  const settings = raw as Record<string, unknown>
  if (Object.hasOwn(settings, "p2pRelay")) {
    const value = settings.p2pRelay
    if (!value || typeof value !== "object" || Array.isArray(value)) return { enabled: false }
    const row = value as Record<string, unknown>
    if (typeof row.enabled !== "boolean" || (row.url !== undefined && typeof row.url !== "string") || (row.certPin !== undefined && typeof row.certPin !== "string")) return { enabled: false }
    return { enabled: row.enabled, ...(typeof row.url === "string" ? { url: row.url } : {}), ...(typeof row.certPin === "string" ? { certPin: row.certPin } : {}) }
  }
  const url = env.VOXLOOM_P2P_RELAY_URL?.trim()
  if (url) return { enabled: true, url, ...(env.VOXLOOM_P2P_RELAY_CERT_PIN ? { certPin: env.VOXLOOM_P2P_RELAY_CERT_PIN } : {}) }
  if (env.VOXLOOM_P2P_RELAY_URL !== undefined || env.VOXLOOM_P2P_RELAY_CERT_PIN !== undefined) return { enabled: false }
  return undefined
}
