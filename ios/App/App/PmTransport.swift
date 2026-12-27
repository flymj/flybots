// Outbound only. The relay sees routing metadata, never the invitation or task.
import Foundation
import CryptoKit
import CoreFoundation
import Security
import os

enum PMError: Error { case invalid, denied, offline, expired, storage, peerOffline, relayDenied, relayFull, clockSkew }
typealias PMObject = [String: Any]

extension Data {
    var pmURL: String {
        base64EncodedString().replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    }
    init(pmURL text: String, size: Int? = nil) throws {
        let value = text.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        guard let bytes = Data(base64Encoded: value + String(repeating: "=", count: (4 - value.count % 4) % 4)),
              size == nil || bytes.count == size, bytes.pmURL == text else { throw PMError.invalid }
        self = bytes
    }
    var pmFingerprint: String {
        let hex = SHA256.hash(data: self).prefix(8).map { String(format: "%02x", $0) }
        return stride(from: 0, to: 8, by: 2).map { hex[$0] + hex[$0+1] }.joined(separator: "-")
    }
}

func pmObject(_ bytes: Data) throws -> PMObject {
    guard let object = try JSONSerialization.jsonObject(with: bytes) as? PMObject else { throw PMError.invalid }
    return object
}
func pmValidID(_ id: String) -> Bool {
    !id.isEmpty && id.utf8.count <= 128 && id.utf8.allSatisfy {
        (65...90).contains($0) || (97...122).contains($0) || (48...57).contains($0) || $0 == 45 || $0 == 95
    }
}

struct PMCard: Codable, Equatable {
    let tag, engineId, publicKey, agentId, id, name: String
    let expires: Int64
    var fingerprint: String { (try? Data(pmURL: publicKey, size: 32).pmFingerprint) ?? "" }

    // This only selects the importer. Even an unsupported PM version must
    // stay out of the HTTPS credential replacement path.
    static func isInvitation(_ text: String) -> Bool {
        text.trimmingCharacters(in: .whitespacesAndNewlines).hasPrefix("fly.pm.")
    }

    static func parse(_ invitation: String) throws -> (PMCard, String) {
        let prefix = "fly.pm.v1."
        guard invitation.hasPrefix(prefix), invitation.utf8.count <= 2048 else { throw PMError.invalid }
        let bytes = try Data(pmURL: String(invitation.dropFirst(prefix.count)))
        var raw = try pmObject(bytes)
        let card = try JSONDecoder().decode(PMCard.self, from: bytes)
        guard card.tag == "fly.pm.v1", card.engineId.hasPrefix("eng_"), card.engineId.count == 26,
              pmValidID(card.engineId), pmValidID(card.id), pmValidID(card.agentId),
              !card.name.isEmpty, card.name.utf16.count <= 80, !card.name.contains("\0"),
              let proof = raw.removeValue(forKey: "proof") as? String, raw.count == 7 else { throw PMError.invalid }
        let key = try Curve25519.Signing.PublicKey(rawRepresentation: Data(pmURL: card.publicKey, size: 32))
        let signed = try JSONSerialization.data(withJSONObject: raw, options: [.sortedKeys, .withoutEscapingSlashes])
        guard try key.isValidSignature(Data(pmURL: proof, size: 64), for: signed) else { throw PMError.invalid }
        guard card.expires > PMIdentity.now else { throw PMError.expired }
        return (card, proof)
    }
}

struct PMIdentity {
    let key: Curve25519.Signing.PrivateKey
    var publicKey: String { key.publicKey.rawRepresentation.pmURL }
    var engineId: String { "eng_" + Data(SHA256.hash(data: key.publicKey.rawRepresentation).prefix(16)).pmURL }
    var publicIdentity: String { #"{"engineId":"\#(engineId)","publicKey":"\#(publicKey)"}"# }
    static var now: Int64 { Int64(Date().timeIntervalSince1970 * 1000) }
    func sign(_ fields: [String]) throws -> String {
        try key.signature(for: Data(fields.joined(separator: "\n").utf8)).pmURL
    }
}

/// Only this fixed work-network preset may authenticate a self-signed leaf.
/// The SHA-256 binds the exact DER, including the IP SAN, serverAuth and validity.
enum PMWorkRelay {
    static let host = "30.21.200.104"
    static let port = 27443
    static let origin = "https://\(host):\(port)"
    static let endpoint = URL(string: "wss://\(host):\(port)/relay/v1/connect")!
    private static let pin = "acd5aab0bcaee246a070a08380a4eb69e1f1f5f69eaa6fb4d3b057d75d881e8a"
    static let health = URL(string: origin + "/relay/v1/health")!
    static func request() -> URLRequest {
        PMReadiness.anonymousRequest(health, timeout: 4)
    }
    static func acceptsHealth(_ data: Data, _ response: URLResponse) -> Bool {
        guard let http = response as? HTTPURLResponse, http.statusCode == 200, http.url == health,
              http.mimeType?.lowercased() == "application/json", data.count <= 4096,
              let object = try? pmObject(data), object.count == 1, let ok = object["ok"] as? NSNumber,
              CFGetTypeID(ok) == CFBooleanGetTypeID(), ok.boolValue else { return false }
        return true
    }
    static func check() async -> Bool {
        await PMReadiness.probe(request(), work104: true, accepts: acceptsHealth)
    }

    static func accepts(_ leaf: SecCertificate, at now: Date = Date()) -> Bool {
        let digest = SHA256.hash(data: SecCertificateCopyData(leaf) as Data)
        guard digest.map({ String(format: "%02x", $0) }).joined() == pin else { return false }
        if #available(iOS 18, macOS 15, *) {
            guard let start = SecCertificateCopyNotValidBeforeDate(leaf),
                  let end = SecCertificateCopyNotValidAfterDate(leaf) else { return false }
            return (start as Date) <= now && now <= (end as Date)
        }
        // iOS 17 lacks the date accessors. Rotate these exact UTC bounds with the DER pin.
        return (1_798_363_519...1_829_899_519).contains(now.timeIntervalSince1970)
    }
}

final class PMNoRedirect: NSObject, URLSessionTaskDelegate {
    private let work104: Bool
    private let verified = OSAllocatedUnfairLock(initialState: false)
    init(work104: Bool = false) { self.work104 = work104 }
    var canRegister: Bool { !work104 || verified.withLock { $0 } }

    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) { completionHandler(nil) }

    func urlSession(_ session: URLSession, didReceive challenge: URLAuthenticationChallenge,
                    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        guard work104 else { completionHandler(.performDefaultHandling, nil); return }
        let space = challenge.protectionSpace
        guard !space.isProxy(), space.host == PMWorkRelay.host, space.port == PMWorkRelay.port,
              space.authenticationMethod == NSURLAuthenticationMethodServerTrust,
              let trust = space.serverTrust,
              let chain = SecTrustCopyCertificateChain(trust) as? [SecCertificate],
              let leaf = chain.first, PMWorkRelay.accepts(leaf)
        else { completionHandler(.cancelAuthenticationChallenge, nil); return }
        verified.withLock { $0 = true }
        completionHandler(.useCredential, URLCredential(trust: trust))
    }
}

struct PMReadinessGate {
    private var next = Date.distantPast
    mutating func reset() { next = .distantPast }
    mutating func shouldCheck(now: Date, retry: Bool) -> Bool {
        if retry { reset() }
        guard now >= next else { return false }
        next = now.addingTimeInterval(PMReadiness.retryInterval)
        return true
    }
}

/// Anonymous, fixed-origin discovery. A response can never choose a destination.
enum PMReadiness {
    static let url = URL(string: "https://voxloom.cloud.run/relay/v1/readiness")!
    static let retryInterval: TimeInterval = 300
    static func request() -> URLRequest {
        anonymousRequest(url, timeout: 5)
    }
    fileprivate static func anonymousRequest(_ url: URL, timeout: TimeInterval) -> URLRequest {
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: timeout)
        request.httpMethod = "GET"
        request.httpShouldHandleCookies = false
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        return request
    }
    static func accepts(_ data: Data, _ response: URLResponse) -> Bool {
        guard data.count <= 4096, let http = response as? HTTPURLResponse, http.statusCode == 200,
              http.url == url, http.mimeType?.lowercased() == "application/json",
              let object = try? pmObject(data), object.count == 3,
              let ready = object["ready"] as? NSNumber, CFGetTypeID(ready) == CFBooleanGetTypeID(), ready.boolValue,
              object["protocol"] as? String == "voxloom.pm-relay.v1",
              object["admission"] as? String == "signed-members.v1" else { return false }
        return true
    }
    static func check() async -> Bool {
        await probe(request(), work104: false, accepts: accepts)
    }
    fileprivate static func probe(_ request: URLRequest, work104: Bool,
                                  accepts: (Data, URLResponse) -> Bool) async -> Bool {
        guard !Task.isCancelled else { return false }
        let config = URLSessionConfiguration.ephemeral
        config.httpShouldSetCookies = false
        config.urlCredentialStorage = nil
        config.urlCache = nil
        config.timeoutIntervalForRequest = request.timeoutInterval
        config.timeoutIntervalForResource = request.timeoutInterval
        let delegate = PMNoRedirect(work104: work104)
        let session = URLSession(configuration: config, delegate: delegate, delegateQueue: nil)
        defer { session.invalidateAndCancel() }
        do {
            // URLSession's async byte stream can otherwise use its own task
            // delegate and reject the pinned work relay before we see trust.
            let (bytes, response) = try await session.bytes(for: request, delegate: delegate)
            var data = Data()
            for try await byte in bytes {
                guard data.count < 4096 else { return false }
                data.append(byte)
            }
            return delegate.canRegister && accepts(data, response)
        } catch { return false }
    }
}

/// A single foreground refresh serializes calls. Each RPC has fresh authenticated tunnel keys.
final class PMTransport {
    static let official = "https://voxloom.cloud.run"
    static func endpoint(_ origin: String, allowOfficial: Bool = false, work104: Bool = false) throws -> URL {
        if work104 {
            guard origin == PMWorkRelay.origin else { throw PMError.invalid }
            return PMWorkRelay.endpoint
        }
        if origin == official {
            guard allowOfficial else { throw PMError.offline }
            return URL(string: "wss://voxloom.cloud.run/relay/v1/connect")!
        }
        guard var u = URLComponents(string: origin), let host = u.host, !host.isEmpty,
              u.user == nil, u.password == nil, u.query == nil, u.fragment == nil,
              u.path == "" || u.path == "/", (1...65535).contains(u.port ?? 443),
              host.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: ".")) != "voxloom.cloud.run"
        else { throw PMError.invalid }
        switch u.scheme {
        case "https", "wss": u.scheme = "wss"
        case "http", "ws":
            guard ["127.0.0.1", "localhost", "[::1]"].contains(host) else { throw PMError.invalid }
            u.scheme = "ws"
        default: throw PMError.invalid
        }
        u.path = "/relay/v1/connect"
        guard let url = u.url else { throw PMError.invalid }
        return url
    }

    private let socket: URLSessionWebSocketTask
    private let session: URLSession
    private let delegate: PMNoRedirect
    private let me: PMIdentity
    init(_ identity: PMIdentity, origin: String, officialReady: Bool = false, work104: Bool = false) throws {
        let url = try Self.endpoint(origin, allowOfficial: officialReady, work104: work104)
        me = identity
        let config = URLSessionConfiguration.ephemeral
        config.httpShouldSetCookies = false
        config.urlCredentialStorage = nil
        config.timeoutIntervalForRequest = 10
        config.timeoutIntervalForResource = 30
        delegate = PMNoRedirect(work104: work104)
        session = URLSession(configuration: config, delegate: delegate, delegateQueue: nil)
        socket = session.webSocketTask(with: url)
        socket.maximumMessageSize = 512 * 1024
    }
    func close() {
        socket.cancel(with: .goingAway, reason: nil)
        session.invalidateAndCancel()
    }
    private func send(_ object: PMObject) async throws {
        let data = try JSONSerialization.data(withJSONObject: object)
        try await socket.send(.string(String(decoding: data, as: UTF8.self)))
    }
    private func read(_ type: String) async throws -> PMObject {
        guard case .string(let s) = try await socket.receive() else { throw PMError.offline }
        let object = try pmObject(Data(s.utf8))
        if object["type"] as? String == "error" {
            // Relay refusal is not an authenticated revocation by the PM.
            switch object["code"] as? String {
            case "peer_offline": throw PMError.peerOffline
            case "not_granted": throw PMError.relayDenied
            case "relay_full": throw PMError.relayFull
            case "clock_skew": throw PMError.clockSkew
            default: throw PMError.offline
            }
        }
        guard object["type"] as? String == type else { throw PMError.offline }
        return object
    }
    func connect() async throws {
        socket.resume()
        // Bound receive even when the network silently drops an established connection.
        DispatchQueue.global().asyncAfter(deadline: .now() + 25) { [weak socket] in socket?.cancel() }
        let hello = try await read("hello")
        // A missing trust challenge must not release the device identity.
        guard delegate.canRegister else { throw PMError.denied }
        guard let challenge = hello["challenge"] as? String, challenge.count == 43, pmValidID(challenge) else { throw PMError.invalid }
        let at = PMIdentity.now
        try await send(["type":"register", "engineId":me.engineId, "publicKey":me.publicKey, "at":at,
                        "signature":try me.sign(["voxloom.p2p-relay.register.v1", challenge, me.engineId, String(at)])])
        let registration = try await read("registered")
        guard registration["engineId"] as? String == me.engineId else { throw PMError.offline }
    }
    func post(_ card: PMCard, _ data: PMObject) async throws -> PMObject {
        let ephemeral = Curve25519.KeyAgreement.PrivateKey()
        let stream = "st_" + Data(SHA256.hash(data: ephemeral.publicKey.rawRepresentation).prefix(16)).pmURL
        let pub = ephemeral.publicKey.rawRepresentation.pmURL
        let at = PMIdentity.now
        let ids = [stream, me.engineId, card.engineId, pub]
        try await send(["type":"open", "to":card.engineId, "streamId":stream, "ephPub":pub, "at":at,
                        "signature":try me.sign(["voxloom.p2p.open.v1"] + ids + [String(at)])])
        let accept = try await read("accept")
        guard accept["streamId"] as? String == stream, accept["from"] as? String == card.engineId,
              accept["toPublicKey"] as? String == card.publicKey, let peer = accept["ephPub"] as? String,
              let signature = accept["signature"] as? String else { throw PMError.invalid }
        let key = try Curve25519.Signing.PublicKey(rawRepresentation: Data(pmURL: card.publicKey, size: 32))
        let signed = (["voxloom.p2p.accept.v1"] + ids + [peer]).joined(separator: "\n")
        guard try key.isValidSignature(Data(pmURL: signature, size: 64), for: Data(signed.utf8)) else { throw PMError.invalid }
        let shared = try ephemeral.sharedSecretFromKeyAgreement(with: .init(rawRepresentation: Data(pmURL: peer, size: 32)))
        guard shared.withUnsafeBytes({ $0.contains { $0 != 0 } }) else { throw PMError.invalid }
        let info = Data("voxloom.p2p.keys.v1\n\(me.engineId)\n\(card.engineId)".utf8)
        let keys = shared.hkdfDerivedSymmetricKey(using: SHA256.self, salt: Data(stream.utf8), sharedInfo: info,
                                                  outputByteCount: 64).withUnsafeBytes { Data($0) }
        let writeKey = SymmetricKey(data: keys.prefix(32)), readKey = SymmetricKey(data: keys.suffix(32))
        func nonce(_ direction: UInt8, _ seq: Int) throws -> AES.GCM.Nonce {
            var counter = UInt64(seq).bigEndian
            return try AES.GCM.Nonce(data: Data([direction,0,0,0]) + withUnsafeBytes(of: &counter) { Data($0) })
        }
        func aad(_ direction: Int, _ seq: Int, _ kind: Int) -> Data {
            Data("voxloom.p2p.frame.v1:\(stream):\(direction):\(seq):\(kind)".utf8)
        }
        let head: PMObject = ["method":"POST", "path":"/api/pm-link/v1/" + card.agentId,
                              "headers":["a2a-version":"1.0","content-type":"application/json"]]
        var body = data
        body["contactId"] = card.id
        let frames = try [JSONSerialization.data(withJSONObject: head), JSONSerialization.data(withJSONObject: body), Data()]
        for (seq, plain) in frames.enumerated() {
            let box = try AES.GCM.seal(plain, using: writeKey, nonce: nonce(0, seq), authenticating: aad(0, seq, seq+1))
            try await send(["type":"data","to":card.engineId,"streamId":stream,"kind":seq+1,"seq":seq,
                            "box":(box.ciphertext + box.tag).base64EncodedString()])
        }
        var result = Data()
        for seq in 0..<512 {
            let frame = try await read("data")
            guard frame["from"] as? String == card.engineId, frame["streamId"] as? String == stream,
                  frame["seq"] as? Int == seq, let kind = frame["kind"] as? Int, let raw = frame["box"] as? String,
                  let box = Data(base64Encoded: raw), box.count >= 16 else { throw PMError.invalid }
            let sealed = try AES.GCM.SealedBox(nonce: nonce(1, seq), ciphertext: box.dropLast(16), tag: box.suffix(16))
            let plain = try AES.GCM.open(sealed, using: readKey, authenticating: aad(1, seq, kind))
            if seq == 0 {
                guard kind == 10, let status = try pmObject(plain)["status"] as? Int else { throw PMError.invalid }
                if status == 403 { throw PMError.denied }
                guard status == 200 else { throw PMError.offline }
            } else if kind == 12 {
                guard plain.isEmpty else { throw PMError.invalid }
                return try pmObject(result)
            } else {
                guard kind == 11, result.count + plain.count <= 4 * 1024 * 1024 else { throw PMError.invalid }
                result.append(plain)
            }
        }
        throw PMError.invalid
    }
}
