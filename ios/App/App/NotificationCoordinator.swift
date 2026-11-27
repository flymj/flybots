// APNs attention notifications through the minimal Flybots relay (Task 5).
//
// Contract (relay/README.md + relay/src/server.ts):
//  - POST /v1/installations { installationId, registrationSecret, apnsToken? }
//  - PUT  /v1/installations/:id/token   { apnsToken }              Bearer secret
//  - PUT  /v1/installations/:id/webhook { endpointId, signingSecret } Bearer secret
//  - DELETE /v1/installations/:id                                Bearer secret
//
// The Forward webhook endpoint is created at /api/v1/forward/webhook/endpoints
// with the installation-specific callback and only session.status_idled /
// session.status_terminated; its whsec_ signing secret goes straight to the
// relay over the authenticated installation channel and is never logged.
// A test event is sent before notifications are reported connected.
//
// The relay URL comes from Info.plist (FlybotsRelayURL, HTTPS only). A build
// without it reports notifications as unavailable — never a fake endpoint.
// The Qoder PAT is used only for webhook endpoint management, via QcaTransport.
import Foundation
import UIKit
import UserNotifications

@MainActor
final class NotificationCoordinator: NSObject, URLSessionTaskDelegate {
    static let shared = NotificationCoordinator()

    private let keys = KeychainStore.shared
    private let transport = QcaTransport.shared
    private let session: URLSession

    private var tokenContinuation: CheckedContinuation<String?, Never>?
    private var tokenAttempt = 0
    private var latestDeviceToken: String?
    private var rotationTask: Task<Void, Never>?
    private var rotationFallback: String?

    private override init() {
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 15
        session = URLSession(configuration: config)
        super.init()
    }

    // MARK: configuration

    /// The configured relay origin, HTTPS only. nil means this build has no relay.
    private var relayURL: String? {
        guard let raw = Bundle.main.object(forInfoDictionaryKey: "FlybotsRelayURL") as? String else { return nil }
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
            .replacingOccurrences(of: "/+$", with: "", options: .regularExpression)
        guard trimmed.hasPrefix("https://"), let url = URL(string: trimmed),
              let host = url.host, !host.isEmpty, url.user == nil, url.password == nil else { return nil }
        return trimmed
    }

    private static let unavailableDetail = "Attention notifications are not configured in this build. Set FlybotsRelayURL (HTTPS) in the iOS build configuration and reinstall."

    private func state(_ value: String, _ detail: String? = nil) -> [String: Any] {
        var out: [String: Any] = ["state": value]
        if let detail { out["detail"] = detail }
        return out
    }

    // MARK: health

    func notificationState() async -> [String: Any] {
        guard relayURL != nil else { return state("unavailable", Self.unavailableDetail) }
        let settings = await UNUserNotificationCenter.current().notificationSettings()
        if settings.authorizationStatus == .denied {
            return state("denied", "Notifications are disabled for Flybots. Enable them in Settings > Notifications > Flybots.")
        }
        let registered = (try? keys.string(for: KeychainStore.registeredFlagAccount)) == "1"
        if registered { return state("connected") }
        return state("unavailable", "Notifications are not registered yet. Turn them on to get agent updates.")
    }

    // MARK: registration

    func register() async -> [String: Any] {
        guard let relay = relayURL else { return state("unavailable", Self.unavailableDetail) }
        await retryPendingCleanup()
        // After this registration settles, deliver any rotation that failed
        // outside a registration. On success the pending token was already
        // cleared (the registration carried the current one), so this is a no-op.
        defer { retryPendingTokenRotation() }

        let granted: Bool
        do {
            granted = try await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge])
        } catch {
            return state("failed", "iOS could not ask for notification permission. Try again.")
        }
        guard granted else {
            return state("denied", "Notifications are disabled for Flybots. Enable them in Settings > Notifications > Flybots.")
        }

        guard let token = await requestDeviceToken() else {
            return state("failed", "APNs did not return a device token. Check the network and this build's push entitlement, then retry.")
        }

        let installation: (id: String, secret: String)
        do {
            installation = try ensureInstallation()
        } catch {
            return state("failed", "The Keychain could not prepare the installation secret. Unlock the device, then retry.")
        }

        do {
            try await registerInstallation(relay, id: installation.id, secret: installation.secret, token: token)
            // The registration just delivered the current token; an older pending
            // rotation must never overwrite it afterwards.
            try? keys.remove(KeychainStore.pendingTokenAccount)
            rotationFallback = nil
        } catch {
            return state("failed", "The notification relay refused the registration: \((error as? LocalizedError)?.errorDescription ?? "check the relay address and retry.")")
        }

        guard let region = connectedRegion() else {
            return state("failed", "Connect your Qoder account first; the notification webhook needs it. Then turn notifications on again.")
        }

        do {
            let endpoint = try await ensureEndpoint(region, relay: relay, installationId: installation.id)
            if let signingSecret = endpoint.signingSecret {
                try await bindWebhook(relay, id: installation.id, secret: installation.secret,
                                      endpointId: endpoint.id, signingSecret: signingSecret)
                try keys.set("1", for: KeychainStore.endpointBoundAccount(region.rawValue))
            }
            try await testEndpoint(region, endpointId: endpoint.id, installationId: installation.id)
        } catch {
            return state("failed", "The notification webhook could not be set up: \((error as? LocalizedError)?.errorDescription ?? "retry in a moment.")")
        }

        try? keys.set("1", for: KeychainStore.registeredFlagAccount)
        return state("connected")
    }

    func unregister() async -> [String: Any] {
        let relay = relayURL
        var failed = false
        if let relay,
           let id = try? keys.string(for: KeychainStore.installationIdAccount),
           let secret = try? keys.string(for: KeychainStore.registrationSecretAccount) {
            do {
                try await relayRequest("DELETE", relay + "/v1/installations/" + id, body: nil, bearer: secret)
            } catch { failed = true }
        }
        if let regionRaw = try? keys.string(for: KeychainStore.endpointRegionAccount()),
           let region = QcaRegion.parse(regionRaw),
           let endpointId = try? keys.string(for: KeychainStore.endpointAccount(region.rawValue)),
           isValidEndpointId(endpointId) {
            do {
                _ = try await transport.request(region, "/webhook/endpoints/" + endpointId, method: "DELETE")
            } catch let failure as QcaFailure {
                if failure.status != 404 { failed = true } // already gone remotely is a success
            } catch { failed = true }
        }
        if failed {
            // Keep the material and record a pending cleanup, retried on the next
            // authenticated launch or registration. Never pretend it is gone.
            try? keys.set("1", for: KeychainStore.pendingCleanupAccount)
            return state("failed", "Notifications were turned off on this device, but the server registration could not be removed yet. Flybots retries the cleanup on the next launch.")
        }
        clearInstallation()
        UIApplication.shared.unregisterForRemoteNotifications()
        return state("unavailable", "Notifications are off. Turn them on to get agent updates.")
    }

    /// Retried on launch and before registration; silent and best effort.
    func retryPendingCleanup() async {
        guard (try? keys.string(for: KeychainStore.pendingCleanupAccount)) == "1" else { return }
        _ = await unregister()
    }

    private func clearInstallation() {
        for account in [KeychainStore.installationIdAccount, KeychainStore.registrationSecretAccount,
                        KeychainStore.registeredFlagAccount, KeychainStore.pendingCleanupAccount,
                        KeychainStore.pendingTokenAccount] {
            try? keys.remove(account)
        }
        if let regionRaw = try? keys.string(for: KeychainStore.endpointRegionAccount()),
           let region = QcaRegion.parse(regionRaw) {
            try? keys.remove(KeychainStore.endpointAccount(region.rawValue))
            try? keys.remove(KeychainStore.endpointBoundAccount(region.rawValue))
        }
        try? keys.remove(KeychainStore.endpointRegionAccount())
        latestDeviceToken = nil
        rotationFallback = nil // an unregistered device must never push a stale rotation
    }

    // MARK: installation material

    private func ensureInstallation() throws -> (id: String, secret: String) {
        if let id = try keys.string(for: KeychainStore.installationIdAccount),
           let secret = try keys.string(for: KeychainStore.registrationSecretAccount),
           !id.isEmpty, !secret.isEmpty {
            return (id, secret)
        }
        guard let id = KeychainStore.randomHex(16), let secret = KeychainStore.randomBase64URL(32) else {
            throw QcaFailure(code: "unavailable", message: "The system random generator failed. Retry.", status: 0)
        }
        try keys.set(id, for: KeychainStore.installationIdAccount)
        try keys.set(secret, for: KeychainStore.registrationSecretAccount)
        return (id, secret)
    }

    private func connectedRegion() -> QcaRegion? {
        if let pat = try? keys.string(for: KeychainStore.patAccount("global")), !pat.isEmpty { return .global }
        if let pat = try? keys.string(for: KeychainStore.patAccount("cn")), !pat.isEmpty { return .cn }
        return nil
    }

    // MARK: relay HTTP (Bearer registration secret; never the PAT)

    private func relayRequest(_ method: String, _ urlString: String, body: [String: Any]?, bearer: String?) async throws {
        guard let url = URL(string: urlString), url.scheme == "https" else {
            throw QcaFailure(code: "unavailable", message: "the relay address is not a valid HTTPS URL", status: 0)
        }
        var request = URLRequest(url: url)
        request.httpMethod = method
        if let bearer { request.setValue("Bearer " + bearer, forHTTPHeaderField: "Authorization") }
        if let body {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONSerialization.data(withJSONObject: body)
        }
        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await session.data(for: request, delegate: self)
        } catch {
            throw QcaFailure(code: "unavailable", message: "the relay did not respond; check the network and retry", status: 0)
        }
        guard let http = response as? HTTPURLResponse else {
            throw QcaFailure(code: "unavailable", message: "the relay did not respond; check the network and retry", status: 0)
        }
        if (200..<300).contains(http.statusCode) { return }
        // The relay's error bodies are sanitized reason strings, safe to show.
        let bodyObject = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
        let reason = (bodyObject?["error"] as? String) ?? "HTTP \(http.statusCode)"
        if http.statusCode == 409 {
            throw QcaFailure(code: "conflict", message: reason, status: 409)
        }
        throw QcaFailure(code: "unavailable", message: reason, status: http.statusCode)
    }

    private func registerInstallation(_ relay: String, id: String, secret: String, token: String) async throws {
        do {
            try await relayRequest("POST", relay + "/v1/installations",
                                   body: ["installationId": id, "registrationSecret": secret, "apnsToken": token], bearer: nil)
        } catch let failure as QcaFailure where failure.status == 409 {
            // Already registered (reinstall with a restored Keychain): rotate the token instead.
            try await relayRequest("PUT", relay + "/v1/installations/" + id + "/token",
                                   body: ["apnsToken": token], bearer: secret)
        }
    }

    private func bindWebhook(_ relay: String, id: String, secret: String, endpointId: String, signingSecret: String) async throws {
        try await relayRequest("PUT", relay + "/v1/installations/" + id + "/webhook",
                               body: ["endpointId": endpointId, "signingSecret": signingSecret], bearer: secret)
    }

    // MARK: Forward webhook endpoint (PAT stays inside QcaTransport)

    private func isValidEndpointId(_ value: String) -> Bool {
        // ASCII-only, matching the desktop gateway's JavaScript `\w` semantics.
        value.range(of: "^[A-Za-z0-9_-]{1,256}$", options: .regularExpression) != nil
    }

    /// Reuses the saved endpoint when its signing secret is already bound; the
    /// secret is only returned at creation, so an unbound leftover is replaced.
    /// Every creation carries a fresh attempt key: a permanent Idempotency-Key
    /// would let Qoder replay the deleted endpoint's cached response forever.
    private func ensureEndpoint(_ region: QcaRegion, relay: String, installationId: String) async throws -> (id: String, signingSecret: String?) {
        if let existing = try keys.string(for: KeychainStore.endpointAccount(region.rawValue)),
           isValidEndpointId(existing) {
            if (try keys.string(for: KeychainStore.endpointBoundAccount(region.rawValue))) == "1" {
                return (existing, nil)
            }
            // Unbound leftover: its secret is unrecoverable. Delete and recreate.
            _ = try? await transport.request(region, "/webhook/endpoints/" + existing, method: "DELETE")
            try keys.remove(KeychainStore.endpointAccount(region.rawValue))
        }
        guard let attempt = KeychainStore.randomHex(8) else {
            throw QcaFailure(code: "unavailable", message: "The system random generator failed. Retry.", status: 0)
        }
        let created = try await transport.request(region, "/webhook/endpoints", body: [
            "url": relay + "/webhooks/qca/" + installationId,
            "description": "Flybots attention notifications",
            "events": ["session.status_idled", "session.status_terminated"],
            "metadata": ["installation": installationId],
        ], submission: "notify-" + installationId + "-" + attempt)
        guard let id = created["id"] as? String, isValidEndpointId(id),
              let signingSecret = created["signing_secret"] as? String, signingSecret.hasPrefix("whsec_") else {
            throw QcaFailure(code: "unavailable", message: "Qoder did not return a usable webhook endpoint. Retry; if the endpoint limit was reached, remove unused endpoints in Qoder.", status: 0)
        }
        try keys.set(id, for: KeychainStore.endpointAccount(region.rawValue))
        try keys.set(region.rawValue, for: KeychainStore.endpointRegionAccount())
        return (id, signingSecret)
    }

    private func testEndpoint(_ region: QcaRegion, endpointId: String, installationId: String) async throws {
        // A fresh attempt key per test: a failed or refused test must be retryable,
        // never answered from a permanent idempotency cache.
        guard let attempt = KeychainStore.randomHex(8) else {
            throw QcaFailure(code: "unavailable", message: "The system random generator failed. Retry.", status: 0)
        }
        let answer = try await transport.request(region, "/webhook/endpoints/" + endpointId + "/test",
                                                 submission: "notify-test-" + installationId + "-" + attempt)
        // Verified against docs.qoder.com/cloud-agents/api/webhooks/test: the 202
        // response is { event_id: integer, delivery_rows: integer }; a disabled
        // endpoint still returns 202 but with delivery_rows = 0 and no callback.
        let rows = (answer["delivery_rows"] as? Int) ?? 0
        guard rows >= 1 else {
            throw QcaFailure(code: "unavailable", message: "the webhook endpoint accepted no test delivery; it may be disabled in Qoder", status: 0)
        }
    }

    // MARK: APNs device token

    private func requestDeviceToken() async -> String? {
        // A previous attempt still waiting must not leak its continuation.
        if let stale = tokenContinuation {
            tokenContinuation = nil
            stale.resume(returning: nil)
        }
        tokenAttempt += 1
        let attempt = tokenAttempt
        return await withCheckedContinuation { (continuation: CheckedContinuation<String?, Never>) in
            tokenContinuation = continuation
            UIApplication.shared.registerForRemoteNotifications()
            Task { [weak self] in
                try? await Task.sleep(nanoseconds: 15_000_000_000)
                // Only the timer of the CURRENT attempt may time it out: a stale
                // timer from an earlier registration must never resume a newer
                // continuation.
                guard let self, self.tokenAttempt == attempt,
                      let pending = self.tokenContinuation else { return }
                self.tokenContinuation = nil
                pending.resume(returning: nil)
            }
        }
    }

    /// Called by AppDelegate on the main thread.
    func deviceTokenReceived(_ hex: String) {
        latestDeviceToken = hex
        if let continuation = tokenContinuation {
            tokenContinuation = nil
            continuation.resume(returning: hex)
            return
        }
        // A rotation outside an active registration: record it as pending FIRST,
        // then push. A failed push is never swallowed — the pending token is
        // retried on the next launch, foreground and registration.
        guard (try? keys.string(for: KeychainStore.registeredFlagAccount)) == "1" else { return }
        do {
            try keys.set(hex, for: KeychainStore.pendingTokenAccount)
        } catch {
            rotationFallback = hex // the Keychain refused the write; still attempt the push
        }
        scheduleTokenRotation()
    }

    func deviceTokenFailed() {
        if let continuation = tokenContinuation {
            tokenContinuation = nil
            continuation.resume(returning: nil)
        }
    }

    /// Retried on launch, on foreground and before registration; best effort,
    /// but the pending token survives every failure until it is delivered.
    func retryPendingTokenRotation() {
        // A token the Keychain refused to store lives only in rotationFallback;
        // it must be retried too, not just the persisted ones.
        guard (try? keys.string(for: KeychainStore.pendingTokenAccount)) != nil || rotationFallback != nil else { return }
        scheduleTokenRotation()
    }

    private func scheduleTokenRotation() {
        guard rotationTask == nil else { return } // the running drain picks up the newest pending token
        rotationTask = Task { [weak self] in
            guard let self else { return }
            await self.drainPendingTokenRotation()
            self.rotationTask = nil
        }
    }

    private func drainPendingTokenRotation() async {
        while true {
            var stored = try? keys.string(for: KeychainStore.pendingTokenAccount)
            if stored == nil, let fallback = rotationFallback, !fallback.isEmpty {
                // The Keychain refused the earlier write; try again so the
                // rotation survives a restart instead of living only in memory.
                try? keys.set(fallback, for: KeychainStore.pendingTokenAccount)
                stored = try? keys.string(for: KeychainStore.pendingTokenAccount)
            }
            let pending = stored ?? rotationFallback
            rotationFallback = nil
            guard let hex = pending, !hex.isEmpty,
                  (try? keys.string(for: KeychainStore.registeredFlagAccount)) == "1",
                  let relay = relayURL,
                  let id = try? keys.string(for: KeychainStore.installationIdAccount),
                  let secret = try? keys.string(for: KeychainStore.registrationSecretAccount) else {
                // Not deliverable right now. A token the Keychain never held
                // must survive this double failure for the next retry.
                if stored == nil { rotationFallback = pending }
                return
            }
            do {
                try await relayRequest("PUT", relay + "/v1/installations/" + id + "/token",
                                       body: ["apnsToken": hex], bearer: secret)
            } catch {
                // Keep the pending token; the next launch/foreground/registration
                // retries it. When the Keychain write also failed, put the token
                // back in memory — dropping it here would lose the rotation.
                if stored == nil { rotationFallback = hex }
                return
            }
            if (try? keys.string(for: KeychainStore.pendingTokenAccount)) == hex {
                try? keys.remove(KeychainStore.pendingTokenAccount)
                return
            }
            // A newer rotation arrived while this push was in flight: deliver it too.
        }
    }

    /// A redirect must never carry the registration secret to another origin.
    nonisolated func urlSession(_ session: URLSession, task: URLSessionTask,
                                willPerformHTTPRedirection response: HTTPURLResponse,
                                newRequest request: URLRequest,
                                completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

// MARK: - notification presentation

extension NotificationCoordinator: UNUserNotificationCenterDelegate {
    /// Foreground delivery still shows the neutral attention banner.
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter,
                                            willPresent notification: UNNotification,
                                            withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        completionHandler([.banner, .sound])
    }

    /// Tapping opens the app; the workspace reconciles from QCA on foreground.
    /// The payload carries only the opaque sessionId/eventType, never content.
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter,
                                            didReceive response: UNNotificationResponse,
                                            withCompletionHandler completionHandler: @escaping () -> Void) {
        completionHandler()
    }
}