// The platform-neutral A2A bot view shared by the desktop and mobile Bots
// lists. A bot row never carries a key, a certificate pin or an Authorization
// header: credentials live in the OS keyring (desktop) or the Keychain (mobile)
// and are attached by the trusted adapter, never by the page.

/** One imported A2A peer. The logical URL scopes SDK requests. Only the trusted transport knows the endpoint. */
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

/** A list refresh may read local storage or a cached card. It does not prove reachability. */
export function peerStatus(bot: A2aBot): string {
  switch (bot.state) {
    case "ready": return "Connection saved"
    case "invalid": return "New connection needed"
    case "unreachable": return "Agent unreachable"
  }
}
