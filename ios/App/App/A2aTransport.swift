// Native authenticated A2A transport (Task 2). The URL is rebuilt from the
// stored agentUrl plus a validated path; the Bearer key and the certificate
// pin are read from the Keychain here and attached here — neither ever
// crosses the Capacitor bridge. Redirects are refused, response bodies are
// bounded to 8 MiB (an SSE stream may accumulate up to 64 MiB), and SSE bytes
// leave as base64 a2aFrame chunks.
//
// Foundation only: the pure pin logic runs in the Swift interpreter harness
// (tests/a2a-native.test.ts) exactly as it runs on the device.
import Foundation
import CryptoKit
import Security

// MARK: - certificate pin (pure)

enum A2aPin {
    static func sha256Hex(_ data: Data) -> String {
        SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }

    /// The connection pin is the desktop's certificate fingerprint256 (sha256
    /// of the whole DER certificate, src/main/a2a-connection.ts). A sha256 of
    /// the SubjectPublicKeyInfo is accepted as well; both identify exactly the
    /// presented leaf certificate, and neither falls back to unpinned TLS.
    static func matches(certificateDER: Data, pin: String) -> Bool {
        let expected = pin.lowercased()
        guard expected.count == 64 else { return false }
        if sha256Hex(certificateDER) == expected { return true }
        guard let spki = subjectPublicKeyInfo(certificateDER) else { return false }
        return sha256Hex(spki) == expected
    }

    /// Walks Certificate -> TBSCertificate -> subjectPublicKeyInfo and returns
    /// its full DER encoding (tag, length, content), or nil for anything malformed.
    static func subjectPublicKeyInfo(_ der: Data) -> Data? {
        var reader = DerReader(bytes: [UInt8](der))
        guard let certificate = reader.element(), certificate.tag == 0x30 else { return nil }
        var tbsReader = DerReader(bytes: Array(reader.bytes[certificate.content]))
        guard let tbs = tbsReader.element(), tbs.tag == 0x30 else { return nil }
        var inner = DerReader(bytes: Array(tbsReader.bytes[tbs.content]))
        // [0] EXPLICIT version is optional; then serialNumber, signature,
        // issuer, validity and subject precede subjectPublicKeyInfo.
        if inner.peekTag() == 0xA0 { guard inner.element() != nil else { return nil } }
        for _ in 0..<5 { guard inner.element() != nil else { return nil } }
        guard let spki = inner.element(), spki.tag == 0x30 else { return nil }
        return Data(inner.bytes[spki.full])
    }

    /// Minimal DER reader: definite lengths only, every element bounds-checked.
    private struct DerReader {
        let bytes: [UInt8]
        var index = 0

        func peekTag() -> UInt8? { index < bytes.count ? bytes[index] : nil }

        mutating func element() -> (tag: UInt8, full: Range<Int>, content: Range<Int>)? {
            let start = index
            guard let tag = peekTag() else { return nil }
            index += 1
            guard index < bytes.count else { return nil }
            var length = Int(bytes[index])
            index += 1
            if length & 0x80 != 0 {
                let count = length & 0x7f
                guard count >= 1, count <= 4, index + count <= bytes.count else { return nil }
                length = 0
                for _ in 0..<count {
                    length = (length << 8) | Int(bytes[index])
                    index += 1
                }
            }
            guard length >= 0, index + length <= bytes.count else { return nil }
            let content = index..<(index + length)
            index += length
            return (tag, start..<index, content)
        }
    }
}

// The SDK checks origins before fetching. Map only attachment URL fields from
// the pinned peer to the synthetic origin, never text or binary file contents.
final class A2aArtifactMapper {
    private let origins: [URL]
    private let synthetic: String
    private var pending = Data()

    init(bot: String, stored: String?, routed: URL?) {
        origins = [stored.flatMap(URL.init(string:)), routed].compactMap { $0 }
        synthetic = "https://\(bot).invalid"
    }

    func json(_ data: Data) -> Data {
        guard data.range(of: Data("artifacts".utf8)) != nil || data.range(of: Data("\"url\"".utf8)) != nil,
              let object = try? JSONSerialization.jsonObject(with: data) else { return data }
        var changed = false
        func map(_ value: Any) -> Any {
            if let array = value as? [Any] { return array.map(map) }
            guard let dict = value as? [String: Any] else { return value }
            var result = dict.mapValues(map)
            if let raw = dict["url"] as? String, raw.contains("/a2a/artifacts/") {
                changed = true
                result["url"] = ""
                if let url = URLComponents(string: raw), url.scheme?.lowercased() == "https", url.host != nil,
                   url.user == nil, url.password == nil, url.query == nil, url.fragment == nil,
                   origins.contains(where: { $0.host?.lowercased() == url.host?.lowercased() && ($0.port ?? 443) == (url.port ?? 443) }),
                   QcaIds.matches(url.percentEncodedPath, "^/a2a/artifacts/[A-Za-z0-9_-]{1,2033}\\z") {
                    result["url"] = synthetic + url.percentEncodedPath
                }
            }
            return result
        }
        let mapped = map(object)
        return changed ? ((try? JSONSerialization.data(withJSONObject: mapped, options: .withoutEscapingSlashes)) ?? data) : data
    }

    // URLSession chunks can split a JSON string or a UTF-8 scalar anywhere.
    func lines(_ chunk: Data, finish: Bool = false) -> Data {
        var output = Data()
        var start = chunk.startIndex
        func flush() {
            if pending.starts(with: "data:".utf8) {
                output.append(contentsOf: "data:".utf8)
                output.append(json(Data(pending.dropFirst(5))))
            } else { output.append(pending) }
            pending.removeAll()
        }
        while let end = chunk[start...].firstIndex(of: 10) {
            pending.append(chunk[start..<end])
            flush()
            output.append(10)
            start = end + 1
        }
        pending.append(chunk[start...])
        if finish { flush() }
        return output
    }
}

// MARK: - per-task delegate (pinning, redirect refusal, bounded body)

/// One delegate per task. URLSession serializes its callbacks on the session's
/// delegate queue, so the callback state below needs no further locking. The
/// onComplete slot is the exception: it is written from the calling thread and
/// read from the delegate queue, so it carries its own lock.
final class A2aTaskDelegate: NSObject, URLSessionDataDelegate {
    static let maxResponseBytes = 8 * 1024 * 1024
    /// A long-lived SSE tail legitimately accumulates far more than one
    /// response body; it is cut off only past this cumulative cap.
    static let maxStreamBytes = 64 * 1024 * 1024

    /// Nil for the account server, which the system's own certificate checks authenticate.
    private let pin: String?
    private let maxBytes: Int
    private let onChunk: ((Data) -> Void)?
    private var buffer = Data()
    private var received = 0
    private var response: HTTPURLResponse?
    private var pinRejected = false
    private var overflow = false
    private var completed = false
    /// Set before task.resume(); called exactly once from didCompleteWithError.
    /// Guarded by its own lock: the writer runs on the calling thread, the
    /// reader on the session's delegate queue.
    private let completeLock = NSLock()
    private var _onComplete: ((Result<HTTPURLResponse, Error>) -> Void)?
    var onComplete: ((Result<HTTPURLResponse, Error>) -> Void)? {
        get { completeLock.lock(); defer { completeLock.unlock() }; return _onComplete }
        set { completeLock.lock(); defer { completeLock.unlock() }; _onComplete = newValue }
    }

    init(pin: String?, maxBytes: Int = A2aTaskDelegate.maxResponseBytes, onChunk: ((Data) -> Void)? = nil) {
        self.pin = pin
        self.maxBytes = maxBytes
        self.onChunk = onChunk
        super.init()
    }

    var bufferedData: Data { buffer }

    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil) // a redirect must never carry the key to another origin
    }

    func urlSession(_ session: URLSession, task: URLSessionTask,
                    didReceive challenge: URLAuthenticationChallenge,
                    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        guard challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust,
              let trust = challenge.protectionSpace.serverTrust else {
            completionHandler(.performDefaultHandling, nil)
            return
        }
        guard let pin else {
            completionHandler(.performDefaultHandling, nil)
            return
        }
        // The out-of-band pin replaces CA evaluation: only the pinned leaf
        // certificate authenticates this connection, never the system trust store.
        guard let chain = SecTrustCopyCertificateChain(trust) as? [SecCertificate],
              let leaf = chain.first,
              A2aPin.matches(certificateDER: SecCertificateCopyData(leaf) as Data, pin: pin) else {
            pinRejected = true
            completionHandler(.cancelAuthenticationChallenge, nil)
            return
        }
        completionHandler(.useCredential, URLCredential(trust: trust))
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask,
                    didReceive response: URLResponse,
                    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        self.response = response as? HTTPURLResponse
        completionHandler(.allow)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        received += data.count
        if received > maxBytes {
            overflow = true
            dataTask.cancel()
            return
        }
        if let onChunk { onChunk(data) } else { buffer.append(data) }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        guard !completed else { return }
        completed = true
        let complete = onComplete
        if pinRejected {
            complete?(.failure(QcaFailure(code: "pin_mismatch",
                message: "The Agent certificate changed or does not match the connection. Ask its owner for a new connection.", status: 0)))
            return
        }
        if overflow {
            let limit = maxBytes / (1024 * 1024)
            let message = onChunk != nil
                ? "The Agent's stream exceeded \(limit) MiB and was cut off. Reopen the stream to continue."
                : "The Agent's response exceeded \(limit) MiB and was cut off. Try a smaller request."
            complete?(.failure(QcaFailure(code: "response_too_large", message: message, status: 0)))
            return
        }
        if let error {
            let code: String
            // URLSession bridges through NSError. A direct Swift URLError
            // cast can fail even for NSURLErrorNetworkConnectionLost.
            let native = error as NSError
            switch native.domain == NSURLErrorDomain ? URLError.Code(rawValue: native.code) : nil {
            case .cancelled: code = "cancelled"
            case .networkConnectionLost, .timedOut, .cannotFindHost, .cannotConnectToHost,
                 .dnsLookupFailed, .notConnectedToInternet, .internationalRoamingOff, .dataNotAllowed:
                code = "unavailable"
            default: code = "transport_error"
            }
            complete?(.failure(QcaFailure(code: code,
                message: "The Agent connection failed (\(error.localizedDescription)). Check the network and the Agent, then retry.", status: 0)))
            return
        }
        guard let response else {
            complete?(.failure(QcaFailure(code: "unavailable",
                message: "The Agent did not respond. Check the network and the Agent, then retry.", status: 0)))
            return
        }
        complete?(.success(response))
    }
}

// MARK: - transport

final class A2aTransport {
    /// Internal rather than private so the interpreter harness
    /// (tests/a2a-native.test.ts) can seed a live entry; the app target alone
    /// compiles this file.
    struct LiveStream {
        let botId: String
        let task: URLSessionTask
        let session: URLSession
    }

    private let store: A2aStore
    /// The signed-in account shares these calls under one reserved bot id.
    private let account: AccountSession?
    private let keys = KeychainStore.shared
    var streams: [String: LiveStream] = [:]
    private let lock = NSLock()
    @MainActor private var opening: [String: (botId: String, reservation: UUID)] = [:]
    @MainActor private var routes: [String: (address: String, host: String)] = [:]
    /// Builds a stream's session. Injectable so the harness can count builds
    /// and prove a refused duplicate never creates a session-delegate pair.
    var makeSession: (URLSessionConfiguration, URLSessionDelegate) -> URLSession = {
        URLSession(configuration: $0, delegate: $1, delegateQueue: nil)
    }
    /// Emits one a2aFrame payload; the plugin forwards it to the WebView.
    var onFrame: (([String: Any]) -> Void)?

    init(store: A2aStore, account: AccountSession? = nil) {
        self.store = store
        self.account = account
    }

    private func invalid(_ message: String) -> QcaFailure {
        QcaFailure(code: "invalid_request", message: message, status: 0)
    }

    /// Builds the request from native state only: the stored address, the
    /// Keychain key and pin. Nothing credential-shaped arrives from the page.
    private func prepared(botId: String, path: String, method: String,
                          body: String?, contentType: String?, change: A2aReplacement?) throws -> (request: URLRequest, pin: String) {
        guard A2aConnection.isBotId(botId) else { throw invalid("Invalid A2A agent id.") }
        guard A2aConnection.isValidPath(path) else { throw invalid("The request path must be empty or start with '/'.") }
        guard ["GET", "POST", "PUT", "DELETE"].contains(method) else { throw invalid("Unsupported A2A request method.") }
        let record: A2aStore.Record
        let key: String
        let pin: String
        if let change {
            guard change.id == botId, change.permits(method: method, path: path, body: body) else {
                throw invalid("Only a connection check is allowed before saving a new key.")
            }
            let input = change.candidate
            record = A2aStore.Record(id: botId, name: input.name, agentUrl: input.agentUrl, description: "")
            key = input.key
            pin = input.pin
        } else {
            guard let stored = store.record(botId) else {
                throw QcaFailure(code: "not_found", message: "This A2A agent is not on this device. Import its connection again.", status: 0)
            }
            guard let savedKey = try keys.string(for: KeychainStore.a2aKeyAccount(botId)), !savedKey.isEmpty,
                  let savedPin = try keys.string(for: KeychainStore.a2aPinAccount(botId)), !savedPin.isEmpty else {
                throw QcaFailure(code: "a2a_reimport_required", message: "This agent's key is missing on this device. Import its connection again.", status: 0)
            }
            record = stored
            key = savedKey
            pin = savedPin
        }
        // The URL is rebuilt here from the stored address; a validated path can
        // never move the request to another origin.
        let artifact = path.hasPrefix("/a2a/artifacts/")
        var address = record.agentUrl + path
        if artifact {
            guard method == "GET", body == nil, change == nil,
                  QcaIds.matches(path, "^/a2a/artifacts/[A-Za-z0-9_-]+\\z"),
                  var parts = URLComponents(string: record.agentUrl), parts.user == nil, parts.password == nil,
                  parts.query == nil, parts.fragment == nil else { throw invalid("Invalid attachment request. Reopen the task.") }
            parts.path = path
            address = parts.string ?? ""
        }
        guard let url = URL(string: address),
              url.scheme?.lowercased() == "https",
              let stored = URL(string: record.agentUrl),
              url.host == stored.host, url.port == stored.port else {
            throw invalid("The A2A request could not be formed. Re-import the connection.")
        }
        var request = URLRequest(url: url)
        request.httpMethod = method
        if !artifact { request.setValue("Bearer " + key, forHTTPHeaderField: "Authorization") }
        // The vendored wire implements A2A 1.0 only. The shim never forwards
        // the card's declared version (a "0.3" would be refused with JSON-RPC
        // -32009), so the implemented version is attached here, on every
        // one-shot request and stream alike.
        request.setValue("1.0", forHTTPHeaderField: "A2A-Version")
        if let body, !body.isEmpty {
            if body.utf8.count > A2aTaskDelegate.maxResponseBytes {
                guard body.utf8.count <= 12 * 1024 * 1024, method == "POST",
                      let rpc = try? JSONSerialization.jsonObject(with: Data(body.utf8)) as? [String: Any], rpc["method"] as? String == "SendMessage",
                      let params = rpc["params"] as? [String: Any], let message = params["message"] as? [String: Any],
                      let parts = message["parts"] as? [[String: Any]], parts.contains(where: { $0["raw"] is String }) else {
                    throw invalid("The request is too large. Shorten the message or select fewer files.")
                }
            }
            let type = contentType ?? "application/json"
            guard type.count <= 200, !type.contains("\r"), !type.contains("\n") else { throw invalid("Invalid content type.") }
            request.setValue(type, forHTTPHeaderField: "Content-Type")
            request.httpBody = Data(body.utf8)
        }
        return (request, pin)
    }

    // Resolve before starting HTTP. Never replay an RPC after an ambiguous
    // failure. Only the host changes; URLSession re-checks the saved pin.
    @MainActor private func routed(botId: String, path: String, method: String,
                                   body: String?, contentType: String?, change: A2aReplacement? = nil) async throws -> (request: URLRequest, pin: String) {
        var value = try prepared(botId: botId, path: path, method: method, body: body, contentType: contentType, change: change)
        guard let address = change?.candidate.agentUrl ?? store.record(botId)?.agentUrl, let peer = A2aLanRoute(address, pin: value.pin) else { return value }
        let previous = routes[botId]
        let host = try await peer.resolve(last: previous?.address == address ? previous?.host : nil)
        try Task.checkCancellation()
        // Removal or re-import may have occurred while TLS was negotiating.
        guard store.replacement === change || change == nil else { throw invalid("The connection check expired. Scan again.") }
        let current = try prepared(botId: botId, path: path, method: method, body: body, contentType: contentType, change: change)
        guard current.pin == value.pin, current.request.url == value.request.url,
              current.request.value(forHTTPHeaderField: "Authorization") == value.request.value(forHTTPHeaderField: "Authorization"),
              let url = value.request.url, var parts = URLComponents(url: url, resolvingAgainstBaseURL: false) else {
            throw QcaFailure(code: "unavailable", message: "This connection changed. Reopen the Bot and try again.", status: 0)
        }
        parts.host = host
        guard let target = parts.url else { throw invalid("Could not form the Agent address. Import the connection again.") }
        if change == nil { routes[botId] = (address, host) }
        value.request.url = target
        return value
    }

    /// Runs one bounded request in a session of its own, which keeps nothing.
    static func perform(_ request: URLRequest, pin: String?, maxBytes: Int = A2aTaskDelegate.maxResponseBytes) async throws -> (HTTPURLResponse, Data) {
        let config = URLSessionConfiguration.ephemeral
        config.urlCredentialStorage = nil
        config.httpShouldSetCookies = false
        config.urlCache = nil
        config.timeoutIntervalForRequest = 120
        let delegate = A2aTaskDelegate(pin: pin, maxBytes: maxBytes)
        let session = URLSession(configuration: config, delegate: delegate, delegateQueue: nil)
        let task = session.dataTask(with: request)
        defer { session.finishTasksAndInvalidate() }
        let http: HTTPURLResponse = try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<HTTPURLResponse, Error>) in
                delegate.onComplete = { continuation.resume(with: $0) }
                task.resume()
            }
        } onCancel: {
            task.cancel()
        }
        return (http, delegate.bufferedData)
    }

    /// One request to the account's Agent API; its address and sign-in stay here.
    @MainActor
    private func accountRequest(_ account: AccountSession, path: String, method: String,
                                body: String?, contentType: String?) async throws -> [String: Any] {
        let request = try await account.request(method: method, path: path, body: body, contentType: contentType, lastEventId: nil)
        do {
            let (http, data) = try await Self.perform(request, pin: nil)
            account.observe(request, status: http.statusCode)
            return ["status": http.statusCode, "headers": ["content-type": http.mimeType ?? "application/json"], "bodyBase64": data.base64EncodedString()]
        } catch {
            account.observe(request, status: nil)
            throw error
        }
    }

    /// One bounded request. The result is status, headers and base64 body only.
    @MainActor
    func request(botId: String, path: String, method: String,
                 body: String?, contentType: String?) async throws -> [String: Any] {
        if let account, botId == AccountSession.botId {
            return try await accountRequest(account, path: path, method: method, body: body, contentType: contentType)
        }
        let change = store.replacement?.id == botId ? store.replacement : nil
        let prepared = try await routed(botId: botId, path: path, method: method, body: body, contentType: contentType, change: change)
        let (http, data) = try await Self.perform(prepared.request, pin: prepared.pin)
        if let change, method == "POST", store.replacement === change {
            change.observeCheck(status: http.statusCode, data: data)
        }
        if path.hasPrefix("/a2a/artifacts/") {
            guard !(300..<400).contains(http.statusCode) else { throw invalid("Attachment redirects are refused. Reopen the task.") }
            return ["status": http.statusCode, "headers": ["content-type": http.mimeType ?? "application/octet-stream"],
                    "bodyBase64": data.base64EncodedString()]
        }
        var headers: [String: String] = [:]
        for (name, value) in http.allHeaderFields {
            if let name = name as? String, let value = value as? String { headers[name] = value }
        }
        let mapper = A2aArtifactMapper(bot: botId, stored: store.record(botId)?.agentUrl, routed: prepared.request.url)
        return ["status": http.statusCode, "headers": headers, "bodyBase64": mapper.json(data).base64EncodedString()]
    }

    /// Opens one SSE stream; bytes leave as a2aFrame chunks, then end or fail.
    @MainActor
    func stream(botId: String, path: String, method: String,
                body: String?, contentType: String?, streamId: String, lastEventId: String? = nil) async throws {
        guard !path.hasPrefix("/a2a/artifacts/") else { throw invalid("Attachments cannot be streamed as events.") }
        guard QcaIds.matches(streamId, "^[A-Za-z0-9_-]{1,128}\\z") else { throw invalid("Invalid A2A stream id.") }
        // Refuse a duplicate id before anything is built: a URLSession retains
        // its delegate until invalidated, so a session built here and then
        // thrown away would leak the session-delegate pair.
        let alreadyOpen = lock.withLock { streams[streamId] != nil }
        guard !alreadyOpen, opening[streamId] == nil else { throw invalid("This A2A stream is already open.") }
        let reservation = UUID()
        opening[streamId] = (botId, reservation)
        defer { if opening[streamId]?.reservation == reservation { opening.removeValue(forKey: streamId) } }
        let signedIn = botId == AccountSession.botId ? account : nil
        var request: URLRequest
        var pin: String?
        if let signedIn {
            request = try await signedIn.request(method: method, path: path, body: body, contentType: contentType, lastEventId: lastEventId)
        } else {
            let prepared = try await routed(botId: botId, path: path, method: method, body: body, contentType: contentType)
            (request, pin) = (prepared.request, prepared.pin)
        }
        guard opening[streamId]?.reservation == reservation else { throw CancellationError() }
        request.setValue("text/event-stream", forHTTPHeaderField: "Accept")
        let sent = request
        // Only a peer's own attachment links need mapping; the account's API names artifacts by id.
        let mapper = signedIn == nil ? A2aArtifactMapper(bot: botId, stored: store.record(botId)?.agentUrl, routed: request.url) : nil
        let delegate = A2aTaskDelegate(pin: pin, maxBytes: A2aTaskDelegate.maxStreamBytes) { [weak self] chunk in
            let mapped = mapper?.lines(chunk) ?? chunk
            if !mapped.isEmpty { self?.onFrame?(["streamId": streamId, "kind": "chunk", "chunkBase64": mapped.base64EncodedString()]) }
        }
        let config = URLSessionConfiguration.ephemeral
        // Quiet or unreachable peers need a bounded wait. The SDK reconciles
        // via GetTask after a lost subscription, without resubmitting a message.
        config.timeoutIntervalForRequest = 90
        config.timeoutIntervalForResource = 24 * 3600
        // Main actor owns the reservation; delegate completions use the lock.
        let session = makeSession(config, delegate)
        let task = session.dataTask(with: sent)
        delegate.onComplete = { [weak self] result in
            guard let self else {
                // URLSession retains its delegate until invalidated; release
                // the session even when the transport is already gone.
                session.finishTasksAndInvalidate()
                return
            }
            // An explicit cancel already removed the entry: stay silent then.
            guard self.takeStream(streamId, matching: session) != nil else { return }
            session.finishTasksAndInvalidate()
            if let signedIn {
                let status = (try? result.get())?.statusCode
                Task { @MainActor in signedIn.observe(sent, status: status) }
            }
            switch result {
            case .success(let http):
                if (200..<300).contains(http.statusCode) {
                    let tail = mapper?.lines(Data(), finish: true) ?? Data()
                    if !tail.isEmpty { self.onFrame?(["streamId": streamId, "kind": "chunk", "chunkBase64": tail.base64EncodedString()]) }
                    self.onFrame?(["streamId": streamId, "kind": "end"])
                } else {
                    self.onFrame?(["streamId": streamId, "kind": "fail",
                                   "code": "http_\(http.statusCode)",
                                   "message": "The Agent returned HTTP \(http.statusCode). Check the agent and its key, then retry."])
                }
            case .failure(let failure):
                let detail = failure as? QcaFailure
                self.onFrame?(["streamId": streamId, "kind": "fail", "code": detail?.code ?? "transport_error",
                               "message": detail?.message ?? failure.localizedDescription])
            }
        }
        lock.withLock { streams[streamId] = LiveStream(botId: botId, task: task, session: session) }
        task.resume()
    }

    private func takeStream(_ streamId: String, matching: URLSession? = nil) -> LiveStream? {
        lock.lock()
        defer { lock.unlock() }
        if let matching, streams[streamId]?.session !== matching { return nil }
        return streams.removeValue(forKey: streamId)
    }

    /// Tears down one stream's task; no further frames are emitted for it.
    @MainActor func cancelStream(_ streamId: String) {
        opening.removeValue(forKey: streamId)
        guard let stream = takeStream(streamId) else { return }
        stream.task.cancel()
        stream.session.finishTasksAndInvalidate()
    }

    /// Removing a bot stops every stream that still carries its key.
    @MainActor func cancelStreams(botId: String) {
        opening = opening.filter { $0.value.botId != botId }
        routes.removeValue(forKey: botId)
        lock.lock()
        let matching = streams.filter { $0.value.botId == botId }
        for (id, _) in matching { streams.removeValue(forKey: id) }
        lock.unlock()
        for (_, stream) in matching {
            stream.task.cancel()
            stream.session.finishTasksAndInvalidate()
        }
    }
}
