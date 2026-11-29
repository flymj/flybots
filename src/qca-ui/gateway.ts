// The platform-neutral QCA gateway. Electron implements it in the main process
// over the typed IPC surface; Capacitor implements it through the native Swift
// bridge. Every method accepts typed resource references and validated payloads
// only: no method anywhere accepts a PAT, an arbitrary origin, an arbitrary
// URL or a header bag. Authentication is attached inside the adapter.
import type { MarketplaceApplyView, MarketplaceSearchView } from "../shared/marketplace.ts"
import type { QcaEnvironmentCreate, QcaEnvironmentView } from "../shared/qca-environment.ts"
import type { AgentModelOption, AgentSessionModelOverride } from "../shared/agent-settings.ts"
import type {
  QcaBot, QcaBotCreate, QcaCatalogView, QcaCredentialState, QcaEvent,
  QcaHistory, QcaImage, QcaNotificationState, QcaRegion, QcaSendResult, QcaSession,
} from "./model.ts"
import type { SecureOpenOutcome } from "../shared/model.ts"
import type { AgentSettingsMutation, AgentSettingsSection, AgentSettingsView, QcaConnectionAdd, QcaConnectionHelpInput, QcaIdentityConnectionTarget } from "../shared/agent-settings.ts"

/** Receives normalized events for one attached session. */
export type QcaEventSink = (event: QcaEvent) => void

/** Detaches the stream and removes the sink. Calling it more than once is safe. */
export type QcaUnsubscribe = () => void

/** A native attachment selection. Its handle is scoped to one session draft. */
export type QcaAttachment = { id: string; name: string; size: number; image?: QcaImage }

/** A settings failure expressed in app-facing words by the trusted adapter. */
export class QcaSettingsError extends Error {
  constructor(readonly code: string, message: string) {
    super(message)
    this.name = "QcaSettingsError"
  }
}

/** Native credential entry and health. The PAT itself never crosses this boundary. */
export interface QcaCredentialService {
  credentialState(input: { region: QcaRegion }): Promise<QcaCredentialState>
  /** Opens the platform's secure credential entry (secure window / SwiftUI sheet). */
  connect(input: { region: QcaRegion }): Promise<QcaCredentialState>
  disconnect(input: { region: QcaRegion }): Promise<QcaCredentialState>
}

/** List, read back and create Bots; the catalog also lists Identities and Environments. */
export interface QcaBotDirectory {
  catalog(input: { region?: QcaRegion }): Promise<QcaCatalogView>
  createEnvironment?(input: QcaEnvironmentCreate): Promise<QcaEnvironmentView>
  botModels?(region: QcaRegion): Promise<AgentModelOption[]>
  createBot(input: QcaBotCreate): Promise<QcaBot>
  /** Supported by adapters that manage settings for an enrolled Forward Bot. */
  agentSettings?(botId: string): Promise<AgentSettingsView>
  updateAgentSettings?(botId: string, change: AgentSettingsMutation): Promise<AgentSettingsView>
  searchMarketplace?(qcaBotId: string, query: string, refresh: boolean): Promise<MarketplaceSearchView>
  applyMarketplace?(qcaBotId: string, revision: string, packageId: string, entryId: string, enable: boolean, importIntoQca?: boolean): Promise<MarketplaceApplyView>
}

/** Read Sessions and paginated Event history. */
export interface QcaConversationStore {
  sessions(input: { botId: string }): Promise<QcaSession[]>
  session(input: { sessionId: string }): Promise<QcaSession>
  history(input: { sessionId: string; after?: string }): Promise<QcaHistory>
}

/** Create a Session, send, confirm or deny a tool, cancel, and open one event stream. */
export interface QcaConversationTransport {
  sessionModels?(botId: string): Promise<AgentModelOption[]>
  updateSessionModel?(input: { sessionId: string; submission: string; modelOverride: AgentSessionModelOverride | null }): Promise<QcaSession>
  createSession(input: { botId: string; title?: string; submission: string; modelOverride?: AgentSessionModelOverride }): Promise<QcaSession>
  /** `submission` is the client idempotency key; an uncertain retry reuses the same body and key. */
  send(input: { sessionId: string; text: string; submission: string; attachmentIds?: string[] }): Promise<QcaSendResult>
  pickAttachment?(input: { sessionId: string; source?: "photos" | "files" }): Promise<QcaAttachment | null>
  removeAttachment?(input: { sessionId: string; attachmentId: string }): Promise<void>
  confirm(input: { sessionId: string; toolUseId: string; decision: "allow" | "deny"; submission: string }): Promise<QcaSession>
  cancel(input: { sessionId: string; submission: string }): Promise<QcaSession>
  /**
   * Streams one session's events. `after` is the durable Event cursor used as
   * Last-Event-ID; `undefined` tails the stream and must be paired with a fresh
   * history read by the caller. Returns the unsubscribe function.
   */
  attach(sessionId: string, after: string | undefined, onEvent: QcaEventSink): QcaUnsubscribe
}

/** APNs attention notifications through the minimal relay; health is separate from QCA health. */
export interface QcaNotificationRegistration {
  notificationState(): Promise<QcaNotificationState>
  registerNotifications(): Promise<QcaNotificationState>
  unregisterNotifications(): Promise<QcaNotificationState>
}

/** The whole typed surface a shared workspace consumes, divided by responsibility. */
export interface QcaGateway extends
  QcaCredentialService,
  QcaBotDirectory,
  QcaConversationStore,
  QcaConversationTransport,
  QcaNotificationRegistration {
  addConnection?(input: QcaConnectionAdd): Promise<SecureOpenOutcome>
  workspaceConnections?(input: QcaIdentityConnectionTarget): Promise<AgentSettingsSection>
  openConnectionHelp?(input: QcaConnectionHelpInput): Promise<void>
}
