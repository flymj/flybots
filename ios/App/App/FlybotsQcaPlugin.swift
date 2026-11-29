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
        ]
    }

    private let service = QcaService()
    private let attachmentPicker = QcaAttachmentPicker()

    func installImagePreviews(_ previews: QcaImagePreviews) { service.imagePreviews = previews }

    // CAPPlugin.load() is a nonisolated ObjC hook (called on the main thread by
    // the bridge); keep the override nonisolated and hop to the main actor.
    public override nonisolated func load() {
        CAPLog.print("FlybotsQca plugin loaded")
        Task { @MainActor in
            self.service.onEvent = { [weak self] sessionId, event in
                self?.notifyListeners("qcaEvent", data: ["sessionId": sessionId, "event": event])
            }
        }
    }

    // MARK: typed-call guards (pure validators; each method rejects exactly once)

    private static let forbiddenKeys: Set<String> = [
        "pat", "token", "authorization", "origin", "url", "baseurl", "endpoint", "headers", "header", "cookie",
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
}
