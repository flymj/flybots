// Outbound only. The relay sees routing metadata, never the invitation or task.
import Foundation
import CryptoKit

enum PMError: Error { case invalid, denied, offline, expired, storage }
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
    static var now: Int64 { Int64(Date().timeIntervalSince1970 * 1000) }
    func sign(_ fields: [String]) throws -> String {
        try key.signature(for: Data(fields.joined(separator: "\n").utf8)).pmURL
    }
}

private final class PMNoRedirect: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) { completionHandler(nil) }
}

/// A single foreground refresh serializes calls. Each RPC has fresh authenticated tunnel keys.
final class PMTransport {
    static let official = "https://voxloom.cloud.run"
    static func endpoint(_ origin: String) throws -> URL {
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
    private let me: PMIdentity
    init(_ identity: PMIdentity, origin: String) throws {
        let url = try Self.endpoint(origin)
        me = identity
        let config = URLSessionConfiguration.ephemeral
        config.httpShouldSetCookies = false
        config.urlCredentialStorage = nil
        config.timeoutIntervalForRequest = 10
        config.timeoutIntervalForResource = 30
        session = URLSession(configuration: config, delegate: PMNoRedirect(), delegateQueue: nil)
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
        guard object["type"] as? String == type else { throw PMError.offline }
        return object
    }
    func connect() async throws {
        socket.resume()
        // Bound receive even when the network silently drops an established connection.
        DispatchQueue.global().asyncAfter(deadline: .now() + 25) { [weak socket] in socket?.cancel() }
        let hello = try await read("hello")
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
