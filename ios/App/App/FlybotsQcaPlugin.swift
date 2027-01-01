// The Capacitor bridge for the shared QCA workspace (Task 5). Every method is
// typed: resource references and validated payloads only. A call carrying a
// PAT, an origin, a URL or a header bag is refused outright — the JS side also
// whitelists keys (src/mobile/plugin.ts), so this is defense in depth.
//
// The PAT is entered in SecureTokenView (SwiftUI), stored by KeychainStore and
// attached by QcaTransport; it never crosses this bridge. Normalized session
// events are emitted on the "qcaEvent" channel.
import Foundation
import UIKit
import SwiftUI
import AVFoundation
import Capacitor

@objc(FlybotsQcaPlugin)
@MainActor
public class FlybotsQcaPlugin: CAPPlugin, CAPBridgedPlugin {
    nonisolated public let identifier = "FlybotsQca"
    nonisolated public let jsName = "FlybotsQca"
    nonisolated public var pluginMethods: [CAPPluginMethod] {
        [
            CAPPluginMethod(name: "credentialState", returnType: CAPPluginReturnPromise),
            CAPPluginMethod(name: "connect", returnType: CAPPluginReturnPromise),
            CAPPluginMethod(name: "disconnect", returnType: CAPPluginReturnPromise),
            CAPPluginMethod(name: "catalog", returnType: CAPPluginReturnPromise),
            CAPPluginMethod(name: "createBot", returnType: CAPPluginReturnPromise),
            CAPPluginMethod(name: "sessions", returnType: CAPPluginReturnPromise),
            CAPPluginMethod(name: "session", returnType: CAPPluginReturnPromise),
            CAPPluginMethod(name: "history", returnType: CAPPluginReturnPromise),
            CAPPluginMethod(name: "sessionModels", returnType: CAPPluginReturnPromise),
            CAPPluginMethod(name: "createSession", returnType: CAPPluginReturnPromise),
            CAPPluginMethod(name: "updateSessionModel", returnType: CAPPluginReturnPromise),
            CAPPluginMethod(name: "send", returnType: CAPPluginReturnPromise),
            CAPPluginMethod(name: "pickAttachment", returnType: CAPPluginReturnPromise),
            CAPPluginMethod(name: "removeAttachment", returnType: CAPPluginReturnPromise),
            CAPPluginMethod(name: "confirm", returnType: CAPPluginReturnPromise),
            CAPPluginMethod(name: "cancel", returnType: CAPPluginReturnPromise),
            CAPPluginMethod(name: "attach", returnType: CAPPluginReturnPromise),
            CAPPluginMethod(name: "detach", returnType: CAPPluginReturnPromise),
            CAPPluginMethod(name: "notificationState", returnType: CAPPluginReturnPromise),
            CAPPluginMethod(name: "registerNotifications", returnType: CAPPluginReturnPromise),
            CAPPluginMethod(name: "unregisterNotifications", returnType: CAPPluginReturnPromise),
            CAPPluginMethod(name: "accountState", returnType: CAPPluginReturnPromise),
            CAPPluginMethod(name: "accountSignIn", returnType: CAPPluginReturnPromise),
            CAPPluginMethod(name: "accountSignOut", returnType: CAPPluginReturnPromise),
            CAPPluginMethod(name: "copyText", returnType: CAPPluginReturnPromise),
            CAPPluginMethod(name: "a2aBots", returnType: CAPPluginReturnPromise),
            CAPPluginMethod(name: "pmLinks", returnType: CAPPluginReturnPromise),
            CAPPluginMethod(name: "pmChat", returnType: CAPPluginReturnPromise),
            CAPPluginMethod(name: "a2aScan", returnType: CAPPluginReturnPromise),
            CAPPluginMethod(name: "a2aPaste", returnType: CAPPluginReturnPromise),
            CAPPluginMethod(name: "a2aFinishImport", returnType: CAPPluginReturnPromise),
            CAPPluginMethod(name: "a2aRemove", returnType: CAPPluginReturnPromise),
            CAPPluginMethod(name: "a2aPickFiles", returnType: CAPPluginReturnPromise),
            CAPPluginMethod(name: "a2aReadFiles", returnType: CAPPluginReturnPromise),
            CAPPluginMethod(name: "a2aArtifact", returnType: CAPPluginReturnPromise),
            CAPPluginMethod(name: "a2aShowFile", returnType: CAPPluginReturnPromise),
            CAPPluginMethod(name: "a2aRequest", returnType: CAPPluginReturnPromise),
            CAPPluginMethod(name: "a2aStream", returnType: CAPPluginReturnPromise),
            CAPPluginMethod(name: "a2aCancelStream", returnType: CAPPluginReturnPromise),
            CAPPluginMethod(name: "a2aHistoryRead", returnType: CAPPluginReturnPromise),
            CAPPluginMethod(name: "a2aHistoryWrite", returnType: CAPPluginReturnPromise),
        ]
    }

    private let service = QcaService()
    private let attachmentPicker = QcaAttachmentPicker()
    private let a2aStore = A2aStore()
    private let a2aFiles = A2aFiles()
    private let a2aHistory = A2aHistoryStore()
    private lazy var a2aImport = A2aImportService(store: a2aStore)
    private lazy var account = AccountSession(keys: KeychainStore.shared, deviceName: UIDevice.current.name)
    private lazy var a2aTransport = A2aTransport(store: a2aStore, account: account)

    func installImagePreviews(_ previews: QcaImagePreviews) { service.imagePreviews = previews }

    // CAPPlugin.load() is a nonisolated ObjC hook (called on the main thread by
    // the bridge); keep the override nonisolated and hop to the main actor.
    public override nonisolated func load() {
        CAPLog.print("FlybotsQca plugin loaded")
        // Posted under both the scene and the application lifecycle. Live streams are reopened at once on return.
        NotificationCenter.default.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main) { [weak self] _ in
            Task { @MainActor in self?.service.resumeStreams() }
        }
        NotificationCenter.default.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { _ in
            MainActor.assumeIsolated { PMStore.suspend() }
        }
        NotificationCenter.default.addObserver(forName: PMHubStore.didChangeNotification, object: nil, queue: .main) { [weak self] _ in
            Task { @MainActor in
                let hub = PMHubStore.shared
                self?.notifyListeners("pmHubChanged", data: [
                    "loggedIn": hub.loggedIn,
                    "username": hub.username,
                    "count": hub.pms.count,
                ])
            }
        }
        NotificationCenter.default.addObserver(forName: PMHubStore.didChatChangeNotification, object: nil, queue: .main) { [weak self] note in
            guard let contactId = note.userInfo?["contactId"] as? String else { return }
            Task { @MainActor in
                guard let self else { return }
                let linkContacts: [PMObject] = PMStore.hasBook
                    ? ((try? self.pmStore().book.contacts.map { $0.chatView(at: PMIdentity.now) }) ?? [])
                    : []
                let payload = PMHubStore.shared.snapshotPayload(for: contactId, existingContacts: linkContacts)
                self.notifyListeners("pmChatUpdated", data: payload)
            }
        }
        Task { @MainActor in
            _ = PMHubStore.shared
            self.service.onEvent = { [weak self] sessionId, event in
                self?.notifyListeners("qcaEvent", data: ["sessionId": sessionId, "event": event])
            }
            // a2aFrame payloads arrive on the transport's delegate queue; the
            // main queue preserves their order (chunk, chunk, ..., end|fail).
            self.a2aTransport.onFrame = { [weak self] frame in
                DispatchQueue.main.async {
                    MainActor.assumeIsolated { self?.notifyListeners("a2aFrame", data: frame) }
                }
            }
        }
    }

    // MARK: typed-call guards (pure validators; each method rejects exactly once)

    private static let forbiddenKeys: Set<String> = [
        "pat", "token", "authorization", "origin", "url", "baseurl", "endpoint", "headers", "header", "cookie",
        "password", "secret", "server", "key", "pin", "agenturl",
    ]

    /// Refuses any call smuggling credential/transport fields; rejects once when false.
    private func guardTyped(_ call: CAPPluginCall) -> Bool {
        for key in call.options.keys {
            if let name = key as? String, Self.forbiddenKeys.contains(name.lowercased()) {
                call.reject("The Flybots bridge accepts typed references only, never credentials or URLs.", "invalid_request")
                return false
            }
        }
        return true
    }

    private func sessionIdOf(_ call: CAPPluginCall) -> String? {
        guard let value = call.getString("sessionId"), QcaIds.isSessionId(value) else { return nil }
        return value
    }

    private func submissionOf(_ call: CAPPluginCall) -> String? {
        guard let value = call.getString("submission"), !value.isEmpty, value.count <= 200 else { return nil }
        return value
    }

    /// Runs one async operation and maps its failure to an actionable rejection.
    private func run(_ call: CAPPluginCall, _ work: @escaping @MainActor () async throws -> [String: Any]) {
        Task { @MainActor in
            do {
                call.resolve(try await work())
            } catch let failure as QcaFailure {
                call.reject(failure.message, failure.code)
            } catch let failure as KeychainStore.KeychainFailure {
                call.reject(failure.message, "unavailable")
            } catch {
                call.reject(error.localizedDescription, "unavailable")
            }
        }
    }

    // MARK: credentials

    @objc func credentialState(_ call: CAPPluginCall) {
        guard guardTyped(call) else { return }
        guard let region = QcaRegion.parse(call.getString("region")) else {
            call.reject("Choose an official Qoder region (global or cn).", "invalid_request")
            return
        }
        run(call) { self.service.credentialState(region) }
    }

    @objc func connect(_ call: CAPPluginCall) {
        guard guardTyped(call) else { return }
        guard let region = QcaRegion.parse(call.getString("region")) else {
            call.reject("Choose an official Qoder region (global or cn).", "invalid_request")
            return
        }
        Task { @MainActor in
            guard let presenter = self.bridge?.viewController else {
                call.reject("The secure token sheet needs the app's view controller. Reopen the workspace and retry.", "unavailable")
                return
            }
            guard presenter.presentedViewController == nil else {
                call.reject("Another sheet is already open. Close it, then connect your Qoder account again.", "unavailable")
                return
            }
            enum Outcome { case finished(Bool), presentationFailed }
            let outcome: Outcome = await withCheckedContinuation { (continuation: CheckedContinuation<Outcome, Never>) in
                let view = SecureTokenView(
                    region: region,
                    onSubmit: { pat in try await self.service.validateAndStore(region, pat: pat) },
                    onFinish: { didSave in
                        presenter.dismiss(animated: true) { continuation.resume(returning: .finished(didSave)) }
                    }
                )
                let host = UIHostingController(rootView: view)
                host.modalPresentationStyle = .formSheet
                host.isModalInPresentation = true // Cancel/Connect are the only ways out; a swipe cannot leak the continuation
                presenter.present(host, animated: true)
                // UIKit refuses a presentation it cannot perform (and only logs a
                // warning); the continuation must never wait for a sheet that
                // never appeared.
                if host.presentingViewController == nil {
                    continuation.resume(returning: .presentationFailed)
                }
            }
            switch outcome {
            case .presentationFailed:
                call.reject("The secure token sheet could not be opened. Reopen the workspace and retry.", "unavailable")
            case .finished(let saved):
                var state = self.service.credentialState(region)
                if !saved && (state["state"] as? String) == "missing" {
                    state["detail"] = "Connection cancelled. Connect your Qoder account to use Qoder assistants."
                }
                call.resolve(state)
            }
        }
    }

    @objc func disconnect(_ call: CAPPluginCall) {
        guard guardTyped(call) else { return }
        guard let region = QcaRegion.parse(call.getString("region")) else {
            call.reject("Choose an official Qoder region (global or cn).", "invalid_request")
            return
        }
        run(call) { self.service.disconnect(region) }
    }

    // MARK: pasteboard

    // MARK: - MessageCopy (pure)
    enum MessageCopy {
        static let limit = 200_000

        static func validated(_ raw: String?) -> String? {
            guard let text = raw, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, text.count <= limit else { return nil }
            return text
        }
    }
    // MARK: - End MessageCopy

    @objc func copyText(_ call: CAPPluginCall) {
        guard guardTyped(call) else { return }
        guard let text = MessageCopy.validated(call.getString("text")) else {
            call.reject("There is no message text to copy.", "invalid_request")
            return
        }
        UIPasteboard.general.string = text
        UINotificationFeedbackGenerator().notificationOccurred(.success)
        call.resolve()
    }

    // MARK: bots

    @objc func catalog(_ call: CAPPluginCall) {
        guard guardTyped(call) else { return }
        var requested: QcaRegion?
        if let raw = call.getString("region") {
            guard let region = QcaRegion.parse(raw) else {
                call.reject("Choose an official Qoder region (global or cn).", "invalid_request")
                return
            }
            requested = region
        }
        run(call) { try await self.service.catalog(requested) }
    }

    @objc func createBot(_ call: CAPPluginCall) {
        guard guardTyped(call) else { return }
        guard let region = QcaRegion.parse(call.getString("region")),
              let name = call.getString("name"), !name.isEmpty,
              let purpose = call.getString("purpose"),
              let identityId = call.getString("identityId"), !identityId.isEmpty,
              let environmentId = call.getString("environmentId"), !environmentId.isEmpty,
              let submission = submissionOf(call) else {
            call.reject("A bot needs a region, name, purpose, identity, environment and submission key.", "invalid_request")
            return
        }
        run(call) {
            try await self.service.createBot(region: region, name: String(name.prefix(80)), purpose: purpose,
                                             identityId: identityId, environmentId: environmentId, submission: submission)
        }
    }

    // MARK: sessions

    @objc func sessions(_ call: CAPPluginCall) {
        guard guardTyped(call) else { return }
        guard let botId = call.getString("botId"), QcaIds.isBotId(botId) else {
            call.reject("Invalid Qoder bot id.", "invalid_request")
            return
        }
        run(call) { ["sessions": try await self.service.sessions(botId: botId)] }
    }

    @objc func session(_ call: CAPPluginCall) {
        guard guardTyped(call) else { return }
        guard let sessionId = sessionIdOf(call) else {
            call.reject("Invalid Qoder session id.", "invalid_request")
            return
        }
        run(call) { try await self.service.session(sessionId) }
    }

    @objc func history(_ call: CAPPluginCall) {
        guard guardTyped(call) else { return }
        guard let sessionId = sessionIdOf(call) else {
            call.reject("Invalid Qoder session id.", "invalid_request")
            return
        }
        let after = call.getString("after")
        if let after, !QcaIds.isEventId(after) {
            call.reject("Invalid Qoder session checkpoint.", "invalid_request")
            return
        }
        run(call) { try await self.service.history(sessionId, after: after) }
    }

    @objc func sessionModels(_ call: CAPPluginCall) {
        guard guardTyped(call) else { return }
        guard let botId = call.getString("botId"), QcaIds.isBotId(botId) else {
            call.reject("To load models, select a bot in the workspace.", "invalid_request")
            return
        }
        run(call) { try await self.service.sessionModels(botId: botId) }
    }

    @objc func createSession(_ call: CAPPluginCall) {
        guard guardTyped(call) else { return }
        guard let botId = call.getString("botId"), QcaIds.isBotId(botId),
              let submission = submissionOf(call) else {
            call.reject("A new session needs a valid bot id and a submission key.", "invalid_request")
            return
        }
        let title = call.getString("title")
        let model = call.getString("model")
        let effort = call.getString("effort")
        guard call.options["model"] == nil || model.map(QcaSessionModel.isModelId) == true,
              call.options["effort"] == nil || (model != nil && effort.map({ QcaSessionModel.efforts.contains($0) }) == true) else {
            call.reject("Choose a valid Qoder model and supported reasoning effort.", "invalid_request")
            return
        }
        let modelOverride = model.map { QcaSessionModel(id: $0, effort: effort) }
        run(call) { try await self.service.createSession(botId: botId, title: title, submission: submission, modelOverride: modelOverride) }
    }

    @objc func updateSessionModel(_ call: CAPPluginCall) {
        guard guardTyped(call) else { return }
        guard let sessionId = sessionIdOf(call), let submission = submissionOf(call) else {
            call.reject("Changing a model needs a valid session id and a submission key.", "invalid_request")
            return
        }
        let model = call.getString("model")
        let effort = call.getString("effort")
        let inherits = call.options["model"] is NSNull
        guard inherits || model.map(QcaSessionModel.isModelId) == true,
              call.options["effort"] == nil || (!inherits && effort.map({ QcaSessionModel.efforts.contains($0) }) == true) else {
            call.reject("Choose a valid Qoder model and supported reasoning effort, or use the bot default.", "invalid_request")
            return
        }
        let modelOverride = model.map { QcaSessionModel(id: $0, effort: effort) }
        run(call) { try await self.service.updateSessionModel(sessionId, submission: submission, modelOverride: modelOverride) }
    }

    @objc nonisolated func pickAttachment(_ call: CAPPluginCall) {
        Task { @MainActor in
            guard self.guardTyped(call) else { return }
            guard let sessionId = self.sessionIdOf(call), let presenter = self.bridge?.viewController else {
                call.reject("Open a Qoder conversation before choosing a file.", "invalid_request")
                return
            }
            do {
                let source = call.getString("source") ?? "files"
                guard source == "photos" || source == "files" else {
                    call.reject("Choose Photos or Files.", "invalid_request")
                    return
                }
                try self.attachmentPicker.present(from: presenter, photos: source == "photos") { result in
                    self.run(call) {
                        guard let selection = try result.get() else { return ["attachment": NSNull()] }
                        let prepared = try await QcaSVGRasterizer.prepare(selection, in: presenter.viewIfLoaded?.window)
                        return ["attachment": try self.service.stageAttachment(sessionId, selection: prepared)]
                    }
                }
            } catch let failure as QcaFailure {
                call.reject(failure.message, failure.code)
            } catch {
                call.reject("The file picker could not open. Return to the conversation and try again.", "unavailable")
            }
        }
    }

    @objc nonisolated func removeAttachment(_ call: CAPPluginCall) {
        Task { @MainActor in
            guard self.guardTyped(call) else { return }
            guard let sessionId = self.sessionIdOf(call), let id = call.getString("attachmentId"), QcaAttachment.isHandle(id) else {
                call.reject("A file selection needs a valid conversation and attachment.", "invalid_request")
                return
            }
            self.service.removeAttachment(sessionId, attachmentId: id)
            call.resolve()
        }
    }

    @objc func send(_ call: CAPPluginCall) {
        guard guardTyped(call) else { return }
        guard let sessionId = sessionIdOf(call),
              let text = call.getString("text"),
              let submission = submissionOf(call) else {
            call.reject("A send needs a session, message content and submission key.", "invalid_request")
            return
        }
        let ids = call.getArray("attachmentIds") as? [String]
        let attachmentIds = ids ?? []
        guard (call.options["attachmentIds"] == nil || ids != nil), attachmentIds.count <= QcaAttachment.maxPerDraft,
              Set(attachmentIds).count == attachmentIds.count, attachmentIds.allSatisfy(QcaAttachment.isHandle),
              !text.isEmpty || !attachmentIds.isEmpty else {
            call.reject("Enter a message or choose up to four files before sending.", "invalid_request")
            return
        }
        run(call) { try await self.service.send(sessionId, text: text, submission: submission, attachmentIds: attachmentIds) }
    }

    @objc func confirm(_ call: CAPPluginCall) {
        guard guardTyped(call) else { return }
        guard let sessionId = sessionIdOf(call),
              let toolUseId = call.getString("toolUseId"), !toolUseId.isEmpty,
              let decision = call.getString("decision"), decision == "allow" || decision == "deny",
              let submission = submissionOf(call) else {
            call.reject("A confirmation needs a session id, tool-use id, an allow/deny decision and a submission key.", "invalid_request")
            return
        }
        run(call) { try await self.service.confirm(sessionId, toolUseId: toolUseId, decision: decision, submission: submission) }
    }

    @objc func cancel(_ call: CAPPluginCall) {
        guard guardTyped(call) else { return }
        guard let sessionId = sessionIdOf(call), let submission = submissionOf(call) else {
            call.reject("A cancel needs a session id and a submission key.", "invalid_request")
            return
        }
        run(call) { try await self.service.cancel(sessionId, submission: submission) }
    }

    // MARK: streams

    @objc func attach(_ call: CAPPluginCall) {
        guard guardTyped(call) else { return }
        guard let sessionId = sessionIdOf(call) else {
            call.reject("Invalid Qoder session id.", "invalid_request")
            return
        }
        let after = call.getString("after")
        if let after, !QcaIds.isEventId(after) {
            call.reject("Invalid Qoder session checkpoint.", "invalid_request")
            return
        }
        do {
            try service.attach(sessionId, after: after)
            call.resolve()
        } catch let failure as QcaFailure {
            call.reject(failure.message, failure.code)
        } catch {
            call.reject(error.localizedDescription, "unavailable")
        }
    }

    @objc func detach(_ call: CAPPluginCall) {
        guard guardTyped(call) else { return }
        guard let sessionId = sessionIdOf(call) else {
            call.reject("Invalid Qoder session id.", "invalid_request")
            return
        }
        service.detach(sessionId)
        call.resolve()
    }

    // MARK: notifications

    @objc func notificationState(_ call: CAPPluginCall) {
        guard guardTyped(call) else { return }
        run(call) { await NotificationCoordinator.shared.notificationState() }
    }

    @objc func registerNotifications(_ call: CAPPluginCall) {
        guard guardTyped(call) else { return }
        run(call) { await NotificationCoordinator.shared.register() }
    }

    @objc func unregisterNotifications(_ call: CAPPluginCall) {
        guard guardTyped(call) else { return }
        run(call) { await NotificationCoordinator.shared.unregister() }
    }

    // MARK: Flybots account
    // The sign-in code, or address, username and password, is entered in AccountSignInView. The
    // page learns the server's name, the username and whether it still counts;
    // it then calls the Agent API through a2aRequest / a2aStream as "account".

    @objc func accountState(_ call: CAPPluginCall) {
        guard guardTyped(call) else { return }
        run(call) { self.account.view }
    }

    @objc func accountSignIn(_ call: CAPPluginCall) {
        guard guardTyped(call) else { return }
        Task { @MainActor in
            guard let presenter = self.bridge?.viewController, presenter.presentedViewController == nil else {
                call.reject("Another sheet is already open. Close it, then sign in again.", "unavailable")
                return
            }
            let known = self.account.record
            weak var sheet: UIViewController?
            let shown: Bool = await withCheckedContinuation { (continuation: CheckedContinuation<Bool, Never>) in
                let view = AccountSignInView(
                    address: known?.origin ?? "", username: known?.username ?? "",
                    onSubmit: { address, username, password in
                        try await self.account.signIn(address: address, username: username, password: password)
                        self.a2aTransport.cancelStreams(botId: AccountSession.botId)
                    },
                    onCode: { code in
                        try await self.account.signIn(code: code)
                        self.a2aTransport.cancelStreams(botId: AccountSession.botId)
                    },
                    onScan: {
                        guard let sheet else { return nil }
                        guard await Self.cameraAllowed() else {
                            throw QcaFailure(code: "camera_denied", message: "Camera access is off. Enable it for Flybots in Settings, or type the code instead.", status: 0)
                        }
                        return await Self.scan(from: sheet, hint: "Point the camera at the sign-in code on your computer.")
                    },
                    onFinish: { presenter.dismiss(animated: true) { continuation.resume(returning: true) } }
                )
                let host = UIHostingController(rootView: view)
                sheet = host
                host.modalPresentationStyle = .formSheet
                host.isModalInPresentation = true // Cancel and Sign in are the only ways out, as in the Qoder sheet
                presenter.present(host, animated: true)
                if host.presentingViewController == nil { continuation.resume(returning: false) }
            }
            guard shown else {
                call.reject("The sign-in sheet could not be opened. Reopen the workspace and retry.", "unavailable")
                return
            }
            call.resolve(self.account.view)
        }
    }

    @objc func accountSignOut(_ call: CAPPluginCall) {
        guard guardTyped(call) else { return }
        run(call) {
            self.a2aTransport.cancelStreams(botId: AccountSession.botId)
            try await self.account.signOut()
            return self.account.view
        }
    }

    // MARK: A2A agents (Task 2)
    // The key and certificate pin are attached natively (A2aTransport); these
    // calls carry typed references and request bodies only. SSE frames arrive
    // on the "a2aFrame" channel, routed by streamId.

    @objc func a2aBots(_ call: CAPPluginCall) {
        guard guardTyped(call) else { return }
        run(call) { ["bots": self.a2aStore.all().map { A2aStore.view($0) }] }
    }

    private static func cameraAllowed() async -> Bool {
        switch AVCaptureDevice.authorizationStatus(for: .video) {
        case .authorized: return true
        case .notDetermined: return await AVCaptureDevice.requestAccess(for: .video)
        default: return false
        }
    }

    /// One QR code from the camera over `presenter`; nil when the person cancelled or the camera did not start.
    private static func scan(from presenter: UIViewController, hint: String) async -> String? {
        await withCheckedContinuation { (continuation: CheckedContinuation<String?, Never>) in
            let scanner = A2aScannerViewController()
            scanner.hintText = hint
            scanner.onResult = { text in
                presenter.dismiss(animated: true) { continuation.resume(returning: text) }
            }
            scanner.modalPresentationStyle = .fullScreen
            presenter.present(scanner, animated: true)
            // UIKit refuses a presentation it cannot perform (and only logs
            // a warning); never wait for a scanner that never appeared.
            if scanner.presentingViewController == nil {
                continuation.resume(returning: nil)
            }
        }
    }

    private func pmStore() throws -> PMStore {
        guard let store = try? PMStore.shared() else {
            throw QcaFailure(code: "unavailable", message: "Unlock your phone and try opening Agent links again.", status: 0)
        }
        return store
    }

    // Only selected contact handles cross the native pairing and network sheet.
    @objc func pmLinks(_ call: CAPPluginCall) {
        guard guardTyped(call) else { return }
        guard call.options.keys.isEmpty else {
            call.reject("Open Agent links without parameters.", "invalid_request")
            return
        }
        run(call) { try await self.presentPMLinks() }
    }

    private func presentPMLinks() async throws -> PMObject {
        guard let host = bridge?.viewController, host.presentedViewController == nil else {
            throw QcaFailure(code: "unavailable", message: "Close the current sheet and try again.", status: 0)
        }
        let store = try pmStore()
        store.stop()
        return try await withCheckedThrowingContinuation { continuation in
            let view = PMLinksView(store: store, scan: { [weak host] in
                guard let sheet = host?.presentedViewController, sheet.presentedViewController == nil,
                      await Self.cameraAllowed() else { return nil }
                return await Self.scan(from: sheet, hint: "Scan the Agent invitation from the owner.")
            }, onFinish: { id in
                host.dismiss(animated: true) {
                    continuation.resume(returning: id.map { ["contactId": $0] } ?? [:])
                }
            })
            let sheet = UIHostingController(rootView: view)
            sheet.isModalInPresentation = true
            host.present(sheet, animated: true)
            if sheet.presentingViewController == nil {
                continuation.resume(throwing: QcaFailure(code: "unavailable", message: "Reopen the workspace and try Agent links again.", status: 0))
            }
        }
    }

    @objc func pmChat(_ call: CAPPluginCall) {
        guard guardTyped(call) else { return }
        guard let fields = call.options as? [String: String], let command = try? PMChatCommand(fields) else {
            call.reject("Select a PM and check the conversation request.", "invalid_request")
            return
        }
        run(call) {
            guard UIApplication.shared.applicationState != .background else {
                throw QcaFailure(code: "unavailable", message: "Return to Flybots to refresh this conversation.", status: 0)
            }
            if let id = command.contactId, id.hasPrefix("hub:") {
                let linkContacts: [PMObject] = PMStore.hasBook
                    ? ((try? self.pmStore().book.contacts.map { $0.chatView(at: PMIdentity.now) }) ?? [])
                    : []
                return await PMHubStore.shared.handleChat(command, existingContacts: linkContacts)
            }
            if !PMStore.hasBook {
                if case .list = command.action {
                    return ["contacts": PMHubStore.shared.pmContacts()]
                }
            }
            let store = try self.pmStore()
            do {
                // A native sheet may be changing relay bindings. Do not race its refresh.
                if self.bridge?.viewController?.presentedViewController != nil {
                    switch command.action {
                    case .refresh: return try store.book.chatView(command.contactId)
                    case .send, .cancel:
                        throw QcaFailure(code: "unavailable", message: "Close the current sheet and try again.", status: 0)
                    default: break
                    }
                }
                return try await store.chat(command)
            } catch is PMError {
                throw QcaFailure(code: "invalid_request", message: store.notice.isEmpty
                    ? "Refresh this PM and check that the owner has granted access." : store.notice, status: 0)
            }
        }
    }

    private func importAgent(_ text: String) throws -> [String: Any] {
        if PMCard.isInvitation(text) {
            let store = try pmStore()
            guard let id = store.importInvitation(text) else {
                throw QcaFailure(code: "invalid_request", message: store.notice, status: 0)
            }
            return ["pmOpened": true, "contactId": id]
        }
        return try a2aImport.importConnection(text)
    }

    @objc func a2aScan(_ call: CAPPluginCall) {
        guard guardTyped(call) else { return }
        Task { @MainActor in
            guard let presenter = self.bridge?.viewController else {
                call.reject("The QR scanner needs the app's view controller. Reopen the workspace and retry.", "unavailable")
                return
            }
            guard presenter.presentedViewController == nil else {
                call.reject("Another sheet is already open. Close it, then scan again.", "unavailable")
                return
            }
            guard await Self.cameraAllowed() else {
                call.reject("Camera access is off. Enable it for Flybots in Settings, or use Paste connection instead.", "camera_denied")
                return
            }
            guard let text = await Self.scan(from: presenter, hint: "Point the camera at the Agent's connection QR.") else {
                call.reject("The QR scan did not finish. Scan again, or use Paste connection.", "cancelled")
                return
            }
            do {
                call.resolve(try self.importAgent(text))
            } catch let failure as QcaFailure {
                call.reject(failure.message, failure.code)
            } catch let failure as KeychainStore.KeychainFailure {
                call.reject(failure.message, "unavailable")
            } catch {
                call.reject(error.localizedDescription, "unavailable")
            }
        }
    }

    @objc func a2aPaste(_ call: CAPPluginCall) {
        guard guardTyped(call) else { return }
        run(call) { try self.importAgent(self.a2aImport.paste()) }
    }

    @objc func a2aFinishImport(_ call: CAPPluginCall) {
        guard guardTyped(call) else { return }
        guard let id = call.getString("pendingId"), let accept = call.getBool("accept") else {
            call.reject("The A2A verification is missing. Scan the connection again.", "invalid_request")
            return
        }
        run(call) {
            try self.a2aImport.finish(id, accept: accept)
            return [:]
        }
    }

    @objc func a2aRemove(_ call: CAPPluginCall) {
        guard guardTyped(call) else { return }
        guard let botId = call.getString("botId") else {
            call.reject("Invalid A2A agent id.", "invalid_request")
            return
        }
        run(call) {
            try self.a2aImport.remove(botId)
            self.a2aTransport.cancelStreams(botId: botId)
            await self.a2aFiles.remove(botId)
            self.a2aHistory.remove(botId)
            return [:]
        }
    }

    private func fileBot(_ call: CAPPluginCall) throws -> String {
        guard let id = call.getString("botId"), A2aConnection.isBotId(id), a2aStore.record(id) != nil else {
            throw QcaAttachment.failure("This agent is missing. Import its connection again.")
        }
        return id
    }

    @objc func a2aPickFiles(_ call: CAPPluginCall) {
        guard guardTyped(call) else { return }
        run(call) {
            let id = try self.fileBot(call)
            let urls = try await self.a2aFiles.pick(self.bridge?.viewController)
            let files = try await Task.detached(priority: .userInitiated) { try A2aFiles.prepare(id, urls) }.value
            _ = try self.fileBot(call)
            return ["files": self.a2aFiles.stage(files)]
        }
    }

    @objc func a2aReadFiles(_ call: CAPPluginCall) {
        guard guardTyped(call) else { return }
        run(call) {
            guard let handles = call.getArray("handles", String.self) else { throw QcaAttachment.failure("Select the files again.") }
            return ["files": try self.a2aFiles.read(self.fileBot(call), handles, release: call.getBool("release") == true)]
        }
    }

    @objc func a2aArtifact(_ call: CAPPluginCall) {
        guard guardTyped(call) else { return }
        run(call) {
            try await self.a2aFiles.cache.access(bot: self.fileBot(call), run: call.getString("runId") ?? "",
                revision: call.getString("revisionId") ?? "", content: call.getString("contentBase64"))
        }
    }

    @objc func a2aShowFile(_ call: CAPPluginCall) {
        guard guardTyped(call) else { return }
        run(call) {
            // The account's files come over its own API and are not cached here.
            if self.account.record == nil || call.getString("botId") != AccountSession.botId { _ = try self.fileBot(call) }
            try self.a2aFiles.show(self.bridge?.viewController, name: call.getString("name") ?? "",
                action: call.getString("action") ?? "", content: call.getString("contentBase64") ?? "")
            return [:]
        }
    }

    @objc func a2aRequest(_ call: CAPPluginCall) {
        guard guardTyped(call) else { return }
        guard let botId = call.getString("botId"), let path = call.getString("path"), let method = call.getString("method") else {
            call.reject("An A2A request needs a bot id, a path and a method.", "invalid_request")
            return
        }
        let body = call.getString("body")
        let contentType = call.getString("contentType")
        run(call) { try await self.a2aTransport.request(botId: botId, path: path, method: method, body: body, contentType: contentType) }
    }

    @objc func a2aStream(_ call: CAPPluginCall) {
        guard guardTyped(call) else { return }
        guard let botId = call.getString("botId"), let path = call.getString("path"),
              let method = call.getString("method"), let streamId = call.getString("streamId") else {
            call.reject("An A2A stream needs a bot id, a path, a method and a stream id.", "invalid_request")
            return
        }
        let body = call.getString("body")
        let contentType = call.getString("contentType")
        let lastEventId = call.getString("lastEventId")
        run(call) {
            do {
                try await self.a2aTransport.stream(botId: botId, path: path, method: method, body: body, contentType: contentType, streamId: streamId,
                                                   lastEventId: lastEventId)
            } catch let failure as KeychainStore.KeychainFailure {
                throw QcaFailure(code: "secure_storage", message: failure.message, status: 0)
            } catch is CancellationError {
                throw QcaFailure(code: "cancelled", message: "The A2A stream was cancelled.", status: 0)
            }
            return [:]
        }
    }

    @objc func a2aCancelStream(_ call: CAPPluginCall) {
        guard guardTyped(call) else { return }
        guard let streamId = call.getString("streamId") else {
            call.reject("Invalid A2A stream id.", "invalid_request")
            return
        }
        run(call) {
            self.a2aTransport.cancelStream(streamId)
            return [:]
        }
    }

    @objc func a2aHistoryRead(_ call: CAPPluginCall) {
        guard guardTyped(call) else { return }
        run(call) {
            let known = Set(self.a2aStore.all().map(\.id))
            return self.a2aHistory.readAll(knownBotIds: known)
        }
    }

    @objc func a2aHistoryWrite(_ call: CAPPluginCall) {
        guard guardTyped(call) else { return }
        guard let botId = call.getString("botId"), A2aConnection.isBotId(botId) else {
            call.reject("Invalid A2A agent id.", "invalid_request")
            return
        }
        guard let snapshot = call.getObject("snapshot") else {
            call.reject("Invalid A2A history snapshot.", "invalid_request")
            return
        }
        run(call) {
            guard self.a2aStore.record(botId) != nil else {
                throw QcaFailure(code: "not_found", message: "This A2A agent is not on this device. Import its connection again.", status: 0)
            }
            try self.a2aHistory.save(botId: botId, snapshot: snapshot)
            return [:]
        }
    }
}
