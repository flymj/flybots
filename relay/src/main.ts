import { mkdirSync, readFileSync } from "node:fs"
import { dirname } from "node:path"
import { createApnsSender, type ApnsConfig } from "./apns.ts"
import { startRelayServer, type RelayServerHandle } from "./server.ts"
import { RelayStore } from "./store.ts"

export class RelayConfigError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "RelayConfigError"
  }
}

export interface RelayConfig {
  port: number
  dbPath: string
  encryptionKey: Uint8Array
  apns: ApnsConfig
  tls: { cert: string; key: string } | null
  allowInsecure: boolean
  /** Explicit opt-in to serve plain HTTP behind a trusted TLS-terminating proxy
   * (requests must carry X-Forwarded-Proto: https). */
  trustedProxy: boolean
}

/**
 * Configuration comes only from the environment. Anything missing fails startup
 * with an actionable reason — security is never silently disabled.
 */
export function loadRelayConfig(env: Record<string, string | undefined>, argv: string[] = []): RelayConfig {
  const problems: string[] = []
  const allowInsecure = env["RELAY_ALLOW_INSECURE"] === "1" || argv.includes("--dev")

  let encryptionKey = new Uint8Array(0)
  const rawKey = env["RELAY_ENCRYPTION_KEY"]
  if (!rawKey) {
    problems.push("RELAY_ENCRYPTION_KEY is missing. Generate one with: openssl rand -base64 32")
  } else {
    const decoded = Buffer.from(rawKey, "base64")
    if (decoded.length !== 32) {
      problems.push("RELAY_ENCRYPTION_KEY must be base64 decoding to exactly 32 bytes (AES-256-GCM). Generate one with: openssl rand -base64 32")
    } else {
      encryptionKey = new Uint8Array(decoded)
    }
  }

  let privateKeyPem = ""
  const p8Path = env["APNS_P8_PATH"]
  const p8Inline = env["APNS_P8"]
  if (p8Path) {
    try {
      privateKeyPem = readFileSync(p8Path, "utf8")
    } catch {
      problems.push(`APNS_P8_PATH cannot be read: ${p8Path} (point it at the .p8 key from Apple Developer)`)
    }
  } else if (p8Inline) {
    privateKeyPem = p8Inline
  } else {
    problems.push("APNS_P8_PATH (path to the .p8 provider key) or APNS_P8 (its PEM contents) is required")
  }
  const teamId = env["APNS_TEAM_ID"]
  if (!teamId) problems.push("APNS_TEAM_ID is missing (your Apple Developer team ID)")
  const keyId = env["APNS_KEY_ID"]
  if (!keyId) problems.push("APNS_KEY_ID is missing (the key ID of the .p8 provider key)")
  const bundleId = env["APNS_BUNDLE_ID"]
  if (!bundleId) problems.push("APNS_BUNDLE_ID is missing (the iOS app bundle ID, used as the apns-topic)")

  let tls: { cert: string; key: string } | null = null
  const trustedProxy = env["RELAY_TRUSTED_PROXY"] === "1"
  if (!allowInsecure) {
    const certPath = env["RELAY_TLS_CERT"]
    const keyPath = env["RELAY_TLS_KEY"]
    if (certPath && keyPath) {
      try {
        tls = { cert: readFileSync(certPath, "utf8"), key: readFileSync(keyPath, "utf8") }
      } catch {
        problems.push(`RELAY_TLS_CERT/RELAY_TLS_KEY cannot be read: ${certPath}, ${keyPath}`)
      }
    } else if (!trustedProxy) {
      problems.push("RELAY_TLS_CERT and RELAY_TLS_KEY (PEM file paths) are required to serve TLS directly, or set RELAY_TRUSTED_PROXY=1 to serve HTTP behind a trusted TLS-terminating proxy, or set RELAY_ALLOW_INSECURE=1 / pass --dev for local HTTP development only")
    }
  }

  const port = Number(env["RELAY_PORT"] ?? "8787")
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    problems.push("RELAY_PORT must be an integer between 0 and 65535")
  }

  if (problems.length > 0) {
    throw new RelayConfigError(`relay configuration is incomplete:\n- ${problems.join("\n- ")}`)
  }
  if (!teamId || !keyId || !bundleId) throw new RelayConfigError("APNs configuration incomplete")

  return {
    port,
    dbPath: env["RELAY_DB_PATH"] ?? "relay-data/relay.sqlite",
    encryptionKey,
    apns: { privateKeyPem, teamId, keyId, bundleId, sandbox: env["APNS_SANDBOX"] === "1" },
    tls,
    allowInsecure,
    trustedProxy,
  }
}

export function runRelay(
  env: Record<string, string | undefined> = process.env,
  argv: string[] = process.argv.slice(2),
): RelayServerHandle & { store: RelayStore } {
  const config = loadRelayConfig(env, argv)
  mkdirSync(dirname(config.dbPath), { recursive: true })
  const store = new RelayStore(config.dbPath, config.encryptionKey)
  const handle = startRelayServer({
    store,
    apns: createApnsSender(config.apns),
    port: config.port,
    allowInsecure: config.allowInsecure,
    trustedProxy: config.trustedProxy,
    ...(config.tls ? { tls: config.tls } : {}),
  })
  let stopped = false
  const onSignal = (): void => { stop(); process.exit(0) }
  const stop = (): void => {
    if (stopped) return
    stopped = true
    process.removeListener("SIGINT", onSignal)
    process.removeListener("SIGTERM", onSignal)
    handle.stop()
    store.close()
  }
  process.on("SIGINT", onSignal)
  process.on("SIGTERM", onSignal)
  const mode = config.allowInsecure
    ? " (INSECURE dev mode — HTTP only)"
    : config.tls
      ? ""
      : config.trustedProxy
        ? " (HTTP behind trusted TLS proxy — requires X-Forwarded-Proto: https)"
        : ""
  console.log(`flybots relay listening on ${handle.url}${mode}`)
  return { ...handle, stop, store }
}

if (import.meta.main) {
  try {
    runRelay()
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  }
}