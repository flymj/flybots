// The Flybots account this device is signed in to: a person's own VoxLoom
// behind its account server (voxloom docs/account-server.md), the same one the
// desktop signs in to (src/main/account.ts, src/shared/account-server.ts).
//
// Security boundary:
//  - The password or sign-in code is entered in AccountSignInView and used for
//    one request. What stays is this device's own sign-in, in the Keychain. Neither, nor the
//    server's address, ever crosses the Capacitor bridge.
//  - The sign-in goes only to the origin it was made at, and only after that
//    origin says it is the same server (serverId). Redirects are refused.
//  - The page reaches only the Agent API routes a chat needs (`permits`).
//
// No UIKit here, so the whole file also runs outside an app.
import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

// MARK: - address and routes (pure)

enum AccountServer {
    static let apiPath = "/api/agent/v1"
    /// Where a VoxLoom's account server listens unless it was told otherwise.
    static let defaultPort = 47_825

    private static func invalid(_ message: String) -> QcaFailure {
        QcaFailure(code: "invalid_request", message: message, status: 0)
    }

    /// The internal networks the desktop accepts plain http for.
    static func isLanAddress(_ host: String) -> Bool {
        if host.contains(":") { return QcaIds.matches(host, "^f[cd][0-9a-f]{2}:") }
        let parts = host.split(separator: ".", omittingEmptySubsequences: false).map { Int($0) ?? -1 }
        guard QcaIds.matches(host, "^[0-9]{1,3}(\\.[0-9]{1,3}){3}\\z"), parts.allSatisfy({ $0 <= 255 }) else { return false }
        switch parts[0] {
        case 10, 11, 30, 33: return true
        case 172: return (16...31).contains(parts[1])
        case 192: return parts[1] == 168
        case 100: return (64...127).contains(parts[1])
        default: return false
        }
    }

    /// The origin to sign in to. Without a scheme, a numeric address of the
    /// internal network means http (and the usual port), anything else https.
    static func origin(_ text: String) throws -> String {
        let hint = invalid("Enter the full address, such as https://bots.example.com or http://192.168.1.20:47825. An address on the internet needs https.")
        let value = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !value.isEmpty, value.count <= 320 else { throw hint }
        let typed = QcaIds.matches(value, "^[A-Za-z][A-Za-z0-9+.-]*://")
        var address = typed ? value : "https://" + value
        if !typed, let host = hostOf(URLComponents(string: address)), isLanAddress(host) {
            address = "http://" + value
            if !QcaIds.matches(value, ":[0-9]+/?\\z") || value.hasSuffix("]") {
                address = (address.hasSuffix("/") ? String(address.dropLast()) : address) + ":\(defaultPort)"
            }
        }
        guard let parts = URLComponents(string: address), let scheme = parts.scheme?.lowercased(), let host = hostOf(parts),
              parts.user == nil, parts.password == nil, parts.query == nil, parts.fragment == nil,
              parts.path.isEmpty || parts.path == "/", parts.port.map({ (1...65_535).contains($0) }) ?? true else { throw hint }
        if scheme == "http" {
            let local = host == "localhost" || host == "127.0.0.1" || host == "::1" || isLanAddress(host)
                || host.hasSuffix(".local") || QcaIds.matches(host, "^[a-z0-9]([a-z0-9-]*[a-z0-9])?\\z") && !QcaIds.matches(host, "^[0-9]+\\z")
            if !local, QcaIds.matches(host, "\\.(lan|internal|home\\.arpa)\\z") {
                // iOS refuses plain http to these names; an address of the same server works.
                throw invalid("iOS does not allow http for this name. Enter the server's IP address instead, such as http://192.168.1.20:47825.")
            }
            guard local else { throw hint }
        } else if scheme != "https" { throw hint }
        let named = host.contains(":") ? "[" + host + "]" : host
        guard let port = parts.port, port != (scheme == "https" ? 443 : 80) else { return scheme + "://" + named }
        return scheme + "://" + named + ":\(port)"
    }

    /// Lowercased, without IPv6 brackets (Foundation versions differ on them).
    private static func hostOf(_ parts: URLComponents?) -> String? {
        guard let host = parts?.host?.trimmingCharacters(in: CharacterSet(charactersIn: "[]")).lowercased(),
              QcaIds.matches(host, "^([a-z0-9]([a-z0-9.-]*[a-z0-9])?|[0-9a-f:.]*:[0-9a-f:.]*)\\z") else { return nil }
        return host
    }

    /// The Agent API calls a chat needs, and nothing that configures an Agent,
    /// a model or another computer. The sign-in could do all of that.
    static func permits(method: String, path: String) -> Bool {
        guard path.utf8.count <= 2_048,
              QcaIds.matches(path, "^(/[A-Za-z0-9%_~.-]+)+(\\?[A-Za-z0-9%_~.=&-]*)?\\z"),
              !QcaIds.matches(path, "(?i)/\\.{1,2}(/|\\?|\\z)|%2e|%2f|%5c") else { return false }
        switch method {
        case "GET": return QcaIds.matches(path, "^/(meta|agents|conversations|conversations/[^/?]+/runs|runs/[^/?]+|runs/[^/?]+/events|runs/[^/?]+/artifacts/[^/?]+/content|changes/[^/?]+)(\\?|\\z)")
        case "POST": return QcaIds.matches(path, "^/(runs|runs/[^/?]+/(cancel|reply|approvals/[^/?]+)|changes/[^/?]+)\\z")
        default: return false
        }
    }
}

// MARK: - sign-in codes (pure)

/// What a signed-in computer shows, as a QR code and as text: where to sign in,
/// and a secret that works once. Made by voxloom src/account-server/codes.ts and
/// read by the desktop in src/main/sign-in-code.ts. For plain http on an IPv4
/// address and the usual port it is 16 characters (address, secret, check byte
/// in Crockford's base32), for any other server `https://HOST/#SECRET`.
enum AccountCode {
    private static let alphabet = Array("0123456789ABCDEFGHJKMNPQRSTVWXYZ")

    private static var invalid: QcaFailure {
        QcaFailure(code: "invalid_request", message: "This is not a complete sign-in code. Compare it with the one on your computer.", status: 0)
    }

    static func parse(_ text: String) throws -> (origin: String, secret: String) {
        guard text.count <= 400 else { throw invalid }
        let plain = String(text.unicodeScalars.filter { !CharacterSet.whitespacesAndNewlines.contains($0) }.map(Character.init))
        if let hash = plain.firstIndex(of: "#") {
            let secret = symbols(plain[plain.index(after: hash)...])
            guard secret.count == 8, secret.allSatisfy(alphabet.contains) else { throw invalid }
            return (try AccountServer.origin(String(plain[..<hash])), String(secret))
        }
        let code = symbols(plain[...])
        guard code.count == 16 else { throw invalid }
        var bytes = [UInt8](), held = 0, bits = 0
        for symbol in code {
            guard let value = alphabet.firstIndex(of: symbol) else { throw invalid }
            held = held << 5 | value
            bits += 5
            if bits >= 8 {
                bits -= 8
                bytes.append(UInt8(held >> bits))
                held &= (1 << bits) - 1
            }
        }
        let body = bytes.prefix(9), host = bytes.prefix(4).map(String.init).joined(separator: ".")
        guard A2aPin.sha256Hex(Data("flybots-sign-in-v1:".utf8) + Data(body)).hasPrefix(String(format: "%02x", bytes[9])),
              AccountServer.isLanAddress(host) else { throw invalid }
        // The secret is the 40 bits before the check byte.
        let number = bytes[4..<9].reduce(0) { $0 << 8 | Int($1) }
        return ("http://" + host + ":\(AccountServer.defaultPort)", String((0..<8).map { alphabet[number >> (35 - 5 * $0) & 31] }))
    }

    /// Case and dashes do not matter; O, I and L are read as the digits they look like.
    private static func symbols(_ text: Substring) -> [Character] {
        text.uppercased().compactMap { $0 == "-" ? nil : $0 == "O" ? "0" : $0 == "I" || $0 == "L" ? "1" : $0 }
    }
}

// MARK: - the sign-in

@MainActor
final class AccountSession {
    /// The botId that names this account on the shared request and stream calls.
    nonisolated static let botId = "account"

    static let signInAccount = "account-sign-in"
    static let deviceAccount = "account-device-id"
    private static let renewBefore: TimeInterval = 7 * 24 * 3_600
    /// How long an answer about the server's identity holds.
    private static let trusted: TimeInterval = 20

    struct Record: Codable, Equatable {
        let serverId: String
        let origin: String
        let name: String
        let username: String
        let userId: String
    }
    private struct SignIn: Codable {
        let token: String
        /// Unix milliseconds, as the server says it.
        let expiresAt: Double
    }

    private(set) var record: Record?
    private(set) var expired = false
    private let keys: SecretStore
    private let fileURL: URL
    private let deviceName: String
    private var checkedAt = Date.distantPast
    private var checking: Task<String, Error>?

    init(keys: SecretStore, deviceName: String, fileURL: URL? = nil) {
        self.keys = keys
        self.deviceName = deviceName
        if let fileURL { self.fileURL = fileURL } else {
            let dir = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
                .appendingPathComponent("Flybots", isDirectory: true)
            try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            self.fileURL = dir.appendingPathComponent("account.json")
        }
        record = (try? Data(contentsOf: self.fileURL)).flatMap { try? JSONDecoder().decode(Record.self, from: $0) }
    }

    /// What the page sees: names only.
    var view: [String: Any] {
        guard let record else { return ["state": "signed_out"] }
        return ["state": expired ? "expired" : "signed_in", "server": record.name, "username": record.username]
    }

    // MARK: signing in and out

    /// Signs in with the code that a computer of the account shows.
    func signIn(code: String) async throws {
        let (origin, secret) = try AccountCode.parse(code)
        let server = try await Self.server(at: origin)
        guard server.codes else {
            throw failure("The computer that keeps this account does not take sign-in codes yet. Update Flybots there, or use the address and password.")
        }
        try await enter(origin, server: (server.id, server.name), proof: ["code": secret])
    }

    /// Signs in with what a person typed.
    func signIn(address: String, username: String, password: String) async throws {
        let origin = try AccountServer.origin(address)
        let name = username.trimmingCharacters(in: .whitespacesAndNewlines)
        guard QcaIds.matches(name, "^[A-Za-z0-9][A-Za-z0-9._-]{0,63}\\z") else { throw failure("Enter the username of your Flybots account.") }
        guard !password.isEmpty, password.count <= 256 else { throw failure("Enter your password.") }
        let server = try await Self.server(at: origin)
        try await enter(origin, server: (server.id, server.name), proof: ["username": name, "password": password])
    }

    /// A sign-in to another server, or as somebody else, ends the one before.
    private func enter(_ origin: String, server: (id: String, name: String), proof: [String: Any]) async throws {
        let device = try deviceId()
        let label = String(deviceName.prefix(64)).trimmingCharacters(in: .whitespacesAndNewlines)
        // The server lists every sign-in as a computer. This one offers nothing
        // to work on: only a computer's own agent could turn that on.
        var body = proof
        body["computer"] = ["id": device, "name": label.isEmpty ? "iPhone" : label, "platform": "darwin", "arch": "arm64",
                            "hostname": "iphone", "user": "mobile", "home": "/var/mobile"]
        let answer = try await Self.ask(origin, "/api/auth/v1/devices", method: "POST", body: body)
        guard let token = answer["token"] as? String, Self.isToken(token), let expiresAt = (answer["expiresAt"] as? NSNumber)?.doubleValue,
              let user = answer["user"] as? [String: Any], let userId = user["userId"] as? String, !userId.isEmpty else {
            throw failure("The server's answer could not be read. Update Flybots on this device or on the server.")
        }
        do {
            if answer["visitor"] as? Bool == true {
                throw failure("This is a visitor account, which has no agents of its own. Use it in Flybots on a computer.")
            }
            let next = Record(serverId: server.id, origin: origin, name: server.name,
                              username: String(((user["username"] as? String) ?? (proof["username"] as? String) ?? "").prefix(64)), userId: userId)
            let secret = String(decoding: try JSONEncoder().encode(SignIn(token: token, expiresAt: expiresAt)), as: UTF8.self)
            let before = record, kept = try keys.string(for: Self.signInAccount), old = before == nil ? nil : try? held()
            try keys.set(secret, for: Self.signInAccount)
            do { try JSONEncoder().encode(next).write(to: fileURL, options: .atomic) } catch {
                // The new sign-in must never stand beside the record of another server.
                if let kept { try? keys.set(kept, for: Self.signInAccount) } else { try? keys.remove(Self.signInAccount) }
                throw failure("Could not save this account. Free device storage and try again.")
            }
            checking?.cancel()
            checking = nil
            record = next
            expired = false
            checkedAt = Date()
            if let before, let old, before.serverId != next.serverId || before.userId != next.userId {
                await Self.end(before.origin, old.token)
            }
        } catch {
            await Self.end(origin, token)
            throw error
        }
    }

    /// Ends the sign-in here, and on the server when it can be reached.
    func signOut() async throws {
        guard let before = record else { return }
        let old = try? held()
        try keys.remove(Self.signInAccount)
        try? FileManager.default.removeItem(at: fileURL)
        checking?.cancel()
        checking = nil
        record = nil
        expired = false
        guard let old, (try? await Self.server(at: before.origin))?.id == before.serverId else { return }
        await Self.end(before.origin, old.token)
    }

    // MARK: Agent API requests

    /// Builds one Agent API request from native state only.
    func request(method: String, path: String, body: String?, contentType: String?, lastEventId: String?) async throws -> URLRequest {
        guard AccountServer.permits(method: method, path: path) else { throw failure("Flybots on this device does not make this request.") }
        guard lastEventId.map({ QcaIds.matches($0, "^[0-9]{1,18}\\z") }) ?? true, contentType == nil || contentType == "application/json",
              body == nil || method == "POST", (body?.utf8.count ?? 0) <= 12 * 1024 * 1024 else {
            throw failure("The request is too large or not valid. Shorten the message or select fewer files.")
        }
        guard let record else { throw signedOut("Sign in to your Flybots account first.") }
        let token = try await verified()
        guard self.record == record, let url = URL(string: record.origin + AccountServer.apiPath + path) else {
            throw signedOut("The account changed. Open the conversation again.")
        }
        var request = URLRequest(url: url)
        request.httpMethod = method
        request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization")
        if let lastEventId { request.setValue(lastEventId, forHTTPHeaderField: "Last-Event-ID") }
        if let body {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = Data(body.utf8)
        }
        return request
    }

    /// Learns from an answer: a 401 to the sign-in still in use ended it, and a
    /// connection that failed may reach another server the next time.
    func observe(_ request: URLRequest, status: Int?) {
        guard let status else { checkedAt = .distantPast; return }
        guard status == 401, let current = try? held(),
              request.value(forHTTPHeaderField: "Authorization") == "Bearer " + current.token else { return }
        expired = true
    }

    /// The token, once the origin has proved to be the same server. Renewed
    /// while it is used, well before it ends.
    private func verified() async throws -> String {
        if expired { throw signedOut("Your sign-in on this device has ended. Sign in again.") }
        if let checking { return try await checking.value }
        if Date().timeIntervalSince(checkedAt) < Self.trusted { return try held().token }
        let task = Task { try await self.check() }
        checking = task
        defer { if checking == task { checking = nil } }
        return try await task.value
    }

    private func check() async throws -> String {
        guard let record else { throw signedOut("Sign in to your Flybots account first.") }
        let current = try held()
        guard try await Self.server(at: record.origin).id == record.serverId else {
            throw QcaFailure(code: "server_changed", message: "Another server answers at this address now, so your sign-in was not sent to it. If you moved the server, sign out and sign in again.", status: 0)
        }
        try Task.checkCancellation()
        var token = current.token
        if current.expiresAt / 1_000 - Date().timeIntervalSince1970 < Self.renewBefore {
            do {
                let answer = try await Self.ask(record.origin, "/api/auth/v1/devices/renew", method: "POST", token: token)
                try Task.checkCancellation()
                if let next = answer["token"] as? String, Self.isToken(next), let expiresAt = (answer["expiresAt"] as? NSNumber)?.doubleValue {
                    try keys.set(String(decoding: try JSONEncoder().encode(SignIn(token: next, expiresAt: expiresAt)), as: UTF8.self), for: Self.signInAccount)
                    token = next
                }
            } catch let error as QcaFailure where error.status == 401 {
                expired = true
                throw signedOut("Your sign-in on this device has ended. Sign in again.")
            } catch let error as QcaFailure where error.code != "cancelled" {
                // The sign-in in use still counts; the next check renews it.
            }
        }
        checkedAt = Date()
        return token
    }

    private func held() throws -> SignIn {
        guard let text = try keys.string(for: Self.signInAccount),
              let value = try? JSONDecoder().decode(SignIn.self, from: Data(text.utf8)), Self.isToken(value.token) else {
            expired = true
            throw signedOut("Your sign-in is missing on this device. Sign in again.")
        }
        return value
    }

    /// Made once. The Keychain keeps it when the app is installed again, so the
    /// same phone does not fill the account's list of computers.
    private func deviceId() throws -> String {
        if let known = try keys.string(for: Self.deviceAccount), QcaIds.matches(known, "^pc-[a-z0-9]{8,40}\\z") { return known }
        let id = "pc-" + UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased()
        try keys.set(id, for: Self.deviceAccount)
        return id
    }

    private func failure(_ message: String) -> QcaFailure { QcaFailure(code: "invalid_request", message: message, status: 0) }
    private func signedOut(_ message: String) -> QcaFailure { QcaFailure(code: "account_sign_in_required", message: message, status: 401) }

    // MARK: account server calls

    private static func isToken(_ value: String) -> Bool { QcaIds.matches(value, "^vlu_[A-Za-z0-9_-]{43}\\z") }

    private static func end(_ origin: String, _ token: String) async {
        _ = try? await ask(origin, "/api/auth/v1/devices/current", method: "DELETE", token: token)
    }

    private static func server(at origin: String) async throws -> (id: String, name: String, codes: Bool) {
        let answer = try await ask(origin, "/api/auth/v1/server")
        guard let id = answer["serverId"] as? String, QcaIds.matches(id, "^[a-f0-9-]{36}\\z"), let raw = answer["name"] as? String else { throw notAServer }
        let name = raw.components(separatedBy: .controlCharacters).joined(separator: " ").trimmingCharacters(in: .whitespaces)
        return (id, name.isEmpty ? "Flybots server" : String(name.prefix(80)), answer["codes"] as? Bool == true)
    }

    private static var notAServer: QcaFailure {
        QcaFailure(code: "invalid_request", message: "This address is not a Flybots sign-in server. Check it with whoever runs the server.", status: 0)
    }

    private static func ask(_ origin: String, _ path: String, method: String = "GET", token: String? = nil,
                            body: [String: Any]? = nil) async throws -> [String: Any] {
        guard let url = URL(string: origin + path) else { throw notAServer }
        var request = URLRequest(url: url, timeoutInterval: 20)
        request.httpMethod = method
        if let token { request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization") }
        if let body {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONSerialization.data(withJSONObject: body)
        }
        let http: HTTPURLResponse, data: Data
        do { (http, data) = try await A2aTransport.perform(request, pin: nil, maxBytes: 64 * 1024) } catch let error as QcaFailure {
            if error.code == "cancelled" { throw error }
            throw QcaFailure(code: "unavailable", message: "Could not reach the server. Check the address, and that this device is on a network that reaches it.", status: 0)
        }
        let answer = data.isEmpty ? [:] : (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
        guard (200..<300).contains(http.statusCode) else {
            throw refusal(http.statusCode, answer?["code"] as? String, signedIn: token != nil)
        }
        guard let answer else { throw notAServer }
        return answer
    }

    /// The server's refusals in words that say what to do.
    private static func refusal(_ status: Int, _ code: String?, signedIn: Bool) -> QcaFailure {
        let message: String
        switch (status, code) {
        case (401, _): message = signedIn ? "Your sign-in on this device has ended. Sign in again." : "The username or password is wrong."
        case (_, "rate_limited"), (429, _): message = "Too many attempts. Wait 15 minutes, then try again."
        case (_, "code_invalid"): message = "This sign-in code is wrong, used or too old. Show a new one on your computer."
        case (_, "too_many_computers"): message = "Too many computers are signed in to this account. Remove one in Flybots on a computer first."
        case (_, "account_unavailable"): message = "This account cannot be used on this server."
        case (500..., _): message = "The server is not available right now. Try again later."
        case (404, _), (300..<400, _): return notAServer
        default: message = "The server did not accept this request. Check the address, username and password."
        }
        return QcaFailure(code: status >= 500 ? "unavailable" : "invalid_request", message: message, status: status)
    }
}
