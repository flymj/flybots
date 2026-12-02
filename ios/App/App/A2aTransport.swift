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

    private let pin: String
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

    init(pin: String, maxBytes: Int = A2aTaskDelegate.maxResponseBytes, onChunk: ((Data) -> Void)? = nil) {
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
            complete?(.failure(QcaFailure(code: "unavailable",
                message: "The Agent did not respond (\(error.localizedDescription)). Check the network and the Agent, then retry.", status: 0)))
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
    private let keys = KeychainStore.shared
    var streams: [String: LiveStream] = [:]
    private let lock = NSLock()
    /// Builds a stream's session. Injectable so the harness can count builds
    /// and prove a refused duplicate never creates a session-delegate pair.
    var makeSession: (URLSessionConfiguration, URLSessionDelegate) -> URLSession = {
        URLSession(configuration: $0, delegate: $1, delegateQueue: nil)
    }
    /// Emits one a2aFrame payload; the plugin forwards it to the WebView.
    var onFrame: (([String: Any]) -> Void)?

    init(store: A2aStore) { self.store = store }

    private func invalid(_ message: String) -> QcaFailure {
        QcaFailure(code: "invalid_request", message: message, status: 0)
    }

    /// Builds the request from native state only: the stored address, the
    /// Keychain key and pin. Nothing credential-shaped arrives from the page.
    private func prepared(botId: String, path: String, method: String,
                          body: String?, contentType: String?) throws -> (request: URLRequest, pin: String) {
        guard A2aConnection.isBotId(botId) else { throw invalid("Invalid A2A agent id.") }
        guard A2aConnection.isValidPath(path) else { throw invalid("The request path must be empty or start with '/'.") }
        guard ["GET", "POST", "PUT", "DELETE"].contains(method) else { throw invalid("Unsupported A2A request method.") }
        guard let record = store.record(botId) else {
            throw QcaFailure(code: "not_found", message: "This A2A agent is not on this device. Import its connection again.", status: 0)
        }
        guard let key = try keys.string(for: KeychainStore.a2aKeyAccount(botId)), !key.isEmpty,
              let pin = try keys.string(for: KeychainStore.a2aPinAccount(botId)), !pin.isEmpty else {
            throw QcaFailure(code: "a2a_reimport_required", message: "This agent's key is missing on this device. Import its connection again.", status: 0)
        }
        // The URL is rebuilt here from the stored address; a validated path can
        // never move the request to another origin.
        guard let url = URL(string: record.agentUrl + path),
              url.scheme?.lowercased() == "https",
              let stored = URL(string: record.agentUrl),
              url.host == stored.host, url.port == stored.port else {
            throw invalid("The A2A request could not be formed. Re-import the connection.")
        }
        var request = URLRequest(url: url)
        request.httpMethod = method
        request.setValue("Bearer " + key, forHTTPHeaderField: "Authorization")
        // The vendored wire implements A2A 1.0 only. The shim never forwards
        // the card's declared version (a "0.3" would be refused with JSON-RPC
        // -32009), so the implemented version is attached here, on every
        // one-shot request and stream alike.
        request.setValue("1.0", forHTTPHeaderField: "A2A-Version")
        if let body, !body.isEmpty {
            guard body.utf8.count <= A2aTaskDelegate.maxResponseBytes else { throw invalid("The request body is too large (at most 8 MiB).") }
            let type = contentType ?? "application/json"
            guard type.count <= 200, !type.contains("\r"), !type.contains("\n") else { throw invalid("Invalid content type.") }
            request.setValue(type, forHTTPHeaderField: "Content-Type")
            request.httpBody = Data(body.utf8)
        }
        return (request, pin)
    }

    /// One bounded request. The result is status, headers and base64 body only.
    func request(botId: String, path: String, method: String,
                 body: String?, contentType: String?) async throws -> [String: Any] {
        let prepared = try prepared(botId: botId, path: path, method: method, body: body, contentType: contentType)
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 30
        let delegate = A2aTaskDelegate(pin: prepared.pin)
        let session = URLSession(configuration: config, delegate: delegate, delegateQueue: nil)
        let task = session.dataTask(with: prepared.request)
        defer { session.finishTasksAndInvalidate() }
        let http: HTTPURLResponse = try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<HTTPURLResponse, Error>) in
                delegate.onComplete = { continuation.resume(with: $0) }
                task.resume()
            }
        } onCancel: {
            task.cancel()
        }
        var headers: [String: String] = [:]
        for (name, value) in http.allHeaderFields {
            if let name = name as? String, let value = value as? String { headers[name] = value }
        }
        return ["status": http.statusCode, "headers": headers, "bodyBase64": delegate.bufferedData.base64EncodedString()]
    }

    /// Opens one SSE stream; bytes leave as a2aFrame chunks, then end or fail.
    func stream(botId: String, path: String, method: String,
                body: String?, contentType: String?, streamId: String) throws {
        guard QcaIds.matches(streamId, "^[A-Za-z0-9_-]{1,128}\\z") else { throw invalid("Invalid A2A stream id.") }
        // Refuse a duplicate id before anything is built: a URLSession retains
        // its delegate until invalidated, so a session built here and then
        // thrown away would leak the session-delegate pair.
        lock.lock()
        let alreadyOpen = streams[streamId] != nil
        lock.unlock()
        guard !alreadyOpen else { throw invalid("This A2A stream is already open.") }
        let prepared = try prepared(botId: botId, path: path, method: method, body: body, contentType: contentType)
        var request = prepared.request
        request.setValue("text/event-stream", forHTTPHeaderField: "Accept")
        let delegate = A2aTaskDelegate(pin: prepared.pin, maxBytes: A2aTaskDelegate.maxStreamBytes) { [weak self] chunk in
            self?.onFrame?(["streamId": streamId, "kind": "chunk", "chunkBase64": chunk.base64EncodedString()])
        }
        let config = URLSessionConfiguration.ephemeral
        // An established SSE tail may stay quiet for a long time; the run's own
        // cancel (or the app going away) is what ends it.
        config.timeoutIntervalForRequest = 3600
        config.timeoutIntervalForResource = 24 * 3600
        // Re-check under the same lock that inserts, so two concurrent opens
        // cannot both pass; the session and task are built only after it passes.
        lock.lock()
        guard streams[streamId] == nil else {
            lock.unlock()
            throw invalid("This A2A stream is already open.")
        }
        let session = makeSession(config, delegate)
        let task = session.dataTask(with: request)
        delegate.onComplete = { [weak self] result in
            guard let self else {
                // URLSession retains its delegate until invalidated; release
                // the session even when the transport is already gone.
                session.finishTasksAndInvalidate()
                return
            }
            // An explicit cancel already removed the entry: stay silent then.
            guard self.takeStream(streamId) != nil else { return }
            session.finishTasksAndInvalidate()
            switch result {
            case .success(let http):
                if (200..<300).contains(http.statusCode) {
                    self.onFrame?(["streamId": streamId, "kind": "end"])
                } else {
                    self.onFrame?(["streamId": streamId, "kind": "fail",
                                   "message": "The Agent returned HTTP \(http.statusCode). Check the agent and its key, then retry."])
                }
            case .failure(let failure):
                let message = (failure as? QcaFailure)?.message ?? failure.localizedDescription
                self.onFrame?(["streamId": streamId, "kind": "fail", "message": message])
            }
        }
        streams[streamId] = LiveStream(botId: botId, task: task, session: session)
        lock.unlock()
        task.resume()
    }

    private func takeStream(_ streamId: String) -> LiveStream? {
        lock.lock()
        defer { lock.unlock() }
        return streams.removeValue(forKey: streamId)
    }

    /// Tears down one stream's task; no further frames are emitted for it.
    func cancelStream(_ streamId: String) {
        guard let stream = takeStream(streamId) else { return }
        stream.task.cancel()
        stream.session.finishTasksAndInvalidate()
    }

    /// Removing a bot stops every stream that still carries its key.
    func cancelStreams(botId: String) {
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