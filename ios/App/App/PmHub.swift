import CryptoKit
import Foundation
import Network
import SwiftUI

struct PMHubPeerEntry: Codable, Identifiable, Equatable {
    let pmId: String
    let username: String
    let name: String
    let clientKind: String
    let appScope: String?
    let hostname: String
    let workspace: String?
    let publicKey: String
    let endpoints: [String]
    let observedIp: String?
    let directPort: Int?
    let online: Bool
    let updatedAt: Int64

    var id: String { pmId }
}

private struct PMHubSession: Codable {
    let serverUrl: String
    let username: String
    let token: String
    let pmId: String
    let privateKeyRaw: String
}

private struct PMHubBox: Codable {
    let fromPmId: String
    let fromPublicKey: String
    let iv: String
    let tag: String
    let ciphertext: String
}

// MARK: - PMHubReconciler (pure)
enum PMHubScope {
    static let appScope = "flybots"

    static func scoped(_ payload: [String: Any]) -> [String: Any] {
        var out = payload
        out["appScope"] = appScope
        return out
    }

    static func isFlybotsPeer(_ peer: PMHubPeerEntry) -> Bool {
        if let scope = peer.appScope { return scope == appScope }
        return peer.clientKind == appScope
    }

    static func formatHostLabel(_ raw: String) -> String {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.lowercased().hasSuffix(".local") {
            return String(trimmed.dropLast(6))
        }
        return trimmed
    }

    static func contactPayload(for pm: PMHubPeerEntry) -> PMObject {
        let host = formatHostLabel(pm.hostname)
        let status: String
        if pm.online {
            status = host.isEmpty ? "\(pm.clientKind) · P2P" : "\(host) · P2P"
        } else {
            status = host.isEmpty ? "Offline · messages will queue" : "Offline · \(host) · messages will queue"
        }
        var out: PMObject = [
            "id": "hub:\(pm.pmId)",
            "name": pm.name,
            "fingerprint": pm.pmId,
            "state": "active",
            "online": pm.online,
            "status": status,
        ]
        if !host.isEmpty { out["hostname"] = host }
        return out
    }
}

struct PMHubTraceItem: Equatable {
    let id: String
    let kind: String
    let label: String
    let detail: String?
    let status: String
    let at: Int64

    func toObject() -> PMObject {
        var obj: PMObject = [
            "id": id,
            "kind": kind,
            "label": label,
            "status": status,
            "at": at,
        ]
        if let detail, !detail.isEmpty { obj["detail"] = detail }
        return obj
    }

    static func parseList(_ raw: Any?) -> [PMHubTraceItem] {
        guard let rows = raw as? [[String: Any]] else { return [] }
        return rows.compactMap { row in
            guard let id = row["id"] as? String,
                  let label = row["label"] as? String else { return nil }
            let kind = (row["kind"] as? String) ?? "status"
            let status = (row["status"] as? String) ?? "running"
            let detail = row["detail"] as? String
            let at: Int64
            if let v = row["at"] as? Int64 { at = v }
            else if let v = row["at"] as? Int { at = Int64(v) }
            else if let v = row["at"] as? Double { at = Int64(v) }
            else { at = Int64(Date().timeIntervalSince1970 * 1000) }
            return PMHubTraceItem(id: id, kind: kind, label: label, detail: detail, status: status, at: at)
        }
    }
}

struct PMHubChatMsg: Equatable {
    var id: String
    var role: String
    var text: String
    var delivery: String?
    var error: String?
    var trace: [PMHubTraceItem]?

    func toObject() -> PMObject {
        var obj: PMObject = [
            "id": id,
            "role": role,
            "text": text,
        ]
        if let delivery, !delivery.isEmpty { obj["delivery"] = delivery }
        if let error, !error.isEmpty { obj["error"] = error }
        if let trace, !trace.isEmpty { obj["trace"] = trace.map { $0.toObject() } }
        return obj
    }
}

struct PMHubQueuedSend: Codable, Equatable {
    let submission: String
    let text: String
    let enqueuedAt: Double
}

struct PMHubPendingTrace {
    let afterUserId: String?
    let text: String
    let trace: [PMHubTraceItem]
}

struct PMHubThreadState {
    var messages: [PMHubChatMsg] = []
    var queue: [PMHubQueuedSend] = []
    var transport: String = ""
    var notice: String = ""
    var lastSentAt: Date?
    var activeMessageId: String?
    var activeTaskId: String?
    var activeAcceptedByPeer: Bool = false
    var activeBaselineIds: Set<String>?
    var activeMatchedRemoteUserId: String?
    var activeTrace: [PMHubTraceItem] = []
    var partialReply: String = ""
    var replyTraces: [String: [PMHubTraceItem]] = [:]
    var pendingTraces: [PMHubPendingTrace] = []
    var remoteUserIdBySubmission: [String: String] = [:]
    var workerRunning: Bool = false
}

enum PMHubReconciler {
    static func beginActiveTurn(_ state: inout PMHubThreadState, submission: String) {
        let queuedIds = Set(state.queue.map { $0.submission })
        state.activeMessageId = submission
        state.activeTaskId = nil
        state.activeAcceptedByPeer = false
        state.activeMatchedRemoteUserId = state.remoteUserIdBySubmission[submission]
        state.activeBaselineIds = Set(
            state.messages
                .filter { $0.id != submission && $0.id != state.activeMatchedRemoteUserId && !queuedIds.contains($0.id) }
                .map { $0.id }
        )
        state.activeTrace = []
        state.partialReply = ""
        state.notice = ""
    }

    static func resetActiveTurn(_ state: inout PMHubThreadState) {
        state.activeMessageId = nil
        state.activeTaskId = nil
        state.activeAcceptedByPeer = false
        state.activeBaselineIds = nil
        state.activeMatchedRemoteUserId = nil
        state.activeTrace = []
        state.partialReply = ""
    }

    static func isActiveUserMessage(_ state: PMHubThreadState, messageId: String, submission: String) -> Bool {
        if messageId == submission { return true }
        if let matched = state.activeMatchedRemoteUserId, messageId == matched { return true }
        if let mapped = state.remoteUserIdBySubmission[submission], messageId == mapped { return true }
        if let taskId = state.activeTaskId, messageId == "\(taskId):u" { return true }
        return false
    }

    static func mergeHistory(_ state: inout PMHubThreadState, remote mapped: [PMHubChatMsg]) {
        let existingById = Dictionary(state.messages.map { ($0.id, $0) }, uniquingKeysWith: { _, second in second })
        var merged: [PMHubChatMsg] = mapped.enumerated().map { idx, m in
            if let oldTrace = existingById[m.id]?.trace, !oldTrace.isEmpty {
                return PMHubChatMsg(id: m.id, role: m.role, text: m.text, delivery: m.delivery, error: m.error, trace: oldTrace)
            }
            if let savedTrace = state.replyTraces[m.id], !savedTrace.isEmpty {
                return PMHubChatMsg(id: m.id, role: m.role, text: m.text, delivery: m.delivery, error: m.error, trace: savedTrace)
            }
            if m.role == "ROLE_AGENT" {
                let prevUserId = idx > 0 && mapped[idx - 1].role == "ROLE_USER" ? mapped[idx - 1].id : nil
                let trimmed = m.text.trimmingCharacters(in: .whitespacesAndNewlines)
                if let pendingIdx = state.pendingTraces.firstIndex(where: { pending in
                    pending.text == trimmed && (pending.afterUserId == nil || prevUserId == nil || pending.afterUserId == prevUserId)
                }) {
                    let matchedTrace = state.pendingTraces.remove(at: pendingIdx).trace
                    state.replyTraces[m.id] = matchedTrace
                    return PMHubChatMsg(id: m.id, role: m.role, text: m.text, delivery: m.delivery, error: m.error, trace: matchedTrace)
                }
            }
            return m
        }

        if let activeId = state.activeMessageId {
            let activeLocal = state.messages.first(where: { isActiveUserMessage(state, messageId: $0.id, submission: activeId) })
            var matchIdx = merged.firstIndex(where: { isActiveUserMessage(state, messageId: $0.id, submission: activeId) })
            if matchIdx == nil, state.activeAcceptedByPeer, let activeLocal {
                let expectedText = activeLocal.text.trimmingCharacters(in: .whitespacesAndNewlines)
                let baseline = state.activeBaselineIds
                matchIdx = merged.firstIndex(where: { msg in
                    msg.role == "ROLE_USER"
                        && (baseline == nil || !baseline!.contains(msg.id))
                        && msg.text.trimmingCharacters(in: .whitespacesAndNewlines) == expectedText
                })
            }
            if let idx = matchIdx {
                let matchedId = merged[idx].id
                state.activeMatchedRemoteUserId = matchedId
                state.remoteUserIdBySubmission[activeId] = matchedId
                if let delivery = activeLocal?.delivery, delivery == "sending" || delivery == "working" {
                    merged[idx].delivery = delivery
                }
            } else if let activeLocal {
                merged.append(activeLocal)
            }
        }

        var seen = Set(merged.map { $0.id })
        for q in state.queue {
            let mappedId = state.remoteUserIdBySubmission[q.submission]
            if seen.contains(q.submission) || (mappedId != nil && seen.contains(mappedId!)) {
                continue
            }
            if let existing = existingById[q.submission] {
                merged.append(existing)
            } else {
                merged.append(PMHubChatMsg(id: q.submission, role: "ROLE_USER", text: q.text, delivery: "queued"))
            }
            seen.insert(q.submission)
        }
        state.messages = merged
    }

    static func completeTurn(
        _ state: inout PMHubThreadState,
        submission: String,
        reply: String,
        rawTrace: [PMHubTraceItem]
    ) {
        let finalTraceSource = rawTrace.isEmpty ? state.activeTrace : rawTrace
        let finalTrace = finalTraceSource.map { t in
            PMHubTraceItem(id: t.id, kind: t.kind, label: t.label, detail: t.detail, status: t.status == "running" ? "done" : t.status, at: t.at)
        }
        let queuedIds = Set(state.queue.map { $0.submission })
        var userIdx = state.messages.firstIndex(where: { isActiveUserMessage(state, messageId: $0.id, submission: submission) })
        if let idx = userIdx {
            let matchedId = state.messages[idx].id
            state.messages = state.messages.enumerated().compactMap { i, msg in
                if i != idx && isActiveUserMessage(state, messageId: msg.id, submission: submission) { return nil }
                if msg.id == matchedId {
                    return PMHubChatMsg(id: msg.id, role: msg.role, text: msg.text, delivery: "sent", error: nil, trace: msg.trace)
                }
                return msg
            }
            userIdx = state.messages.firstIndex(where: { $0.id == matchedId })
        }

        let matchedUserId = userIdx.map { state.messages[$0].id } ?? state.activeMatchedRemoteUserId
        let derivedReplyId: String
        if let matchedUserId, matchedUserId.hasSuffix(":u") {
            derivedReplyId = "\(matchedUserId.dropLast(2)):a"
        } else if let taskId = state.activeTaskId, !taskId.isEmpty {
            derivedReplyId = "\(taskId):a"
        } else {
            derivedReplyId = "\(submission):a"
        }

        var candidateReplyIds: Set<String> = ["\(submission):a", derivedReplyId]
        if let taskId = state.activeTaskId, !taskId.isEmpty {
            candidateReplyIds.insert("\(taskId):a")
        }
        let trimmedReply = reply.trimmingCharacters(in: .whitespacesAndNewlines)

        let existingReplyIdx = state.messages.enumerated().first(where: { idx, msg in
            if candidateReplyIds.contains(msg.id) { return true }
            if let uIdx = userIdx, idx > uIdx, msg.role == "ROLE_AGENT",
               msg.text.trimmingCharacters(in: .whitespacesAndNewlines) == trimmedReply {
                return true
            }
            return false
        })?.offset

        func saveTrace(_ ids: [String]) {
            guard !finalTrace.isEmpty else { return }
            for id in ids where !id.isEmpty {
                state.replyTraces[id] = finalTrace
            }
            if state.replyTraces.count > 120 {
                state.replyTraces = Dictionary(uniqueKeysWithValues: Array(state.replyTraces.suffix(80)))
            }
            if !trimmedReply.isEmpty {
                state.pendingTraces.append(PMHubPendingTrace(afterUserId: matchedUserId, text: trimmedReply, trace: finalTrace))
                if state.pendingTraces.count > 40 {
                    state.pendingTraces.removeFirst(state.pendingTraces.count - 40)
                }
            }
        }

        if let replyIdx = existingReplyIdx {
            if !finalTrace.isEmpty {
                state.messages[replyIdx].trace = finalTrace
                saveTrace([state.messages[replyIdx].id, "\(submission):a", derivedReplyId, state.activeTaskId.map { "\($0):a" } ?? ""])
            }
        } else {
            let replyMsg = PMHubChatMsg(
                id: derivedReplyId,
                role: "ROLE_AGENT",
                text: reply,
                delivery: nil,
                error: nil,
                trace: finalTrace.isEmpty ? nil : finalTrace
            )
            if let firstQueued = state.messages.firstIndex(where: { queuedIds.contains($0.id) }) {
                state.messages.insert(replyMsg, at: firstQueued)
            } else {
                state.messages.append(replyMsg)
            }
            saveTrace([derivedReplyId, "\(submission):a", state.activeTaskId.map { "\($0):a" } ?? ""])
        }
        state.remoteUserIdBySubmission.removeValue(forKey: submission)
        state.lastSentAt = Date()
    }
}
// MARK: - End PMHubReconciler

enum PMHubCrypto {
    // Fixed 12-byte ASN.1 DER SPKI header for raw 32-byte X25519 public keys.
    static let spkiPrefix = Data([0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x03, 0x21, 0x00])
    static let hkdfInfo = Data("aerie.pm-hub.v1".utf8)
    static let hkdfSalt = Data(repeating: 0, count: 32)

    static func spkiBase64URL(from rawKey: Curve25519.KeyAgreement.PublicKey) -> String {
        return (spkiPrefix + rawKey.rawRepresentation).pmURL
    }

    static func rawPublicKey(fromSpkiBase64URL spki: String) throws -> Curve25519.KeyAgreement.PublicKey {
        guard let der = Data(pmHubBase64URL: spki), der.count == 44, der.prefix(12) == spkiPrefix else {
            throw PMHubError.invalidEnvelope
        }
        return try Curve25519.KeyAgreement.PublicKey(rawRepresentation: der.suffix(32))
    }

    private static func deriveKey(
        privateKey: Curve25519.KeyAgreement.PrivateKey,
        peerPublicKey: Curve25519.KeyAgreement.PublicKey
    ) throws -> SymmetricKey {
        let shared = try privateKey.sharedSecretFromKeyAgreement(with: peerPublicKey)
        return shared.hkdfDerivedSymmetricKey(
            using: SHA256.self,
            salt: hkdfSalt,
            sharedInfo: hkdfInfo,
            outputByteCount: 32
        )
    }

    fileprivate static func seal(
        privateKey: Curve25519.KeyAgreement.PrivateKey,
        fromPmId: String,
        toPublicKeySpki: String,
        payload: Data
    ) throws -> PMHubBox {
        let fromPub = spkiBase64URL(from: privateKey.publicKey)
        let peerPub = try rawPublicKey(fromSpkiBase64URL: toPublicKeySpki)
        let key = try deriveKey(privateKey: privateKey, peerPublicKey: peerPub)
        let aad = Data("\(fromPmId)|\(fromPub)|\(toPublicKeySpki)".utf8)
        let sealed = try AES.GCM.seal(payload, using: key, authenticating: aad)
        return PMHubBox(
            fromPmId: fromPmId,
            fromPublicKey: fromPub,
            iv: Data(sealed.nonce).pmURL,
            tag: sealed.tag.pmURL,
            ciphertext: sealed.ciphertext.pmURL
        )
    }

    fileprivate static func open(
        privateKey: Curve25519.KeyAgreement.PrivateKey,
        box: PMHubBox
    ) throws -> Data {
        let toPub = spkiBase64URL(from: privateKey.publicKey)
        let peerPub = try rawPublicKey(fromSpkiBase64URL: box.fromPublicKey)
        let key = try deriveKey(privateKey: privateKey, peerPublicKey: peerPub)
        guard let iv = Data(pmHubBase64URL: box.iv), iv.count == 12,
              let tag = Data(pmHubBase64URL: box.tag), tag.count == 16,
              let ciphertext = Data(pmHubBase64URL: box.ciphertext) else {
            throw PMHubError.invalidEnvelope
        }
        let nonce = try AES.GCM.Nonce(data: iv)
        let sealedBox = try AES.GCM.SealedBox(nonce: nonce, ciphertext: ciphertext, tag: tag)
        let aad = Data("\(box.fromPmId)|\(box.fromPublicKey)|\(toPub)".utf8)
        return try AES.GCM.open(sealedBox, using: key, authenticating: aad)
    }
}

private extension Data {
    init?(pmHubBase64URL: String) {
        var b64 = pmHubBase64URL.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        let rem = b64.count % 4
        if rem != 0 { b64 += String(repeating: "=", count: 4 - rem) }
        self.init(base64Encoded: b64)
    }
}

enum PMHubError: LocalizedError {
    case invalidUrl
    case invalidEnvelope
    case notSignedIn
    case peerOffline
    case relayOffline
    case serverError(String)

    var errorDescription: String? {
        switch self {
        case .invalidUrl: return "Invalid hub server address."
        case .invalidEnvelope: return "Invalid encrypted envelope."
        case .notSignedIn: return "Sign in to a PM hub first."
        case .peerOffline: return "Target PM is offline."
        case .relayOffline: return "Direct P2P unreachable and hub relay is offline."
        case .serverError(let msg): return msg
        }
    }
}

@MainActor final class PMHubStore: ObservableObject {
    static let defaultServerUrl = "https://voxloom.cloud.run"
    static let didChangeNotification = Notification.Name("FlybotsPMHubDidChange")
    static let didChatChangeNotification = Notification.Name("FlybotsPMHubChatDidChange")
    private static let keychainAccount = "pm-hub-v1-session"

    static let shared = PMHubStore()
    static var hasSession: Bool {
        if let v = try? KeychainStore.shared.string(for: keychainAccount), !v.isEmpty { return true }
        return false
    }

    @Published private(set) var serverUrl: String = defaultServerUrl
    @Published private(set) var username: String = ""
    @Published private(set) var loggedIn: Bool = false
    @Published private(set) var connected: Bool = false
    @Published private(set) var selfPmId: String = ""
    @Published private(set) var pms: [PMHubPeerEntry] = []
    @Published var errorMessage: String = ""

    private var token: String = ""
    private var privateKey: Curve25519.KeyAgreement.PrivateKey?
    private var wsTask: URLSessionWebSocketTask?
    private var reconnectTask: Task<Void, Never>?
    private var heartbeatTask: Task<Void, Never>?
    private var probeTask: Task<Void, Never>?
    private var lastPongAt: Date = Date()
    private var isInBackground = false
    private var reconnectAttempt = 0
    private var pendingRelays: [String: (cont: CheckedContinuation<PMHubBox, Error>, timeout: Task<Void, Never>)] = [:]
    private var threads: [String: PMHubThreadState] = [:]
    private let pathMonitor = NWPathMonitor()
    private let pathQueue = DispatchQueue(label: "com.flybots.pmhub.path")
    private let directSession: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 1.5
        config.timeoutIntervalForResource = 2.0
        config.waitsForConnectivity = false
        return URLSession(configuration: config)
    }()

    private init() {
        loadSession()
        loadQueues()
        startNetworkMonitor()
        NotificationCenter.default.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main) { [weak self] _ in
            Task { @MainActor in
                guard let self else { return }
                self.isInBackground = false
                self.ensureAliveAndSync()
            }
        }
        NotificationCenter.default.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main) { [weak self] _ in
            Task { @MainActor in
                guard let self else { return }
                self.isInBackground = false
                self.ensureAliveAndSync()
            }
        }
        NotificationCenter.default.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { [weak self] _ in
            Task { @MainActor in
                guard let self else { return }
                self.isInBackground = true
                self.stopHeartbeat()
            }
        }
        if loggedIn {
            connectWebSocket()
            Task {
                await refreshPms()
                drainAllQueuedPeers()
            }
        }
    }

    private func startNetworkMonitor() {
        pathMonitor.pathUpdateHandler = { [weak self] path in
            guard path.status == .satisfied else { return }
            Task { @MainActor in
                guard let self, self.loggedIn, !self.isInBackground else { return }
                self.ensureAliveAndSync()
            }
        }
        pathMonitor.start(queue: pathQueue)
    }

    private func queueStorageKey() -> String {
        "pm-hub-queue-v1:\(username.lowercased())"
    }

    private func loadQueues() {
        guard loggedIn, !username.isEmpty,
              let data = UserDefaults.standard.data(forKey: queueStorageKey()),
              let decoded = try? JSONDecoder().decode([String: [PMHubQueuedSend]].self, from: data) else {
            return
        }
        for (pmId, items) in decoded where !items.isEmpty {
            var state = threads[pmId] ?? PMHubThreadState()
            state.queue = items
            for item in items where !state.messages.contains(where: { $0.id == item.submission }) {
                state.messages.append(PMHubChatMsg(id: item.submission, role: "ROLE_USER", text: item.text, delivery: "queued"))
            }
            threads[pmId] = state
        }
    }

    private func persistQueues() {
        guard loggedIn, !username.isEmpty else { return }
        var map: [String: [PMHubQueuedSend]] = [:]
        for (pmId, state) in threads where !state.queue.isEmpty {
            map[pmId] = state.queue
        }
        if map.isEmpty {
            UserDefaults.standard.removeObject(forKey: queueStorageKey())
        } else if let data = try? JSONEncoder().encode(map) {
            UserDefaults.standard.set(data, forKey: queueStorageKey())
        }
    }

    private func notifyChanged() {
        NotificationCenter.default.post(name: Self.didChangeNotification, object: nil)
    }

    private func notifyChatChanged(pmId: String) {
        NotificationCenter.default.post(name: Self.didChatChangeNotification, object: nil, userInfo: ["contactId": "hub:\(pmId)"])
    }

    func isSelfPmId(_ pmId: String) -> Bool {
        pmId == selfPmId || pmId.hasPrefix("\(selfPmId)::")
    }

    static func normalizeUrl(_ raw: String) throws -> String {
        var trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty { return defaultServerUrl }
        if !trimmed.lowercased().hasPrefix("http://") && !trimmed.lowercased().hasPrefix("https://") {
            let hostPort = trimmed.split(separator: "/").first.map(String.init) ?? trimmed
            let isBareIp = hostPort.split(separator: ":").first.map { part in
                part == "localhost" || part.hasSuffix(".local") || part.range(of: #"^\d{1,3}(\.\d{1,3}){3}$"#, options: .regularExpression) != nil
            } ?? false
            let hasPort = hostPort.range(of: #":\d+$"#, options: .regularExpression) != nil
            trimmed = (hasPort || isBareIp ? "http://" : "https://") + trimmed
        }
        guard let url = URL(string: trimmed), let scheme = url.scheme, (scheme == "http" || scheme == "https"),
              let host = url.host, !host.isEmpty else {
            throw PMHubError.invalidUrl
        }
        let portPart = url.port.map { ":\($0)" } ?? ""
        let pathPart = url.path.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        return "\(scheme)://\(host)\(portPart)" + (pathPart.isEmpty ? "" : "/\(pathPart)")
    }

    private func loadSession() {
        guard let raw = try? KeychainStore.shared.string(for: Self.keychainAccount),
              let data = raw.data(using: .utf8),
              let session = try? JSONDecoder().decode(PMHubSession.self, from: data),
              let keyData = Data(pmHubBase64URL: session.privateKeyRaw),
              let priv = try? Curve25519.KeyAgreement.PrivateKey(rawRepresentation: keyData) else {
            return
        }
        self.serverUrl = session.serverUrl
        self.username = session.username
        self.token = session.token
        self.selfPmId = session.pmId
        self.privateKey = priv
        self.loggedIn = true
    }

    private func saveSession(_ session: PMHubSession?) {
        if let session, let encoded = try? JSONEncoder().encode(session), let text = String(data: encoded, encoding: .utf8) {
            try? KeychainStore.shared.set(text, for: Self.keychainAccount)
        } else {
            try? KeychainStore.shared.remove(Self.keychainAccount)
        }
    }

    func register(serverUrl rawUrl: String, username rawUser: String, password: String) async -> Bool {
        return await authenticate(op: "register", serverUrl: rawUrl, username: rawUser, password: password)
    }

    func login(serverUrl rawUrl: String, username rawUser: String, password: String) async -> Bool {
        return await authenticate(op: "login", serverUrl: rawUrl, username: rawUser, password: password)
    }

    private func authenticate(op: String, serverUrl rawUrl: String, username rawUser: String, password: String) async -> Bool {
        errorMessage = ""
        do {
            let normalized = try Self.normalizeUrl(rawUrl)
            guard let url = URL(string: "\(normalized)/api/v1/\(op)") else { throw PMHubError.invalidUrl }
            var req = URLRequest(url: url, timeoutInterval: 10)
            req.httpMethod = "POST"
            req.setValue("application/json", forHTTPHeaderField: "content-type")
            req.httpBody = try JSONSerialization.data(withJSONObject: PMHubScope.scoped([
                "username": rawUser.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(),
                "password": password,
            ]))
            let (data, response) = try await URLSession.shared.data(for: req)
            let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
            guard let http = response as? HTTPURLResponse, (200...299).contains(http.statusCode),
                  let user = json["username"] as? String,
                  let tok = json["token"] as? String else {
                throw PMHubError.serverError((json["error"] as? String) ?? "Authentication failed.")
            }
            let priv = privateKey ?? Curve25519.KeyAgreement.PrivateKey()
            let pmId = selfPmId.isEmpty ? "pm_\(UUID().uuidString.lowercased())" : selfPmId
            disconnectWebSocket()
            self.serverUrl = normalized
            self.username = user
            self.token = tok
            self.selfPmId = pmId
            self.privateKey = priv
            self.loggedIn = true
            saveSession(PMHubSession(serverUrl: normalized, username: user, token: tok, pmId: pmId, privateKeyRaw: priv.rawRepresentation.pmURL))
            loadQueues()
            connectWebSocket()
            await refreshPms()
            drainAllQueuedPeers()
            return true
        } catch {
            errorMessage = error.localizedDescription
            return false
        }
    }

    func logout() async {
        if loggedIn, let url = URL(string: "\(serverUrl)/api/v1/logout") {
            var req = URLRequest(url: url, timeoutInterval: 5)
            req.httpMethod = "POST"
            req.setValue("Bearer \(token)", forHTTPHeaderField: "authorization")
            _ = try? await URLSession.shared.data(for: req)
        }
        disconnectWebSocket()
        UserDefaults.standard.removeObject(forKey: queueStorageKey())
        saveSession(nil)
        username = ""
        token = ""
        loggedIn = false
        connected = false
        pms = []
        threads = [:]
        errorMessage = ""
        notifyChanged()
    }

    func refreshPms() async {
        guard loggedIn, let url = URL(string: "\(serverUrl)/api/v1/pms") else { return }
        var req = URLRequest(url: url, timeoutInterval: 10)
        req.setValue("Bearer \(token)", forHTTPHeaderField: "authorization")
        do {
            let (data, response) = try await URLSession.shared.data(for: req)
            guard let http = response as? HTTPURLResponse, http.statusCode == 200 else { return }
            struct ListResponse: Codable { let pms: [PMHubPeerEntry] }
            let decoded = try JSONDecoder().decode(ListResponse.self, from: data)
            let scoped = decoded.pms.filter(PMHubScope.isFlybotsPeer)
            if self.pms != scoped {
                self.pms = scoped
                notifyChanged()
                drainAllQueuedPeers()
            }
        } catch {
            // Keep last known PM list on transient failure.
        }
    }

    private func stopHeartbeat() {
        heartbeatTask?.cancel()
        heartbeatTask = nil
        probeTask?.cancel()
        probeTask = nil
    }

    private func startHeartbeat() {
        stopHeartbeat()
        guard loggedIn, connected, !isInBackground else { return }
        heartbeatTask = Task { @MainActor [weak self] in
            while let self, !Task.isCancelled, self.loggedIn, self.connected, !self.isInBackground {
                try? await Task.sleep(nanoseconds: 15_000_000_000)
                guard !Task.isCancelled, self.loggedIn, self.connected, !self.isInBackground, let task = self.wsTask else { break }
                if Date().timeIntervalSince(self.lastPongAt) > 35 {
                    self.forceReconnect()
                    break
                }
                task.sendPing { [weak self] error in
                    guard error != nil else { return }
                    Task { @MainActor in
                        guard let self, self.wsTask === task else { return }
                        self.forceReconnect()
                    }
                }
                self.sendWs(["type": "ping", "at": Int64(Date().timeIntervalSince1970 * 1000)])
            }
        }
    }

    private func forceReconnect() {
        guard loggedIn else { return }
        stopHeartbeat()
        reconnectTask?.cancel()
        reconnectTask = nil
        let old = wsTask
        wsTask = nil
        connected = false
        old?.cancel(with: .goingAway, reason: nil)
        for (_, entry) in pendingRelays {
            entry.timeout.cancel()
            entry.cont.resume(throwing: PMHubError.relayOffline)
        }
        pendingRelays.removeAll()
        reconnectAttempt = 0
        connectWebSocket()
    }

    func ensureAliveAndSync() {
        guard loggedIn else { return }
        if !connected || wsTask == nil {
            forceReconnect()
        } else if let task = wsTask {
            let sentAt = Date()
            task.sendPing { [weak self] error in
                Task { @MainActor in
                    guard let self, self.wsTask === task else { return }
                    if error != nil {
                        self.forceReconnect()
                    } else {
                        self.lastPongAt = Date()
                    }
                }
            }
            sendWs(["type": "ping", "at": Int64(sentAt.timeIntervalSince1970 * 1000)])
            probeTask?.cancel()
            probeTask = Task { @MainActor [weak self] in
                try? await Task.sleep(nanoseconds: 3_500_000_000)
                guard let self, !Task.isCancelled, self.loggedIn, self.connected, self.wsTask === task else { return }
                if self.lastPongAt < sentAt {
                    self.forceReconnect()
                }
            }
            startHeartbeat()
        }
        Task {
            await refreshPms()
            drainAllQueuedPeers()
        }
    }

    private func disconnectWebSocket() {
        stopHeartbeat()
        reconnectTask?.cancel()
        reconnectTask = nil
        connected = false
        wsTask?.cancel(with: .normalClosure, reason: nil)
        wsTask = nil
        for (_, entry) in pendingRelays {
            entry.timeout.cancel()
            entry.cont.resume(throwing: PMHubError.relayOffline)
        }
        pendingRelays.removeAll()
    }

    private func scheduleReconnect() {
        guard loggedIn, reconnectTask == nil else { return }
        let delays: [UInt64] = [2, 4, 8, 15]
        let seconds = delays[min(reconnectAttempt, delays.count - 1)]
        reconnectAttempt += 1
        reconnectTask = Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: seconds * 1_000_000_000)
            guard let self, !Task.isCancelled, self.loggedIn, self.wsTask == nil else { return }
            self.reconnectTask = nil
            self.connectWebSocket()
        }
    }

    private func connectWebSocket() {
        guard loggedIn, let priv = privateKey else { return }
        let wsScheme = serverUrl.lowercased().hasPrefix("https://") ? "wss://" : "ws://"
        let stripped = serverUrl.replacingOccurrences(of: #"^https?://"#, with: "", options: .regularExpression)
        guard let url = URL(string: "\(wsScheme)\(stripped)/api/v1/ws") else { return }
        let task = URLSession.shared.webSocketTask(with: url)
        wsTask = task
        lastPongAt = Date()
        task.resume()
        sendWs(["type": "auth", "token": token])
        let pubSpki = PMHubCrypto.spkiBase64URL(from: priv.publicKey)
        listen(task: task, pubSpki: pubSpki)
    }

    private func sendWs(_ payload: [String: Any]) {
        guard let wsTask, let data = try? JSONSerialization.data(withJSONObject: PMHubScope.scoped(payload)),
              let text = String(data: data, encoding: .utf8) else { return }
        wsTask.send(.string(text)) { _ in }
    }

    private func listen(task: URLSessionWebSocketTask, pubSpki: String) {
        task.receive { [weak self] result in
            Task { @MainActor in
                guard let self, self.wsTask === task else { return }
                switch result {
                case .failure:
                    self.stopHeartbeat()
                    self.connected = false
                    self.wsTask = nil
                    for (_, entry) in self.pendingRelays {
                        entry.timeout.cancel()
                        entry.cont.resume(throwing: PMHubError.relayOffline)
                    }
                    self.pendingRelays.removeAll()
                    self.scheduleReconnect()
                case .success(let message):
                    self.lastPongAt = Date()
                    if case .string(let text) = message, let data = text.data(using: .utf8) {
                        self.handleWsFrame(data, pubSpki: pubSpki)
                    }
                    self.listen(task: task, pubSpki: pubSpki)
                }
            }
        }
    }

    private func handleWsFrame(_ data: Data, pubSpki: String) {
        guard let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let type = obj["type"] as? String else { return }
        lastPongAt = Date()
        if type == "pong" {
            return
        }
        if type == "error", (obj["code"] as? String) == "scope_mismatch" {
            errorMessage = "This session belongs to another app's hub scope. Please sign in again."
            notifyChanged()
            return
        }
        if type == "authed" {
            connected = true
            lastPongAt = Date()
            reconnectAttempt = 0
            let previousPms = pms
            if let list = obj["pms"], let listData = try? JSONSerialization.data(withJSONObject: list),
               let decoded = try? JSONDecoder().decode([PMHubPeerEntry].self, from: listData) {
                pms = decoded.filter(PMHubScope.isFlybotsPeer)
            }
            sendWs([
                "type": "register_pm",
                "pmId": selfPmId,
                "name": "iPhone (Flybots)",
                "clientKind": "flybots",
                "hostname": ProcessInfo.processInfo.hostName,
                "publicKey": pubSpki,
                "endpoints": [],
            ])
            startHeartbeat()
            if pms != previousPms { notifyChanged() }
            drainAllQueuedPeers()
        } else if type == "pms", let list = obj["pms"],
                  let listData = try? JSONSerialization.data(withJSONObject: list),
                  let decodedRaw = try? JSONDecoder().decode([PMHubPeerEntry].self, from: listData) {
            let decoded = decodedRaw.filter(PMHubScope.isFlybotsPeer)
            if pms != decoded {
                pms = decoded
                notifyChanged()
            }
            drainAllQueuedPeers()
        } else if type == "relay_reply", let reqId = obj["reqId"] as? String,
                  let boxObj = obj["box"], let boxData = try? JSONSerialization.data(withJSONObject: boxObj),
                  let box = try? JSONDecoder().decode(PMHubBox.self, from: boxData),
                  let entry = pendingRelays.removeValue(forKey: reqId) {
            entry.timeout.cancel()
            entry.cont.resume(returning: box)
        } else if type == "relay_error", let reqId = obj["reqId"] as? String,
                  let entry = pendingRelays.removeValue(forKey: reqId) {
            entry.timeout.cancel()
            entry.cont.resume(throwing: PMHubError.serverError((obj["code"] as? String) ?? "relay_error"))
        } else if type == "relay", let reqId = obj["reqId"] as? String,
                  let fromPmId = obj["fromPmId"] as? String,
                  let boxObj = obj["box"],
                  let boxData = try? JSONSerialization.data(withJSONObject: boxObj),
                  let box = try? JSONDecoder().decode(PMHubBox.self, from: boxData) {
            handleIncomingRelay(reqId: reqId, fromPmId: fromPmId, box: box)
        }
    }

    private func handleIncomingRelay(reqId: String, fromPmId: String, box: PMHubBox) {
        guard let priv = privateKey, !selfPmId.isEmpty else {
            sendWs(["type": "relay_error", "reqId": reqId, "toPmId": fromPmId, "code": "invalid_relay"])
            return
        }
        var responsePayload: [String: Any]
        do {
            let plain = try PMHubCrypto.open(privateKey: priv, box: box)
            let reqObj = (try? JSONSerialization.jsonObject(with: plain)) as? [String: Any] ?? [:]
            let method = (reqObj["method"] as? String) ?? ""
            let params = (reqObj["params"] as? [String: Any]) ?? [:]
            switch method {
            case "pm.info":
                responsePayload = [
                    "ok": true,
                    "result": [
                        "pmId": selfPmId,
                        "name": "iPhone (Flybots)",
                        "clientKind": "flybots",
                        "hostname": ProcessInfo.processInfo.hostName,
                    ],
                ]
            case "pm.history":
                let existing = threads[fromPmId]?.messages ?? []
                let rows: [[String: Any]] = existing.map { item in
                    [
                        "id": item.id,
                        "role": (item.role == "ROLE_USER" || item.role == "user") ? "user" : "assistant",
                        "text": item.text,
                    ]
                }
                responsePayload = ["ok": true, "result": ["messages": rows]]
            case "pm.send":
                let messageId = (params["messageId"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
                let resolvedId = (messageId?.isEmpty == false) ? messageId! : UUID().uuidString.lowercased()
                let text = ((params["text"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                if text.isEmpty {
                    responsePayload = ["ok": false, "error": "Message text is required."]
                } else {
                    var entry = threads[fromPmId] ?? PMHubThreadState()
                    entry.messages.append(PMHubChatMsg(id: resolvedId, role: "ROLE_USER", text: text, delivery: "sent"))
                    let reply = "已收到消息（iPhone 端当前作为客户端，暂不运行本地 Agent）。"
                    entry.messages.append(PMHubChatMsg(id: "\(resolvedId):a", role: "ROLE_AGENT", text: reply))
                    if entry.messages.count > 80 { entry.messages.removeFirst(entry.messages.count - 80) }
                    entry.lastSentAt = Date()
                    threads[fromPmId] = entry
                    responsePayload = [
                        "ok": true,
                        "result": ["messageId": resolvedId, "status": "completed", "reply": reply],
                    ]
                }
            case "pm.poll":
                responsePayload = ["ok": false, "error": "Message not found."]
            default:
                responsePayload = ["ok": false, "error": "Unsupported RPC method: \(method)"]
            }
        } catch {
            responsePayload = ["ok": false, "error": error.localizedDescription]
        }

        do {
            let respData = try JSONSerialization.data(withJSONObject: responsePayload)
            let replyBox = try PMHubCrypto.seal(privateKey: priv, fromPmId: selfPmId, toPublicKeySpki: box.fromPublicKey, payload: respData)
            let replyBoxData = try JSONEncoder().encode(replyBox)
            let replyBoxJson = (try JSONSerialization.jsonObject(with: replyBoxData)) as? [String: Any] ?? [:]
            sendWs(["type": "relay_reply", "reqId": reqId, "toPmId": fromPmId, "box": replyBoxJson])
        } catch {
            sendWs(["type": "relay_error", "reqId": reqId, "toPmId": fromPmId, "code": "invalid_relay"])
        }
    }

    private func callPeer(targetPmId: String, method: String, params: [String: Any]) async throws -> (transport: String, result: [String: Any]) {
        guard loggedIn, let priv = privateKey else { throw PMHubError.notSignedIn }
        var target = pms.first(where: { $0.pmId == targetPmId })
        if target == nil {
            await refreshPms()
            target = pms.first(where: { $0.pmId == targetPmId })
        }
        guard let target else { throw PMHubError.peerOffline }
        guard target.online else { throw PMHubError.peerOffline }

        let reqBytes = try JSONSerialization.data(withJSONObject: ["method": method, "params": params])
        let box = try PMHubCrypto.seal(privateKey: priv, fromPmId: selfPmId, toPublicKeySpki: target.publicKey, payload: reqBytes)
        let boxData = try JSONEncoder().encode(box)

        // Direct-first P2P (skip loopback addresses; cap probe count & wall time)
        var candidates = target.endpoints.filter { ep in
            guard let host = URL(string: ep)?.host?.lowercased() else { return false }
            return host != "127.0.0.1" && host != "localhost" && host != "::1"
        }
        if let ip = target.observedIp, let port = target.directPort {
            let candidate = "http://\(ip):\(port)"
            let lowerIp = ip.lowercased()
            if lowerIp != "127.0.0.1" && lowerIp != "localhost" && lowerIp != "::1" && !candidates.contains(candidate) {
                candidates.append(candidate)
            }
        }
        let directDeadline = Date().addingTimeInterval(2.5)
        for ep in candidates.prefix(3) {
            if Date() >= directDeadline { break }
            guard let url = URL(string: "\(ep)/p2p/v1/rpc") else { continue }
            var req = URLRequest(url: url, timeoutInterval: 1.5)
            req.httpMethod = "POST"
            req.setValue("application/json", forHTTPHeaderField: "content-type")
            req.setValue(target.pmId, forHTTPHeaderField: "x-pm-target")
            req.httpBody = boxData
            if let (data, resp) = try? await directSession.data(for: req),
               let http = resp as? HTTPURLResponse, http.statusCode == 200,
               let replyBox = try? JSONDecoder().decode(PMHubBox.self, from: data),
               replyBox.fromPmId == target.pmId,
               let opened = try? PMHubCrypto.open(privateKey: priv, box: replyBox),
               let json = (try? JSONSerialization.jsonObject(with: opened)) as? [String: Any] {
                guard (json["ok"] as? Bool) == true, let result = json["result"] as? [String: Any] else {
                    throw PMHubError.serverError((json["error"] as? String) ?? "Remote PM rejected request.")
                }
                return ("direct", result)
            }
        }

        // Fallback: Hub ciphertext relay (with explicit send-error and timeout handling)
        guard connected, let socket = wsTask else { throw PMHubError.relayOffline }
        let reqId = UUID().uuidString.lowercased()
        let boxJson = (try JSONSerialization.jsonObject(with: boxData)) as? [String: Any] ?? [:]
        let payload: [String: Any] = PMHubScope.scoped(["type": "relay", "reqId": reqId, "toPmId": target.pmId, "box": boxJson])
        guard let payloadData = try? JSONSerialization.data(withJSONObject: payload),
              let payloadText = String(data: payloadData, encoding: .utf8) else {
            throw PMHubError.invalidEnvelope
        }
        let timeoutSeconds: UInt64 = method == "pm.send" ? 35 : 10
        let replyBox: PMHubBox = try await withCheckedThrowingContinuation { cont in
            let timeoutTask = Task { @MainActor [weak self] in
                try? await Task.sleep(nanoseconds: timeoutSeconds * 1_000_000_000)
                guard let self, let entry = self.pendingRelays.removeValue(forKey: reqId) else { return }
                entry.cont.resume(throwing: PMHubError.serverError("Request timed out."))
            }
            pendingRelays[reqId] = (cont: cont, timeout: timeoutTask)
            socket.send(.string(payloadText)) { [weak self] error in
                guard error != nil else { return }
                Task { @MainActor in
                    guard let self, let entry = self.pendingRelays.removeValue(forKey: reqId) else { return }
                    entry.timeout.cancel()
                    entry.cont.resume(throwing: PMHubError.relayOffline)
                }
            }
        }
        let opened = try PMHubCrypto.open(privateKey: priv, box: replyBox)
        let json = (try? JSONSerialization.jsonObject(with: opened)) as? [String: Any] ?? [:]
        guard (json["ok"] as? Bool) == true, let result = json["result"] as? [String: Any] else {
            throw PMHubError.serverError((json["error"] as? String) ?? "Remote PM rejected request.")
        }
        return ("relay", result)
    }

    func pmContacts() -> [PMObject] {
        guard loggedIn else { return [] }
        return pms
            .filter { !isSelfPmId($0.pmId) && PMHubScope.isFlybotsPeer($0) }
            .map { PMHubScope.contactPayload(for: $0) }
    }

    func snapshotPayload(for contactId: String, existingContacts: [PMObject] = []) -> PMObject {
        let pmId = contactId.hasPrefix("hub:") ? String(contactId.dropFirst(4)) : contactId
        let allContacts = pmContacts() + existingContacts
        let entry = threads[pmId] ?? PMHubThreadState()
        let working = entry.activeMessageId != nil
        var threadView: PMObject = [
            "id": "hub:\(pmId)",
            "state": working ? "WORKING" : "COMPLETED",
            "messages": entry.messages.map { $0.toObject() },
            "cancelling": false,
        ]
        if working && !entry.activeTrace.isEmpty {
            threadView["trace"] = entry.activeTrace.map { $0.toObject() }
        }
        if working && !entry.partialReply.isEmpty {
            threadView["partialReply"] = entry.partialReply
        }
        if !entry.queue.isEmpty {
            threadView["queuedCount"] = entry.queue.count
        }
        var view: PMObject = [
            "contacts": allContacts,
            "conversation": ["contactId": "hub:\(pmId)", "threads": [threadView]] as PMObject,
        ]
        let finalNotice: String
        if !entry.notice.isEmpty {
            finalNotice = entry.notice
        } else if !entry.queue.isEmpty && !working {
            finalNotice = "Offline · \(entry.queue.count) queued (will send when online)"
        } else if !entry.transport.isEmpty {
            finalNotice = "P2P \(entry.transport)"
        } else {
            finalNotice = ""
        }
        if !finalNotice.isEmpty { view["notice"] = finalNotice }
        return view
    }

    private func updateDelivery(pmId: String, messageId: String, delivery: String, error: String? = nil) {
        guard var state = threads[pmId] else { return }
        if let idx = state.messages.firstIndex(where: { $0.id == messageId }) {
            state.messages[idx].delivery = delivery
            state.messages[idx].error = error
            threads[pmId] = state
        }
    }

    private func isTransientError(_ error: Error) -> Bool {
        if let hubErr = error as? PMHubError {
            switch hubErr {
            case .peerOffline, .relayOffline: return true
            case .serverError(let msg):
                return msg == "peer_offline" || msg == "Request timed out." || msg.lowercased().contains("offline")
            default: return false
            }
        }
        let lower = error.localizedDescription.lowercased()
        return lower.contains("offline") || lower.contains("timed out") || lower.contains("network")
    }

    private func drainAllQueuedPeers() {
        for (pmId, state) in threads where !state.queue.isEmpty && !state.workerRunning {
            if let peer = pms.first(where: { $0.pmId == pmId }), peer.online {
                ensureWorkerRunning(for: pmId)
            }
        }
    }

    private func ensureWorkerRunning(for pmId: String) {
        var state = threads[pmId] ?? PMHubThreadState()
        guard !state.workerRunning else { return }
        state.workerRunning = true
        threads[pmId] = state

        Task { @MainActor [weak self] in
            guard let self else { return }
            defer {
                var endState = self.threads[pmId] ?? PMHubThreadState()
                endState.workerRunning = false
                self.threads[pmId] = endState
            }
            while true {
                var cur = self.threads[pmId] ?? PMHubThreadState()
                guard !cur.queue.isEmpty else { break }

                let peerEntry = self.pms.first(where: { $0.pmId == pmId })
                if peerEntry?.online == false || (!self.connected && (peerEntry?.endpoints.isEmpty ?? true)) {
                    for q in cur.queue {
                        if let idx = cur.messages.firstIndex(where: { $0.id == q.submission }) {
                            cur.messages[idx].delivery = "queued"
                        }
                    }
                    cur.notice = "Offline · \(cur.queue.count) queued (will send when online)"
                    self.threads[pmId] = cur
                    self.notifyChatChanged(pmId: pmId)
                    break
                }

                let item = cur.queue.removeFirst()
                PMHubReconciler.beginActiveTurn(&cur, submission: item.submission)
                if let idx = cur.messages.firstIndex(where: { PMHubReconciler.isActiveUserMessage(cur, messageId: $0.id, submission: item.submission) }) {
                    cur.messages[idx].delivery = "sending"
                    cur.messages[idx].error = nil
                }
                self.threads[pmId] = cur
                self.persistQueues()
                self.notifyChatChanged(pmId: pmId)

                do {
                    var res = try await self.callPeer(targetPmId: pmId, method: "pm.send", params: ["messageId": item.submission, "text": item.text])
                    var st = self.threads[pmId] ?? PMHubThreadState()
                    st.transport = res.transport
                    st.lastSentAt = Date()
                    if let tid = res.result["taskId"] as? String, !tid.isEmpty { st.activeTaskId = tid }
                    let initialStatus = (res.result["status"] as? String) ?? ""
                    if initialStatus == "working" || initialStatus == "completed" { st.activeAcceptedByPeer = true }
                    let initialTrace = PMHubTraceItem.parseList(res.result["trace"])
                    if !initialTrace.isEmpty { st.activeTrace = initialTrace }
                    if let partial = res.result["partialReply"] as? String { st.partialReply = partial }
                    if initialStatus == "working" {
                        if let idx = st.messages.firstIndex(where: { PMHubReconciler.isActiveUserMessage(st, messageId: $0.id, submission: item.submission) }) {
                            st.messages[idx].delivery = "working"
                        }
                    }
                    self.threads[pmId] = st
                    self.notifyChatChanged(pmId: pmId)

                    let pollDeadline = Date().addingTimeInterval(600)
                    var transientErrorSince: Date?
                    while (res.result["status"] as? String) == "working", Date() < pollDeadline {
                        try? await Task.sleep(nanoseconds: 1_000_000_000)
                        let msgId = (res.result["messageId"] as? String) ?? item.submission
                        do {
                            res = try await self.callPeer(targetPmId: pmId, method: "pm.poll", params: ["messageId": msgId])
                            transientErrorSince = nil
                            var pollState = self.threads[pmId] ?? PMHubThreadState()
                            pollState.transport = res.transport
                            pollState.notice = ""
                            if let tid = res.result["taskId"] as? String, !tid.isEmpty { pollState.activeTaskId = tid }
                            let parsedTrace = PMHubTraceItem.parseList(res.result["trace"])
                            if !parsedTrace.isEmpty { pollState.activeTrace = parsedTrace }
                            if let partial = res.result["partialReply"] as? String { pollState.partialReply = partial }
                            self.threads[pmId] = pollState
                            self.notifyChatChanged(pmId: pmId)
                        } catch {
                            let now = Date()
                            if transientErrorSince == nil { transientErrorSince = now }
                            if now.timeIntervalSince(transientErrorSince!) > 45 {
                                throw error
                            }
                            var retryState = self.threads[pmId] ?? PMHubThreadState()
                            retryState.notice = "Reconnecting…"
                            self.threads[pmId] = retryState
                            self.notifyChatChanged(pmId: pmId)
                        }
                    }

                    var done = self.threads[pmId] ?? PMHubThreadState()
                    if let tid = res.result["taskId"] as? String, !tid.isEmpty { done.activeTaskId = tid }
                    let statusStr = (res.result["status"] as? String) ?? ""
                    if statusStr == "failed" {
                        let errMsg = (res.result["error"] as? String) ?? "Remote PM failed to answer."
                        if let idx = done.messages.firstIndex(where: { PMHubReconciler.isActiveUserMessage(done, messageId: $0.id, submission: item.submission) }) {
                            done.messages[idx].delivery = "failed"
                            done.messages[idx].error = errMsg
                        }
                        done.notice = errMsg
                    } else if let reply = res.result["reply"] as? String {
                        let rawFinalTrace = PMHubTraceItem.parseList(res.result["trace"])
                        PMHubReconciler.completeTurn(&done, submission: item.submission, reply: reply, rawTrace: rawFinalTrace)
                    } else if let err = res.result["error"] as? String {
                        if let idx = done.messages.firstIndex(where: { PMHubReconciler.isActiveUserMessage(done, messageId: $0.id, submission: item.submission) }) {
                            done.messages[idx].delivery = "failed"
                            done.messages[idx].error = err
                        }
                        done.notice = err
                    }
                    PMHubReconciler.resetActiveTurn(&done)
                    self.threads[pmId] = done
                    self.notifyChatChanged(pmId: pmId)
                } catch {
                    var errState = self.threads[pmId] ?? PMHubThreadState()
                    let matchedIdx = errState.messages.firstIndex(where: { PMHubReconciler.isActiveUserMessage(errState, messageId: $0.id, submission: item.submission) })
                    PMHubReconciler.resetActiveTurn(&errState)
                    if self.isTransientError(error) {
                        errState.queue.insert(item, at: 0)
                        if let idx = matchedIdx {
                            errState.messages[idx].delivery = "queued"
                            errState.messages[idx].error = nil
                        }
                        errState.notice = "Waiting for peer to reconnect · queued"
                        self.threads[pmId] = errState
                        self.persistQueues()
                        self.notifyChatChanged(pmId: pmId)
                        break
                    } else {
                        if let idx = matchedIdx {
                            errState.messages[idx].delivery = "failed"
                            errState.messages[idx].error = error.localizedDescription
                        }
                        errState.notice = error.localizedDescription
                        self.threads[pmId] = errState
                        self.notifyChatChanged(pmId: pmId)
                    }
                }
            }
        }
    }

    func handleChat(_ command: PMChatCommand, existingContacts: [PMObject]) async -> PMObject {
        let allContacts = pmContacts() + existingContacts
        guard let rawId = command.contactId else { return ["contacts": allContacts] }
        let pmId = rawId.hasPrefix("hub:") ? String(rawId.dropFirst(4)) : rawId
        var entry = threads[pmId] ?? PMHubThreadState()

        switch command.action {
        case .list:
            return ["contacts": allContacts]
        case .open, .refresh:
            do {
                let res = try await callPeer(targetPmId: pmId, method: "pm.history", params: ["limit": 40])
                var latest = threads[pmId] ?? entry
                latest.transport = res.transport
                latest.notice = ""
                if let list = res.result["messages"] as? [[String: Any]] {
                    let mapped: [PMHubChatMsg] = list.compactMap { item in
                        guard let id = item["id"] as? String, let text = item["text"] as? String else { return nil }
                        let role = (item["role"] as? String) == "user" ? "ROLE_USER" : "ROLE_AGENT"
                        return PMHubChatMsg(id: id, role: role, text: text)
                    }
                    let recentSend = latest.lastSentAt.map { Date().timeIntervalSince($0) < 15 } ?? false
                    if !mapped.isEmpty || latest.messages.isEmpty || !recentSend {
                        PMHubReconciler.mergeHistory(&latest, remote: mapped)
                    }
                }
                threads[pmId] = latest
            } catch {
                var latest = threads[pmId] ?? entry
                if isTransientError(error) {
                    latest.notice = !latest.queue.isEmpty
                        ? "Offline · \(latest.queue.count) queued (will send when online)"
                        : "Offline · messages will queue"
                } else {
                    latest.notice = error.localizedDescription
                }
                threads[pmId] = latest
            }
        case let .send(text, submission, _):
            if !entry.messages.contains(where: { $0.id == submission }) {
                let peerOnline = pms.first(where: { $0.pmId == pmId })?.online == true
                let immediate = peerOnline && entry.activeMessageId == nil && entry.queue.isEmpty
                entry.messages.append(PMHubChatMsg(
                    id: submission,
                    role: "ROLE_USER",
                    text: text,
                    delivery: immediate ? "sending" : "queued"
                ))
                entry.queue.append(PMHubQueuedSend(submission: submission, text: text, enqueuedAt: Date().timeIntervalSince1970))
                entry.lastSentAt = Date()
                threads[pmId] = entry
                persistQueues()
                ensureWorkerRunning(for: pmId)
            }
            return snapshotPayload(for: "hub:\(pmId)", existingContacts: existingContacts)
        case .cancel:
            break
        }
        return snapshotPayload(for: "hub:\(pmId)", existingContacts: existingContacts)
    }
}

@MainActor struct PMHubAccountSection: View {
    @ObservedObject var hub: PMHubStore
    let onOpen: (String) -> Void
    @State private var serverInput: String = PMHubStore.defaultServerUrl
    @State private var usernameInput: String = ""
    @State private var passwordInput: String = ""
    @State private var busy = false

    var body: some View {
        Section("Account PMs") {
            if !hub.errorMessage.isEmpty {
                Text(hub.errorMessage).font(.caption).foregroundStyle(.red)
            }
            if hub.loggedIn {
                HStack {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("\(hub.username) @ \(hub.serverUrl)").font(.subheadline.weight(.medium))
                        Text(hub.connected ? "Connected" : "Reconnecting…").font(.caption).foregroundStyle(.secondary)
                    }
                    Spacer()
                    Button("Refresh") { Task { await hub.refreshPms() } }
                }
                ForEach(hub.pms.filter { !hub.isSelfPmId($0.pmId) }) { pm in
                    Button { onOpen(pm.pmId) } label: {
                        HStack {
                            Circle()
                                .fill(pm.online ? Color.green : Color.orange)
                                .frame(width: 8, height: 8)
                            VStack(alignment: .leading) {
                                Text(pm.name)
                                Text(pm.online ? "\(pm.clientKind) · \(pm.hostname) · P2P" : "Offline · messages will queue")
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                            }
                        }
                    }
                }
                Button("Sign out", role: .destructive) { Task { await hub.logout() } }
            } else {
                TextField("Hub server", text: $serverInput)
                    .keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                TextField("Username", text: $usernameInput)
                    .textInputAutocapitalization(.never).autocorrectionDisabled()
                SecureField("Password (6+ chars)", text: $passwordInput)
                HStack {
                    Button("Register") {
                        busy = true
                        Task {
                            if await hub.register(serverUrl: serverInput, username: usernameInput, password: passwordInput) {
                                passwordInput = ""
                            }
                            busy = false
                        }
                    }.disabled(busy || usernameInput.trimmingCharacters(in: .whitespaces).isEmpty || passwordInput.count < 6)
                    Spacer()
                    Button("Sign in") {
                        busy = true
                        Task {
                            if await hub.login(serverUrl: serverInput, username: usernameInput, password: passwordInput) {
                                passwordInput = ""
                            }
                            busy = false
                        }
                    }.disabled(busy || usernameInput.trimmingCharacters(in: .whitespaces).isEmpty || passwordInput.count < 6)
                }
            }
        }
        .onAppear {
            if !hub.serverUrl.isEmpty { serverInput = hub.serverUrl }
        }
    }
}
