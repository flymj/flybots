// The platform-neutral A2A bot view shared by the desktop and mobile Bots
// lists. A bot row never carries a key, a certificate pin or an Authorization
// header: credentials live in the OS keyring (desktop) or the Keychain (mobile)
// and are attached by the trusted adapter, never by the page.

import type { QcaSession } from "./model.ts"

/** One imported A2A peer. The logical URL scopes SDK requests. Only the trusted transport knows the endpoint. */
export type A2aBot = {
  id: string
  /** Mobile-only PM contact; its private invitation and transport stay native. */
  pm?: boolean
  /** `account`: an agent of the Flybots account this device is signed in to, reached through its account server. */
  kind: "a2a" | "account"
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

/** PM invitations open a native contact. Its address and proof never enter the web layer. */
export type AgentImportOutcome = A2aImportResult | { pmOpened: true; contactId: string }

/** What the badge beside a name says. */
export const peerKind = (bot: A2aBot): string =>
  bot.kind === "account" ? "Account" : bot.pm && bot.host ? bot.host : "A2A"

/** A list refresh may read local storage or a cached card. It does not prove reachability. */
export function peerStatus(bot: A2aBot): string {
  if (bot.kind === "account") return bot.state === "ready" ? "On your account" : bot.state === "invalid" ? "Sign in again" : "Server unreachable"
  switch (bot.state) {
    case "ready": return "Connection saved"
    case "invalid": return "New connection needed"
    case "unreachable": return "Agent unreachable"
  }
}

/**
 * The Flybots account of this device: one voxloom that the person's computers and phones share. The page learns the server's name and the
 * username. The address, the password and the sign-in stay in the platform adapter.
 */
export type AccountState = { state: "signed_out" } | {
  /** `expired`: the server ended this device's sign-in. */
  state: "signed_in" | "expired"
  server: string
  username: string
}

/** The account with its agents and conversations. `problem` says why they could not be read; `bots` are then the ones known before. */
export type AccountView = AccountState & { bots: A2aBot[]; sessions?: QcaSession[]; problem?: string }
