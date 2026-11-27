# Flybots Cross-Platform QCA Design

## Product decision

Flybots becomes one cross-platform product rather than a separate QCA mobile client. The iPhone and iPad experience is QCA-first and works without a running desktop. The desktop application keeps its existing VoxLoom sidecar, local Agents, QCA connections, security boundaries, and release model while adopting the same interface progressively.

The interface follows the approved Grok Bot-style direction: Bots and their conversations are the product, not a separate task-management console. QCA Forward Template, Identity, Session, and Event resources are projected into that experience without exposing administrative terminology in the primary flow.

The first implementation milestone covers a real QCA vertical slice on iPhone and iPad, the shared React interface, the minimal notification relay, and adoption of the shared QCA interface on desktop. Migrating every desktop VoxLoom view to the shared interface is a separate milestone.

## Confirmed scope

The first milestone must support:

- Global and China QCA regions.
- Native PAT entry and storage without exposing the PAT to JavaScript.
- Listing existing Forward Templates as Bots.
- Lightweight Bot creation with name, public purpose, runtime Identity, cloud Environment, model `auto`, and an A2A card compatible with the existing Flybots integration.
- Starting a Forward Session, sending text, receiving live output, viewing execution steps, answering built-in tool confirmations, cancelling a turn, and restoring history.
- Cloud execution after the application is backgrounded or terminated.
- APNs notifications for Session attention events, followed by direct-device reconciliation with QCA.
- One responsive React interface: single-column iPhone, two-column iPad, and three-column desktop.
- Small-scale personal and TestFlight distribution.

The first milestone does not include Android, public App Store distribution, image or file input, schedule editors, full Skills/MCP/Vault administration, arbitrary custom-tool execution, multi-Agent orchestration, or a new Flybots-owned task backend. A Session waiting for an unsupported custom tool must say which client integration is required; the application must not fabricate a result.

## User experience and responsive shell

### Bots are the home surface

The home surface is a list of Bots with their latest conversation preview and current activity. It is not a task dashboard. Recency determines the default order; waiting and running states appear as compact markers in the row. The global plus action creates a Bot; the Bot conversation header starts a new Session. Search is local to the already loaded Bot catalog in the first milestone.

A Bot is identified by region, Template ID, and Identity ID. Display names are not unique identifiers. Removing a local Bot connection does not delete its QCA Template. Creating a Bot produces one Template and opens its first conversation only after the created resource has been read back successfully.

### Conversation is the workspace

The conversation surface contains user messages, Agent messages, collapsible execution steps, tool confirmations, cancellation, and a composer. There is no separate run-details route for ordinary work. A running Session accepts a draft but does not pretend to queue a follow-up: QCA rejects a new turn while one is active, so the interface offers cancel or wait.

The interface derives its visible state from both Session status and event-level stop reasons. `idle` alone never means success. The projections are:

- `running`: the Session is running or rescheduling a recoverable model request.
- `waiting`: the latest actionable event requires a tool confirmation or another supported user action.
- `complete`: the current turn ended normally with `end_turn`.
- `failed`: the current turn ended with an error; the interface includes the available recovery action.
- `cancelled`: the active turn was cancelled and the Session remains reusable.
- `unavailable`: the Session, Identity, or Template cannot currently be accessed; cached content is explicitly marked stale.
- `unknown`: the available events do not establish a safe outcome; the user is asked to refresh rather than shown a guessed result.

### Adaptive navigation

All platforms use the same Bot rows, conversation timeline, composer, status presentation, confirmation component, and design tokens.

- iPhone uses one column. Bots, conversation, and Bot details are separate navigation levels.
- iPad uses Bots plus Chat in two columns. Bot details open in an inspector or modal on demand.
- Desktop uses Bots, Chat, and a persistent Bot inspector when width permits. Narrow desktop windows collapse to the iPad form.

Touch, keyboard, pointer, safe-area, and window-resize behavior are platform adaptations of the same components, not separate product designs.

## Shared application architecture

### Shared React layer

The shared TypeScript/React layer owns:

- Responsive navigation and design tokens.
- Bot, conversation, event, confirmation, and error projections.
- The event reducer and Event-ID deduplication.
- Drafts, selection, and other non-secret view state.
- Pagination and reconciliation workflows.
- A platform-neutral QCA gateway interface.

The gateway interface is divided by responsibility rather than exposed as one unrestricted request function:

- `BotDirectory`: list, read back, and create Bots; list Identities and Environments.
- `ConversationStore`: list and read Sessions; list Event history.
- `ConversationTransport`: create a Session, send a message, confirm or deny a tool, cancel, and open an event stream.
- `CredentialService`: start native credential entry, report credential state, and remove credentials.
- `NotificationRegistration`: register, test, refresh, and remove notification delivery.

Each method accepts typed resource references and validated payloads. The shared layer never accepts a PAT, arbitrary request origin, arbitrary URL, or arbitrary header bag.

### Platform adapters

The iPhone/iPad application uses Capacitor to host the shared React build. A native Swift plugin implements the QCA gateway, Keychain storage, HTTP and SSE transport, APNs registration, and native PAT entry. The plugin permits only the selected official QCA origin and a bounded set of Forward API paths. It attaches authentication internally and emits typed responses and stream events to JavaScript. Web assets, scripts, fonts, and styles are packaged locally; the WebView does not load remote application code.

The desktop application keeps Electron and its main-process IPC boundary. The main process implements the same gateway using the existing QCA and keyring facilities. VoxLoom remains available only through the existing desktop adapters. Mobile contains no VoxLoom source, sidecar, or desktop dependency. Existing desktop QCA connections and any readable A2A history remain available; new Forward Sessions are separate conversations and are never silently merged with or substituted for an existing A2A conversation.

The shared interface communicates with QCA through these adapters, so “direct” means the mobile device itself calls QCA. It does not mean placing a PAT or unrestricted network access in the WebView.

## QCA resource and event model

The local model contains only stable references and reconstructable view data:

- `BotRef`: region, Template ID, Identity ID, display name, and public card summary.
- `ConversationRef`: BotRef plus Session ID.
- `EventCursor`: Session ID plus the last durably applied Event ID.
- `ConversationView`: title, Session state, projected turn outcome, latest preview, and timestamps.
- `Draft`: local unsent text associated with a ConversationRef.

QCA remains authoritative for Templates, Sessions, Events, permissions, and execution. Local caches are never used to decide that remote work completed. Cached content can be displayed while refreshing, but it carries a stale or offline indication until reconciliation succeeds.

### Start and continue a conversation

1. The native adapter creates or reads the selected Bot resources.
2. It creates a Forward Session with the selected Template and Identity and persists the returned Session ID before opening the composer.
3. A user message receives a client-generated idempotency key. A retry after an uncertain network outcome reuses the same body and key.
4. The application reads paginated history before starting SSE. If history has a latest Event ID, the stream resumes with that ID in `Last-Event-ID`; if history is empty, the application establishes the tail stream and immediately performs one more history read to close the startup gap. Live output subscribes to message deltas and tool calls; Beta thinking deltas are not required.
5. The event reducer applies each complete Event once and persists the latest applied cursor. Delta frames are assembled into their parent message rather than treated as independent complete Events; a final buffered Event replaces its projected deltas without duplicating the message.
6. A new turn is sent only after the Session is known to be idle and no required action remains.

### SSE interruption and recovery

The application records every received SSE frame ID. Reconnection uses `Last-Event-ID`. A connection without that header starts at the tail and therefore is never used as a recovery mechanism.

If QCA reports an invalid or unavailable cursor, the application rebuilds from paginated history and then opens a new stream. A Session-not-found response is not treated as an Event-cursor problem. Duplicate Events, late deltas, and reconnects do not create duplicate messages.

### Confirmations and cancellation

Built-in tool confirmation cards submit `allow` or `deny` with the actual pending tool-use ID. The card is disabled while its answer is in flight and reconciled from subsequent Events. Unsupported custom tools remain visibly blocked with a precise explanation.

Cancellation targets the current Session turn. The UI waits for the actual idle/cancelled transition before enabling another message. Archiving and permanent deletion are not first-milestone chat actions.

## Notification architecture

### Minimal relay

The notification relay has no QCA PAT and no conversation content. It performs only:

- Installation registration and APNs-token updates.
- Storage of the per-installation Webhook signing secret and endpoint ID.
- Raw-body signature and timestamp verification.
- Webhook-ID deduplication.
- Routing of an opaque Session attention notification to the installation's APNs token.
- Health and delivery diagnostics that contain no PAT or message body.

On first use, the native application generates a high-entropy installation ID and registration secret, stores them in Keychain, and registers the APNs token with the relay. The relay stores only a hash of the registration secret. Registration and subsequent updates require that secret over TLS.

The native QCA adapter creates a Forward Webhook Endpoint at `/api/v1/forward/webhook/endpoints` with an installation-specific HTTPS callback and the minimum required subscriptions: `session.status_idled` and `session.status_terminated`. The endpoint ID is saved for reuse and cleanup. The signing secret returned at creation is sent to the relay over the authenticated installation channel and is never written to application logs. The application calls the Webhook test API before reporting notifications as connected.

### Notification semantics

Forward Webhooks are currently Beta and provide at-least-once delivery. `session.status_idled` means that the Session became idle; it does not establish business success. The relay therefore sends a neutral notification such as “Agent update — open Flybots to review.” It may include the opaque Session ID and event type so the application can route directly to the conversation. It does not include message text or a claimed result.

Tapping the notification opens the referenced conversation and triggers an immediate QCA read. Launch, foregrounding, and opening a conversation always reconcile independently of Webhooks. A missed notification can delay attention but cannot corrupt the conversation state.

Each installation owns its notification registration in the first milestone. Reinstalls reuse the saved endpoint when possible; endpoint-limit errors produce a setup message rather than silent failure. Signing out removes the Webhook Endpoint and relay registration when online, or records a pending cleanup that is retried on the next authenticated launch.

## Failure handling

Failures preserve user work and state a reason plus an available action:

- `401`: open native reauthentication; do not repeatedly retry with an invalid PAT. Cached content remains visible as stale.
- Identity or Template unavailable: identify the missing resource and offer catalog refresh or another Identity; never silently switch identity.
- Empty Environment or Identity catalog: explain the QCA setup required before Bot creation.
- `409` while a turn is active: refresh Session state and keep the message as a draft; do not create a parallel turn.
- `503 session_materialization_busy`: respect `Retry-After` and retry with the original body and idempotency key.
- Uncertain send result: reconcile or retry with the original idempotency key; never issue a fresh key automatically.
- Invalid SSE cursor: rebuild history and reconnect; do not report that the Session was deleted.
- Notification permission denied: keep QCA execution available and show that notifications are disabled with a route to system settings.
- Relay or APNs failure: show notification health separately from QCA health; cloud execution is unaffected.
- Offline launch: show cached conversations and drafts as offline, with no new remote success claims.

Remote Event and Agent-card text is untrusted data. It is rendered as escaped content with bounded response sizes and pagination. It never becomes application instructions or executable HTML.

## Security requirements

- PATs exist only in native credential entry, native memory required for transport, and Keychain/OS keyring storage. They never enter React state, JavaScript bridge arguments, WebView storage, relay storage, APNs payloads, analytics, or logs.
- Mobile accepts only the official Global or China QCA origins. Redirects are not followed. Desktop keeps all existing IPC, navigation, secure-input, VoxLoom, and remote-server invariants.
- The native bridge exposes typed QCA operations, not a generic authenticated proxy. Request paths, bodies, response sizes, stream lifetimes, and event counts are validated and bounded.
- The relay verifies the raw Webhook body, `Webhook-ID`, timestamp tolerance, and `v1` signature before processing. Signing secrets are encrypted at rest. Registration secrets are stored only as hashes.
- Notification and error logs contain installation/resource identifiers only where operationally necessary, never credentials or message bodies.
- All application frontend dependencies and assets needed at runtime are packaged locally. No CDN font, script, style, or remote application bundle is required.

## Verification and acceptance

### Shared and adapter tests

- Bot and turn-state projection, including the fact that idle can mean complete, waiting, failure, or cancellation.
- Pagination, Event-ID deduplication, delta assembly, cursor recovery, and idempotent send retries.
- Responsive navigation at phone, tablet, desktop, and narrow-desktop widths.
- Real captured QCA response shapes as contract fixtures; hand-written idealized fixtures alone do not establish compatibility.
- Native bridge tests for endpoint allowlisting, typed methods, secret isolation, bounded responses, and stream cancellation.
- Desktop regression tests for existing IPC and non-QCA functionality.

### Relay tests

- Valid and invalid signatures, raw-body handling, timestamp tolerance, duplicate Webhook IDs, out-of-order notifications, APNs-token rotation, and cleanup.
- Notification loss followed by launch/foreground reconciliation.
- Proof that PATs and conversation bodies are absent from relay records, APNs payloads, and logs.

### Real QCA acceptance

An opt-in test account uses only scratch Templates, Identities, Environments, and Sessions. It covers:

1. Native PAT setup in both supported regions where test access is available.
2. Existing-Bot discovery and lightweight Bot creation with read-back verification.
3. A real Session with streamed output and history restoration after application restart.
4. A real pending built-in tool confirmation with allow and deny paths, plus cancellation and reuse of the Session.
5. Active-turn `409`, SSE interruption, cursor expiry, offline recovery, and an uncertain send retried with the same idempotency key.
6. Background or terminated-app execution producing a verified Webhook and APNs notification on a physical iPhone, then direct opening and reconciliation of the correct Session.
7. iPad two-column behavior and desktop three-column adoption of the same QCA components.

A passing mock suite does not substitute for the real QCA and physical-device checks. Any check that cannot be completed is reported explicitly with its reason; the corresponding capability is not called verified.

## Delivery milestones

### M1: QCA mobile vertical slice and shared shell

Deliver the shared React components and projections, the native iOS/iPadOS QCA bridge, real QCA Bot and Session workflows, the notification relay, TestFlight packaging, and desktop QCA adoption of the shared interface. The first implementation plan is limited to this milestone.

### M2: Desktop VoxLoom interface migration

Move the remaining desktop VoxLoom chat and Bot-management surfaces to the same components, preserve existing capabilities, and retire the superseded renderer only after parity and acceptance. This milestone receives its own implementation plan.

### M3: Expanded collaboration and input

Evaluate Flybots/VoxLoom collaboration, files and images, schedules, multi-Agent views, and additional platforms after the first two milestones. None is implicitly included in M1.

## Protocol references

- [Forward Mode overview](https://docs.qoder.com/cloud-agents/api/forward/overview)
- [Forward Session events](https://docs.qoder.com/cloud-agents/api/forward/sessions/send-events)
- [Forward Session event streaming and Last-Event-ID recovery](https://docs.qoder.com/cloud-agents/api/forward/sessions/stream-events)
- [Forward Webhook overview](https://docs.qoder.com/cloud-agents/api/webhooks/overview)
- [Forward Webhook verification and idempotency](https://docs.qoder.com/cloud-agents/api/webhooks/receive)
- [A2A integration boundaries](https://docs.qoder.com/cloud-agents/a2a-integration)
