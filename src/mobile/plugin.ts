// The typed contract with the native FlybotsQca plugin (Task 5). The PAT is
// entered in SwiftUI, stored in the Keychain and attached by URLSession — it
// never crosses this bridge. As defense in depth, every call is rebuilt from
// its own key whitelist: a PAT, an origin, a URL or a header bag smuggled into
// an input object is dropped here even if the type system was bypassed.
//
// `registerPlugin` is resolved per call through the live module binding, so
// the plugin is never captured at module-evaluation time (test harnesses swap
// the core module after this file was first loaded).
import type { AgentModelOption } from "../shared/agent-settings.ts"
import type { QcaAttachment } from "../qca-ui/gateway.ts"
import type { A2aBot, AgentImportOutcome, AccountState } from "../qca-ui/a2a-model.ts"
import type { A2aBotHistorySnapshot, A2aHistoryMap } from "../qca-ui/a2a-history.ts"
import { verifyA2aImport } from "./a2a-transport.ts"
import type { A2aFrame, A2aRequestInput, A2aRequestResult, A2aStreamInput } from "./a2a-transport.ts"
import type { PmChatInput, PmChatSnapshot, PmTraceItem } from "../qca-ui/pm-chat-model.ts"
import { registerPlugin, type PluginListenerHandle } from "@capacitor/core"
import type {
  QcaBot, QcaBotCreate, QcaCatalogView, QcaCredentialState, QcaEvent,
  QcaHistory, QcaNotificationState, QcaRegion, QcaSendResult, QcaSession,
} from "../qca-ui/model.ts"

/** The native bridge contract. Normalized events arrive on the `qcaEvent` channel. */
export interface MobileQcaPlugin {
  a2aPickFiles(input: { botId: string }): Promise<{ files: { handle: string; name: string; sizeBytes: number; mediaType: string }[] }>
  a2aShowFile(input: { botId: string; name: string; action: "preview" | "save"; contentBase64: string }): Promise<void>
  a2aReadFiles: NonNullable<import("./a2a-transport.ts").A2aTransportPlugin["a2aReadFiles"]>
  a2aArtifact: NonNullable<import("./a2a-transport.ts").A2aTransportPlugin["a2aArtifact"]>
  credentialState(options: { region: QcaRegion }): Promise<QcaCredentialState>
  connect(options: { region: QcaRegion }): Promise<QcaCredentialState>
  disconnect(options: { region: QcaRegion }): Promise<QcaCredentialState>
  catalog(options: { region?: QcaRegion }): Promise<QcaCatalogView>
  createBot(options: QcaBotCreate): Promise<QcaBot>
  sessions(options: { botId: string }): Promise<{ sessions: QcaSession[] }>
  session(options: { sessionId: string }): Promise<QcaSession>
  history(options: { sessionId: string; after?: string }): Promise<QcaHistory>
  sessionModels(options: { botId: string }): Promise<{ models: AgentModelOption[] }>
  createSession(options: { botId: string; title?: string; submission: string; model?: string; effort?: string }): Promise<QcaSession>
  updateSessionModel(options: { sessionId: string; submission: string; model: string | null; effort?: string }): Promise<QcaSession>
  pickAttachment(options: { sessionId: string; source?: "photos" | "files" }): Promise<{ attachment: QcaAttachment | null }>
  removeAttachment(options: { sessionId: string; attachmentId: string }): Promise<void>
  send(options: { sessionId: string; text: string; submission: string; attachmentIds?: string[] }): Promise<QcaSendResult>
  confirm(options: { sessionId: string; toolUseId: string; decision: "allow" | "deny"; submission: string }): Promise<QcaSession>
  cancel(options: { sessionId: string; submission: string }): Promise<QcaSession>
  attach(options: { sessionId: string; after?: string }): Promise<void>
  detach(options: { sessionId: string }): Promise<void>
  notificationState(): Promise<QcaNotificationState>
  registerNotifications(): Promise<QcaNotificationState>
  unregisterNotifications(): Promise<QcaNotificationState>
  addListener(eventName: "qcaEvent", listenerFunc: (frame: { sessionId: string; event: QcaEvent }) => void): Promise<PluginListenerHandle>
  // The Flybots account: its address, password and sign-in stay native. Its
  // Agent API is called through a2aRequest / a2aStream under the bot id "account".
  accountState(): Promise<AccountState>
  accountSignIn(): Promise<AccountState>
  accountSignOut(): Promise<AccountState>
  /** Writes one whole message to the system pasteboard; native owns UIPasteboard. */
  copyText(options: { text: string }): Promise<void>
  // A2A (Task 1): the key and certificate pin are attached natively; these
  // calls carry typed references and request bodies only. SSE frames arrive
  // on the `a2aFrame` channel, routed by streamId.
  /** Opens the OS-owned PM sheet. No card, address, key or result crosses the bridge. */
  pmLinks(): Promise<{ contactId?: string }>
  pmChat(input: PmChatInput): Promise<PmChatSnapshot>
  a2aBots(): Promise<{ bots: A2aBot[] }>
  a2aScan(): Promise<AgentImportOutcome>
  a2aPaste(): Promise<AgentImportOutcome>
  a2aFinishImport(options: { pendingId: string; accept: boolean }): Promise<void>
  a2aRemove(options: { botId: string }): Promise<void>
  a2aRequest(options: A2aRequestInput): Promise<A2aRequestResult>
  a2aStream(options: A2aStreamInput): Promise<void>
  a2aCancelStream(options: { streamId: string }): Promise<void>
  a2aHistoryRead(): Promise<{ history: A2aHistoryMap }>
  a2aHistoryWrite(options: { botId: string; snapshot: A2aBotHistorySnapshot }): Promise<void>
  addListener(eventName: "a2aFrame", listenerFunc: (frame: A2aFrame) => void): Promise<PluginListenerHandle>
  addListener(eventName: "pmHubChanged", listenerFunc: (payload?: Record<string, unknown>) => void): Promise<PluginListenerHandle>
  addListener(eventName: "pmChatUpdated", listenerFunc: (payload: PmChatSnapshot) => void): Promise<PluginListenerHandle>
}

/** The only keys each method may ever send. Anything else never reaches native. */
const ALLOWED_KEYS = {
  credentialState: ["region"],
  connect: ["region"],
  disconnect: ["region"],
  catalog: ["region"],
  createBot: ["region", "name", "purpose", "identityId", "environmentId", "submission"],
  sessions: ["botId"],
  session: ["sessionId"],
  history: ["sessionId", "after"],
  sessionModels: ["botId"],
  createSession: ["botId", "title", "submission", "model", "effort"],
  updateSessionModel: ["sessionId", "submission", "model", "effort"],
  pickAttachment: ["sessionId", "source"],
  removeAttachment: ["sessionId", "attachmentId"],
  send: ["sessionId", "text", "submission", "attachmentIds"],
  confirm: ["sessionId", "toolUseId", "decision", "submission"],
  cancel: ["sessionId", "submission"],
  attach: ["sessionId", "after"],
  detach: ["sessionId"],
  accountState: [],
  accountSignIn: [],
  accountSignOut: [],
  copyText: ["text"],
  pmLinks: [],
  pmChat: ["op", "contactId", "threadId", "text", "submission"],
  a2aBots: [],
  a2aScan: [],
  a2aPaste: [],
  a2aFinishImport: ["pendingId", "accept"],
  a2aRemove: ["botId"],
  a2aPickFiles: ["botId"],
  a2aReadFiles: ["botId", "handles", "release"],
  a2aArtifact: ["botId", "runId", "revisionId", "contentBase64"],
  a2aShowFile: ["botId", "name", "action", "contentBase64"],
  a2aRequest: ["botId", "path", "method", "body", "contentType"],
  a2aStream: ["botId", "path", "method", "body", "contentType", "streamId", "lastEventId"],
  a2aCancelStream: ["streamId"],
  a2aHistoryRead: [],
  a2aHistoryWrite: ["botId", "snapshot"],
} as const satisfies Record<string, readonly string[]>

type GuardedMethod = keyof typeof ALLOWED_KEYS

/** Rebuilds the payload from own whitelisted keys; undefined optionals stay omitted. */
function pick(method: GuardedMethod, input: object): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  const source = input as Record<string, unknown>
  for (const key of ALLOWED_KEYS[method]) {
    if (Object.hasOwn(source, key) && source[key] !== undefined) out[key] = source[key]
  }
  return out
}

const native = (): MobileQcaPlugin => registerPlugin<MobileQcaPlugin>("FlybotsQca")

function sanitizeTrace(raw: unknown): PmTraceItem[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const out: PmTraceItem[] = []
  for (const row of raw) {
    if (!row || typeof row !== "object") continue
    const item = row as Record<string, unknown>
    if (typeof item.id !== "string" || typeof item.label !== "string") continue
    const kind = item.kind === "status" || item.kind === "thinking" || item.kind === "tool" || item.kind === "plan" || item.kind === "progress"
      ? item.kind
      : "status"
    const status = item.status === "running" || item.status === "done" || item.status === "failed"
      ? item.status
      : "running"
    out.push({
      id: item.id,
      kind,
      label: item.label,
      status,
      ...(typeof item.detail === "string" && item.detail ? { detail: item.detail } : {}),
      ...(typeof item.at === "number" ? { at: item.at } : {}),
    })
  }
  return out.length > 0 ? out : undefined
}

function sanitizePmMessage(msg: PmChatSnapshot["contacts"] extends never ? never : NonNullable<PmChatSnapshot["conversation"]>["threads"][number]["messages"][number]) {
  const trace = sanitizeTrace(msg.trace)
  return {
    id: msg.id,
    role: msg.role,
    text: msg.text,
    ...(msg.delivery ? { delivery: msg.delivery } : {}),
    ...(msg.error ? { error: msg.error } : {}),
    ...(msg.streaming !== undefined ? { streaming: Boolean(msg.streaming) } : {}),
    ...(trace ? { trace } : {}),
  }
}

/** Copy only the public PM view; native owns invitations, proofs and routing. */
export function pmSnapshot(value: PmChatSnapshot): PmChatSnapshot {
  if (!value || !Array.isArray(value.contacts)) throw new Error("The PM contact list could not be read.")
  const contacts = value.contacts.map(({ id, name, fingerprint, state, status, online }) => ({
    id, name, fingerprint, state, status,
    ...(typeof online === "boolean" ? { online } : {}),
  }))
  const conversation = value.conversation && {
    contactId: value.conversation.contactId,
    threads: value.conversation.threads.map(thread => {
      const trace = sanitizeTrace(thread.trace)
      return {
        id: thread.id, state: thread.state, cancelling: thread.cancelling,
        messages: thread.messages.map(sanitizePmMessage),
        ...(thread.pending ? { pending: sanitizePmMessage(thread.pending) } : {}),
        ...(thread.ownerApproval ? { ownerApproval: thread.ownerApproval } : {}),
        ...(trace ? { trace } : {}),
        ...(typeof thread.partialReply === "string" && thread.partialReply ? { partialReply: thread.partialReply } : {}),
        ...(typeof thread.queuedCount === "number" && thread.queuedCount > 0 ? { queuedCount: thread.queuedCount } : {}),
      }
    }),
  }
  return { contacts, ...(conversation ? { conversation } : {}), ...(value.notice ? { notice: value.notice } : {}) }
}

const guarded = (method: GuardedMethod) =>
  (input: object): Promise<unknown> => (native()[method] as (options: Record<string, unknown>) => Promise<unknown>)(pick(method, input))

/** The guarded plugin the mobile gateway calls. Shape matches MobileQcaPlugin exactly. */
export const FlybotsQca: MobileQcaPlugin = {
  credentialState: guarded("credentialState") as MobileQcaPlugin["credentialState"],
  connect: guarded("connect") as MobileQcaPlugin["connect"],
  disconnect: guarded("disconnect") as MobileQcaPlugin["disconnect"],
  catalog: guarded("catalog") as MobileQcaPlugin["catalog"],
  createBot: guarded("createBot") as MobileQcaPlugin["createBot"],
  sessions: guarded("sessions") as MobileQcaPlugin["sessions"],
  session: guarded("session") as MobileQcaPlugin["session"],
  history: guarded("history") as MobileQcaPlugin["history"],
  sessionModels: guarded("sessionModels") as MobileQcaPlugin["sessionModels"],
  createSession: guarded("createSession") as MobileQcaPlugin["createSession"],
  updateSessionModel: guarded("updateSessionModel") as MobileQcaPlugin["updateSessionModel"],
  send: guarded("send") as MobileQcaPlugin["send"],
  pickAttachment: guarded("pickAttachment") as MobileQcaPlugin["pickAttachment"],
  removeAttachment: guarded("removeAttachment") as MobileQcaPlugin["removeAttachment"],
  confirm: guarded("confirm") as MobileQcaPlugin["confirm"],
  cancel: guarded("cancel") as MobileQcaPlugin["cancel"],
  attach: guarded("attach") as MobileQcaPlugin["attach"],
  detach: guarded("detach") as MobileQcaPlugin["detach"],
  accountState: guarded("accountState") as unknown as MobileQcaPlugin["accountState"],
  accountSignIn: guarded("accountSignIn") as unknown as MobileQcaPlugin["accountSignIn"],
  accountSignOut: guarded("accountSignOut") as unknown as MobileQcaPlugin["accountSignOut"],
  copyText: guarded("copyText") as MobileQcaPlugin["copyText"],
  pmLinks: async () => { const result = await guarded("pmLinks")({}) as { contactId?: unknown }; return typeof result?.contactId === "string" ? { contactId: result.contactId } : {} },
  pmChat: async input => pmSnapshot(await guarded("pmChat")(input) as PmChatSnapshot),
  a2aBots: guarded("a2aBots") as MobileQcaPlugin["a2aBots"],
  a2aScan: async () => verifyA2aImport(FlybotsQca, await native().a2aScan()),
  a2aPaste: async () => verifyA2aImport(FlybotsQca, await native().a2aPaste()),
  a2aFinishImport: guarded("a2aFinishImport") as MobileQcaPlugin["a2aFinishImport"],
  a2aRemove: guarded("a2aRemove") as MobileQcaPlugin["a2aRemove"],
  a2aPickFiles: guarded("a2aPickFiles") as MobileQcaPlugin["a2aPickFiles"],
  a2aReadFiles: guarded("a2aReadFiles") as MobileQcaPlugin["a2aReadFiles"],
  a2aArtifact: guarded("a2aArtifact") as MobileQcaPlugin["a2aArtifact"],
  a2aShowFile: guarded("a2aShowFile") as MobileQcaPlugin["a2aShowFile"],
  a2aRequest: guarded("a2aRequest") as MobileQcaPlugin["a2aRequest"],
  a2aStream: guarded("a2aStream") as MobileQcaPlugin["a2aStream"],
  a2aCancelStream: guarded("a2aCancelStream") as MobileQcaPlugin["a2aCancelStream"],
  a2aHistoryRead: guarded("a2aHistoryRead") as MobileQcaPlugin["a2aHistoryRead"],
  a2aHistoryWrite: guarded("a2aHistoryWrite") as MobileQcaPlugin["a2aHistoryWrite"],
  notificationState: () => native().notificationState(),
  registerNotifications: () => native().registerNotifications(),
  unregisterNotifications: () => native().unregisterNotifications(),
  addListener: (eventName: "qcaEvent" | "a2aFrame" | "pmHubChanged" | "pmChatUpdated", listenerFunc: (frame: never) => void) =>
    (native().addListener as unknown as (event: string, fn: (frame: never) => void) => Promise<PluginListenerHandle>)(eventName, listenerFunc),
}
