// The platform-neutral A2A bot view shared by the desktop and mobile Bots
// lists. A bot row never carries a key, a certificate pin or an Authorization
// header: credentials live in the OS keyring (desktop) or the Keychain (mobile)
// and are attached by the trusted adapter, never by the page.

/** One imported A2A peer. `agentUrl` is the peer's own endpoint, used only to scope requests. */
export type A2aBot = {
  id: string
  kind: "a2a"
  name: string
  host: string
  agentUrl: string
  description: string
  streaming: boolean
  state: "ready" | "invalid" | "unreachable"
  problem?: string
}

/** A QR scan or pasteboard import returns the bot view only — never the connection string's key or pin. */
export type A2aImportResult = { bot: A2aBot }