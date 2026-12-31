import CryptoKit
import Foundation
import SwiftUI

struct PMHubPeerEntry: Codable, Identifiable, Equatable {
    let pmId: String
    let username: String
    let name: String
    let clientKind: String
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

private struct PMHubMessageItem: Codable {
    let id: String
    let role: String
    let text: String
    let createdAt: Int64?
}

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
    private var reconnectAttempt = 0
    private var pendingRelays: [String: (cont: CheckedContinuation<PMHubBox, Error>, timeout: Task<Void, Never>)] = [:]
    private var threads: [String: (messages: [[String: String]], transport: String, lastSentAt: Date?)] = [:]
    private let directSession: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 1.5
        config.timeoutIntervalForResource = 2.0
        config.waitsForConnectivity = false
        return URLSession(configuration: config)
    }()

    private init() {
        loadSession()
        NotificationCenter.default.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main) { [weak self] _ in
            Task { @MainActor in
                guard let self, self.loggedIn else { return }
                if !self.connected || self.wsTask == nil {
                    self.reconnectAttempt = 0
                    self.connectWebSocket()
                }
                await self.refreshPms()
            }
        }
        if loggedIn {
            connectWebSocket()
            Task { await refreshPms() }
        }
    }

    private func notifyChanged() {
        NotificationCenter.default.post(name: Self.didChangeNotification, object: nil)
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
            req.httpBody = try JSONSerialization.data(withJSONObject: [
                "username": rawUser.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(),
                "password": password,
            ])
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
            connectWebSocket()
            await refreshPms()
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
            if self.pms != decoded.pms {
                self.pms = decoded.pms
                notifyChanged()
            }
        } catch {
            // Keep last known PM list on transient failure.
        }
    }

    private func disconnectWebSocket() {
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
        task.resume()
        sendWs(["type": "auth", "token": token])
        let pubSpki = PMHubCrypto.spkiBase64URL(from: priv.publicKey)
        listen(task: task, pubSpki: pubSpki)
    }

    private func sendWs(_ payload: [String: Any]) {
        guard let wsTask, let data = try? JSONSerialization.data(withJSONObject: payload),
              let text = String(data: data, encoding: .utf8) else { return }
        wsTask.send(.string(text)) { _ in }
    }

    private func listen(task: URLSessionWebSocketTask, pubSpki: String) {
        task.receive { [weak self] result in
            Task { @MainActor in
                guard let self, self.wsTask === task else { return }
                switch result {
                case .failure:
                    self.connected = false
                    self.wsTask = nil
                    for (_, entry) in self.pendingRelays {
                        entry.timeout.cancel()
                        entry.cont.resume(throwing: PMHubError.relayOffline)
                    }
                    self.pendingRelays.removeAll()
                    self.scheduleReconnect()
                case .success(let message):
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
        if type == "authed" {
            connected = true
            reconnectAttempt = 0
            let previousPms = pms
            if let list = obj["pms"], let listData = try? JSONSerialization.data(withJSONObject: list),
               let decoded = try? JSONDecoder().decode([PMHubPeerEntry].self, from: listData) {
                pms = decoded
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
            if pms != previousPms { notifyChanged() }
        } else if type == "pms", let list = obj["pms"],
                  let listData = try? JSONSerialization.data(withJSONObject: list),
                  let decoded = try? JSONDecoder().decode([PMHubPeerEntry].self, from: listData) {
            if pms != decoded {
                pms = decoded
                notifyChanged()
            }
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
                        "id": item["id"] ?? UUID().uuidString.lowercased(),
                        "role": (item["role"] == "ROLE_USER" || item["role"] == "user") ? "user" : "assistant",
                        "text": item["text"] ?? "",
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
                    var entry = threads[fromPmId] ?? (messages: [], transport: "relay", lastSentAt: nil)
                    entry.messages.append(["id": resolvedId, "role": "ROLE_USER", "text": text])
                    let reply = "已收到消息（iPhone 端当前作为客户端，暂不运行本地 Agent）。"
                    entry.messages.append(["id": "\(resolvedId):a", "role": "ROLE_AGENT", "text": reply])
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
        let payload: [String: Any] = ["type": "relay", "reqId": reqId, "toPmId": target.pmId, "box": boxJson]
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
        return pms.filter { !isSelfPmId($0.pmId) }.map { pm in
            [
                "id": "hub:\(pm.pmId)",
                "name": pm.name,
                "fingerprint": pm.pmId,
                "state": pm.online ? "active" : "revoked",
                "status": "\(pm.clientKind) · \(pm.hostname) · P2P",
            ]
        }
    }

    func handleChat(_ command: PMChatCommand, existingContacts: [PMObject]) async -> PMObject {
        let allContacts = pmContacts() + existingContacts
        guard let rawId = command.contactId else { return ["contacts": allContacts] }
        let pmId = rawId.hasPrefix("hub:") ? String(rawId.dropFirst(4)) : rawId
        var entry = threads[pmId] ?? (messages: [], transport: "", lastSentAt: nil)
        var notice = ""

        switch command.action {
        case .list:
            return ["contacts": allContacts]
        case .open, .refresh:
            do {
                let res = try await callPeer(targetPmId: pmId, method: "pm.history", params: ["limit": 40])
                entry.transport = res.transport
                if let list = res.result["messages"] as? [[String: Any]] {
                    let mapped: [[String: String]] = list.compactMap { item in
                        guard let id = item["id"] as? String, let text = item["text"] as? String else { return nil }
                        let role = (item["role"] as? String) == "user" ? "ROLE_USER" : "ROLE_AGENT"
                        return ["id": id, "role": role, "text": text]
                    }
                    let recentSend = entry.lastSentAt.map { Date().timeIntervalSince($0) < 15 } ?? false
                    if !mapped.isEmpty || entry.messages.isEmpty || !recentSend {
                        entry.messages = mapped
                    }
                }
            } catch {
                notice = error.localizedDescription
            }
        case let .send(text, submission, _):
            entry.messages.append(["id": submission, "role": "ROLE_USER", "text": text])
            entry.lastSentAt = Date()
            threads[pmId] = entry
            do {
                var res = try await callPeer(targetPmId: pmId, method: "pm.send", params: ["messageId": submission, "text": text])
                entry.transport = res.transport
                let pollDeadline = Date().addingTimeInterval(60)
                while (res.result["status"] as? String) == "working", Date() < pollDeadline {
                    try? await Task.sleep(nanoseconds: 1_200_000_000)
                    let msgId = (res.result["messageId"] as? String) ?? submission
                    res = try await callPeer(targetPmId: pmId, method: "pm.poll", params: ["messageId": msgId])
                    entry.transport = res.transport
                }
                if let reply = res.result["reply"] as? String {
                    entry.messages.append(["id": "\(submission):a", "role": "ROLE_AGENT", "text": reply])
                    entry.lastSentAt = Date()
                } else if let err = res.result["error"] as? String {
                    notice = err
                }
            } catch {
                notice = error.localizedDescription
            }
        case .cancel:
            break
        }
        threads[pmId] = entry
        let threadView: PMObject = [
            "id": "hub:\(pmId)",
            "state": "COMPLETED",
            "messages": entry.messages,
            "cancelling": false,
        ]
        var view: PMObject = [
            "contacts": allContacts,
            "conversation": ["contactId": "hub:\(pmId)", "threads": [threadView]] as PMObject,
        ]
        let finalNotice = !notice.isEmpty ? notice : (!entry.transport.isEmpty ? "P2P \(entry.transport)" : "")
        if !finalNotice.isEmpty { view["notice"] = finalNotice }
        return view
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
                        VStack(alignment: .leading) {
                            Text(pm.name)
                            Text("\(pm.clientKind) · \(pm.hostname) · P2P").font(.caption).foregroundStyle(.secondary)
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
