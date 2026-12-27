// The shared A2A gateway contract. Electron implements it in the main process
// over the existing A2A bot service; Capacitor implements it through the native
// Swift bridge. Like QcaGateway, every method accepts typed resource references
// only: no method accepts a key, a pin, an arbitrary origin or a header bag.
// `a2aBackend` returns the vendored A2A client over an adapter-owned fetch, so
// the protocol implementation is never forked per platform.
import type { AgentBackend } from "../../vendor/voxloom-agent-client/src/types.ts"
import type { A2aBotHistorySnapshot, A2aHistoryMap } from "./a2a-history.ts"
import type { A2aBot, AgentImportOutcome, AccountView } from "./a2a-model.ts"

export interface A2aGateway {
  a2aPickFiles?(input: { botId: string }): Promise<Array<{ handle: string; name: string; sizeBytes: number; mediaType: string }>>
  a2aShowFile?(input: { botId: string; runId: string; revisionId: string; name: string; action: "preview" | "save" }): Promise<void>
  /** Saves several files of one run together, as one ZIP. */
  a2aSaveFiles?(input: { botId: string; runId: string; files: Array<{ revisionId: string; name: string }> }): Promise<void>
  /** Loads persisted local A2A conversation snapshots (never keys, pins or origins). */
  a2aLoadHistory?(): Promise<A2aHistoryMap>
  /** Persists one A2A bot's bounded conversation history snapshot locally. */
  a2aSaveHistory?(input: { botId: string; snapshot: A2aBotHistorySnapshot }): Promise<void>
  a2aBots(): Promise<A2aBot[]>
  /** Opens the native QR scanner; the connection string is parsed and stored by the trusted adapter. */
  a2aScan(): Promise<AgentImportOutcome>
  /** Imports the desktop connection string from the clipboard/pasteboard; the key never reaches the page. */
  a2aPaste(): Promise<AgentImportOutcome>
  /** Deletes the bot and its stored credential. */
  a2aRemove(input: { botId: string }): Promise<void>
  /** The vendored A2A backend for one bot, over the adapter's authenticated transport. */
  a2aBackend(input: { botId: string }): Promise<AgentBackend>
}

/**
 * The Flybots account, where the platform offers it. Signing in happens in the platform's own sheet. The account's agents are chatted with
 * through `a2aBackend`, which answers with the Agent API client for them.
 */
export interface AccountGateway {
  /** Rejects only when the platform itself fails; a server that cannot be reached is a `problem` of the view. */
  account(): Promise<AccountView>
  /** Resolves when the sheet is done, signed in or not. */
  accountSignIn(): Promise<void>
  accountSignOut(): Promise<void>
}
