// Native A2A import (Task 2): parse the desktop Share connection string,
// store its key and certificate pin in the Keychain, and return only a bot
// view. The key and pin never cross the Capacitor bridge. The pure parser
// mirrors src/main/a2a-connection.ts readConnection (same shape, same https
// rule, pin required); the UIKit/AVFoundation entry points are compiled only
// where UIKit exists, so the parser runs in the Swift interpreter harness.
import Foundation
import CryptoKit
#if canImport(UIKit)
import UIKit
import AVFoundation
#endif

// MARK: - connection string (pure; mirrors desktop readConnection)

enum A2aConnection {
    struct Parsed {
        let botId: String
        let name: String
        let agentUrl: String
        let key: String
        let pin: String
    }

    static let maxTextLength = 8_192

    private static func invalid() -> QcaFailure {
        QcaFailure(code: "invalid_request",
                   message: "Copy a Flybots A2A connection from the Agent owner, then try again.", status: 0)
    }

    /// A QCA Forward agent-card URL pasted into the Share import is a real
    /// misuse: the card's RPC address hides in supportedInterfaces, it
    /// authenticates with the Qoder PAT and has no certificate pin, so the
    /// generic A2A path can only fail with a misleading error. Recognize both
    /// official hosts and point at Connect Qoder. Mirrors qcaForwardCardError
    /// in src/main/a2a-connection.ts.
    static func qcaForwardCardFailure(_ text: String) -> QcaFailure? {
        let value = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let url = URL(string: value), url.scheme?.lowercased() == "https",
              let host = url.host?.lowercased(),
              host == "api.qoder.com" || host == "api.qoder.com.cn" else { return nil }
        let path = url.path
        guard path.contains("/api/v1/forward/templates/"), path.hasSuffix("/a2a/agent-card.json") else { return nil }
        return QcaFailure(code: "qca_forward_card",
                          message: "This is a Qoder Cloud Agent card. Connect your Qoder account (Connect Qoder) and it appears as a QCA bot; the A2A paste entry is for Flybots Share connections.", status: 0)
    }

    static func parse(_ text: String) throws -> Parsed {
        guard text.count <= maxTextLength else { throw invalid() }
        if let card = qcaForwardCardFailure(text) { throw card }
        if (try? AccountCode.parse(text)) != nil {
            throw QcaFailure(code: "invalid_request", message: "This code signs in to your Flybots account. Open Accounts, choose Sign in, then scan it there.", status: 0)
        }
        guard let data = text.data(using: .utf8),
              let value = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              value["format"] as? String == "flybots.a2a.v1",
              let rawName = value["name"] as? String,
              let key = value["key"] as? String, QcaIds.matches(key, "^vlu_[A-Za-z0-9_-]{43}\\z"),
              let pin = value["pin"] as? String, QcaIds.matches(pin, "^[a-f0-9]{64}\\z") else { throw invalid() }
        let name = rawName.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty, name.count <= 80 else { throw invalid() }
        let agentUrl = try normalizedAgentUrl(value["agentUrl"])
        return Parsed(botId: botId(forAgentUrl: agentUrl), name: name, agentUrl: agentUrl, key: key, pin: pin)
    }

    /// Initial id only. A later move retains the original Keychain accounts.
    static func botId(forAgentUrl agentUrl: String) -> String {
        "a2a-" + String(A2aPin.sha256Hex(Data(agentUrl.utf8)).prefix(32))
    }

    static func isBotId(_ value: String) -> Bool { QcaIds.matches(value, "^a2a-[a-f0-9]{32}\\z") }

    static func agentPath(_ address: String) -> String? {
        guard let url = URLComponents(string: address), url.scheme == "https",
              url.user == nil, url.password == nil, url.query == nil, url.fragment == nil,
              QcaIds.matches(url.percentEncodedPath, "^/a2a/agents/[A-Za-z0-9_.-]{1,128}\\z"),
              url.path != "/a2a/agents/.", url.path != "/a2a/agents/.." else { return nil }
        return url.percentEncodedPath
    }

    /// Never let a replacement QR bind an existing conversation to another
    /// certificate. Only Flybots agent paths identify a peer across origins.
    static func destination(_ input: Parsed, records: [A2aStore.Record],
                            readPin: (String) throws -> String?) throws -> Parsed {
        let path = agentPath(input.agentUrl)
        var matches = [String]()
        for record in records {
            let exact = record.agentUrl == input.agentUrl
            guard exact || (path != nil && agentPath(record.agentUrl) == path) else { continue }
            let pinned = try readPin(record.id)
            guard pinned == input.pin else {
                if exact {
                    throw QcaFailure(code: "pin_mismatch",
                        message: "This address belongs to a different or missing certificate. Verify the new connection with its owner before removing the old Bot and importing again.", status: 0)
                }
                continue
            }
            if exact { return Parsed(botId: record.id, name: input.name, agentUrl: input.agentUrl, key: input.key, pin: input.pin) }
            matches.append(record.id)
        }
        guard matches.count <= 1 else {
            throw QcaFailure(code: "invalid_request", message: "Multiple Bots match this connection. Remove duplicate Bots and scan again.", status: 0)
        }
        // A moved peer can still own the id derived from a now-reused IP.
        var id = matches.first ?? input.botId
        if matches.isEmpty && records.contains(where: { $0.id == id }) {
            id = "a2a-" + UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased()
        }
        return Parsed(botId: id, name: input.name, agentUrl: input.agentUrl, key: input.key, pin: input.pin)
    }

    /// A request path is "" or starts with "/" — never a relative reference,
    /// never a protocol-relative "//host", never whitespace, a query or a
    /// fragment (the "?" refusal mirrors the TS shim's query rule).
    static func isValidPath(_ path: String) -> Bool {
        if path.isEmpty { return true }
        guard path.hasPrefix("/"), !path.hasPrefix("//"), path.count <= 2_048 else { return false }
        return !path.unicodeScalars.contains { $0.value <= 0x20 || $0.value == 0x7f || $0 == "\\" || $0 == "#" || $0 == "?" }
    }

    /// The desktop checkAgentUrl rule restricted to https (readConnection
    /// refuses http even for loopback): no userinfo, no query, no fragment,
    /// trailing slashes stripped exactly like `url.href.replace(/\/+$/, "")`.
    static func normalizedAgentUrl(_ raw: Any?) throws -> String {
        guard let text = raw as? String else { throw invalid() }
        let value = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !value.isEmpty, value.count <= 2_048 else { throw invalid() }
        guard !value.unicodeScalars.contains(where: { $0.value <= 0x20 || $0.value == 0x7f }),
              !value.contains("\\"), let url = URL(string: value) else { throw invalid() }
        guard url.scheme?.lowercased() == "https" else { throw invalid() }
        guard url.user == nil, url.password == nil else { throw invalid() }
        guard let host = url.host, !host.isEmpty else { throw invalid() }
        if let query = url.query, !query.isEmpty { throw invalid() }
        if let fragment = url.fragment, !fragment.isEmpty { throw invalid() }
        var normalized = url.absoluteString
        if let scheme = url.scheme, scheme != "https" {
            normalized = "https" + normalized.dropFirst(scheme.count)
        }
        while normalized.hasSuffix("/") { normalized.removeLast() }
        return normalized
    }
}

// An opaque handle lets the vendored SDK check a connection before saving it.
final class A2aReplacement {
    let id = "a2a-" + UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased()
    let candidate: A2aConnection.Parsed
    let previous: A2aStore.Record?
    private(set) var verified = false

    init(_ candidate: A2aConnection.Parsed, previous: A2aStore.Record? = nil) {
        self.candidate = candidate
        self.previous = previous
    }

    func permits(method: String, path: String, body: String?) -> Bool {
        if method == "GET" { return path == "/.well-known/agent-card.json" && body == nil }
        guard method == "POST", path.isEmpty, let body, body.utf8.count <= 2048,
              let rpc = try? JSONSerialization.jsonObject(with: Data(body.utf8)) as? [String: Any],
              rpc["method"] as? String == "ListTasks",
              let params = rpc["params"] as? [String: Any],
              params["contextId"] as? String == "flybots-key-check", params["pageSize"] as? Int == 1 else { return false }
        return true
    }

    func observeCheck(status: Int, data: Data) {
        verified = false
        guard (200..<300).contains(status),
              let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              object["error"] == nil, let result = object["result"] as? [String: Any],
              let tasks = result["tasks"] as? [[String: Any]],
              tasks.allSatisfy({ ($0["id"] as? String)?.isEmpty == false }) else { return }
        verified = true
    }
}

// MARK: - bot metadata (only non-secret records reach the file)

final class A2aStore {
    struct Record {
        let id: String
        let name: String
        let agentUrl: String
        let description: String
    }

    private var records: [String: Record] = [:]
    var replacement: A2aReplacement?
    private let fileURL: URL

    init() {
        let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        let dir = support.appendingPathComponent("Flybots", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        fileURL = dir.appendingPathComponent("a2a-bots.json")
        load()
    }

    func all() -> [Record] { records.keys.sorted().compactMap { records[$0] } }
    func record(_ id: String) -> Record? { records[id] }

    func replace(_ record: Record) throws {
        let old = records.updateValue(record, forKey: record.id)
        do { try save() } catch {
            records[record.id] = old
            throw QcaFailure(code: "unavailable", message: "Could not save this connection. Check available storage and try again.", status: 0)
        }
    }

    func remove(_ id: String) {
        if replacement?.candidate.botId == id { replacement = nil }
        records.removeValue(forKey: id)
        persist()
    }

    /// WHATWG `url.host` parity (desktop): brackets for IPv6, the explicit
    /// port unless it is the https default. Foundation's URL.host omits both.
    static func host(of agentUrl: String) -> String {
        guard let url = URL(string: agentUrl), let host = url.host, !host.isEmpty else { return "" }
        let named = host.contains(":") ? "[" + host + "]" : host
        if let port = url.port, port != 443 { return named + ":\(port)" }
        return named
    }

    /// The vendored client needs a stable URL to scope relative paths. Only
    /// native transport knows which physical endpoint the bot connects to.
    static func view(_ record: Record) -> [String: Any] {
        let path = A2aConnection.agentPath(record.agentUrl) ?? "/agent"
        return ["id": record.id, "kind": "a2a", "name": record.name, "host": "Bot " + record.id.suffix(8),
                "agentUrl": "https://\(record.id).invalid\(path)", "description": record.description, "streaming": false, "state": "ready"]
    }

    private func load() {
        guard let data = try? Data(contentsOf: fileURL),
              let raw = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let rows = raw["bots"] as? [[String: Any]] else { return }
        for row in rows {
            guard let id = row["id"] as? String, A2aConnection.isBotId(id),
                  let name = row["name"] as? String,
                  let agentUrl = row["agentUrl"] as? String else { continue }
            records[id] = Record(id: id, name: name, agentUrl: agentUrl, description: (row["description"] as? String) ?? "")
        }
    }

    private func persist() { try? save() }

    private func save() throws {
        let payload: [String: Any] = ["version": 1, "bots": all().map {
            ["id": $0.id, "name": $0.name, "agentUrl": $0.agentUrl, "description": $0.description]
        }]
        let data = try JSONSerialization.data(withJSONObject: payload)
        try data.write(to: fileURL, options: .atomic)
    }
}

#if canImport(UIKit)

// MARK: - import service

/// Parses and stores one connection; the result is a bot view only.
final class A2aImportService {
    private let store: A2aStore
    private let keys = KeychainStore.shared

    init(store: A2aStore) { self.store = store }

    func importConnection(_ text: String) throws -> [String: Any] {
        let parsed = try A2aConnection.destination(A2aConnection.parse(text), records: store.all()) { id in
            try self.keys.string(for: KeychainStore.a2aPinAccount(id))
        }
        let existing = store.record(parsed.botId)
        let record = A2aStore.Record(id: parsed.botId, name: parsed.name, agentUrl: parsed.agentUrl, description: existing?.description ?? "")
        let change = A2aReplacement(parsed, previous: existing)
        store.replacement = change
        let id = change.id
        DispatchQueue.main.asyncAfter(deadline: .now() + .seconds(75)) { [weak self] in
            if self?.store.replacement?.id == id { self?.store.replacement = nil }
        }
        return ["bot": A2aStore.view(record), "pendingId": id, "replacing": existing != nil]
    }

    func finish(_ id: String, accept: Bool) throws {
        let invalid = QcaFailure(code: "invalid_request", message: "The connection could not be verified. Ask the owner for a current connection and try again.", status: 0)
        guard let change = store.replacement, change.id == id else { throw invalid }
        store.replacement = nil
        guard accept else { return }
        let parsed = change.candidate
        guard change.verified else { throw invalid }
        let keyAccount = KeychainStore.a2aKeyAccount(parsed.botId)
        let pinAccount = KeychainStore.a2aPinAccount(parsed.botId)
        let previousKey = try keys.string(for: keyAccount)
        let previousPin = try keys.string(for: pinAccount)
        if change.previous != nil && previousPin != parsed.pin { throw invalid }
        var wroteKey = false
        var wrotePin = false
        do {
            if previousKey != parsed.key {
                try keys.set(parsed.key, for: keyAccount)
                wroteKey = true
            }
            if previousPin != parsed.pin {
                try keys.set(parsed.pin, for: pinAccount)
                wrotePin = true
            }
            try store.replace(A2aStore.Record(id: parsed.botId, name: parsed.name, agentUrl: parsed.agentUrl,
                                              description: change.previous?.description ?? ""))
        } catch {
            if wrotePin {
                if let previousPin { try? keys.set(previousPin, for: pinAccount) } else { try? keys.remove(pinAccount) }
            }
            if wroteKey {
                if let previousKey { try? keys.set(previousKey, for: keyAccount) } else { try? keys.remove(keyAccount) }
            }
            throw error
        }
    }

    func paste() throws -> [String: Any] {
        guard let text = UIPasteboard.general.string,
              !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            throw QcaFailure(code: "empty_pasteboard",
                             message: "The pasteboard has no text. Copy the connection from the Agent owner's Share dialog, then try again.", status: 0)
        }
        return try importConnection(text)
    }

    func remove(_ botId: String) throws {
        guard A2aConnection.isBotId(botId) else {
            throw QcaFailure(code: "invalid_request", message: "Invalid A2A agent id.", status: 0)
        }
        // Pin first, key second, and the store record only after both succeed:
        // a partial failure leaves the bot listed but unusable
        // (a2a_reimport_required), and a re-import restores key and pin in
        // place — never a half-deleted state that hides the bot.
        try keys.remove(KeychainStore.a2aPinAccount(botId))
        try keys.remove(KeychainStore.a2aKeyAccount(botId))
        store.remove(botId)
    }
}

// MARK: - QR scanner

/// Full-screen QR scanner. Delivers the first readable QR string exactly once;
/// nil means the scan was cancelled or the camera could not start.
final class A2aScannerViewController: UIViewController, AVCaptureMetadataOutputObjectsDelegate {
    var onResult: ((String?) -> Void)?
    var hintText = "Point the camera at the Agent's connection QR."

    private let session = AVCaptureSession()
    /// startRunning/stopRunning block; one serial queue keeps a stop dispatched
    /// by viewDidDisappear strictly after an in-flight start, never concurrent.
    private let sessionQueue = DispatchQueue(label: "flybots.a2a.scanner.session", qos: .userInitiated)
    private lazy var previewLayer = AVCaptureVideoPreviewLayer(session: session)
    private var finished = false
    private var disappeared = false
    /// The result closure dismisses this controller and resumes the caller's
    /// continuation. Dismissing while the present is still in flight can
    /// swallow the dismiss completion, so delivery waits until viewDidAppear.
    private var appeared = false
    private var hasPendingResult = false
    private var pendingText: String?

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .black
        previewLayer.videoGravity = .resizeAspectFill
        previewLayer.frame = view.bounds
        view.layer.addSublayer(previewLayer)

        let hint = UILabel()
        hint.text = hintText
        hint.textColor = .white
        hint.textAlignment = .center
        hint.numberOfLines = 0
        hint.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(hint)
        let cancel = UIButton(type: .system)
        cancel.setTitle("Cancel", for: .normal)
        cancel.setTitleColor(.white, for: .normal)
        cancel.addTarget(self, action: #selector(cancelTapped), for: .touchUpInside)
        cancel.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(cancel)
        NSLayoutConstraint.activate([
            hint.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 24),
            hint.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -24),
            hint.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: 24),
            cancel.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            cancel.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor, constant: -24),
        ])

        guard let device = AVCaptureDevice.default(for: .video),
              let input = try? AVCaptureDeviceInput(device: device),
              session.canAddInput(input) else {
            finish(nil)
            return
        }
        session.addInput(input)
        let output = AVCaptureMetadataOutput()
        guard session.canAddOutput(output) else {
            finish(nil)
            return
        }
        session.addOutput(output)
        output.setMetadataObjectsDelegate(self, queue: .main)
        output.metadataObjectTypes = [.qr]
        // startRunning blocks; keep it off the main thread, and skip it once
        // the scan has finished or the view is already gone (finished and
        // disappeared are written on the main thread only; a stale read at
        // worst starts a session the queued stop below then stops).
        sessionQueue.async { [weak self, session] in
            guard self?.finished != true, self?.disappeared != true else { return }
            session.startRunning()
            // The scan may have finished (or the view disappeared) while
            // startRunning was in flight; stop here as well so the camera
            // never keeps running behind a closed screen.
            if self?.finished == true || self?.disappeared == true {
                session.stopRunning()
            }
        }
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        appeared = true
        deliverIfReady()
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        previewLayer.frame = view.bounds
    }

    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        disappeared = true
        // Unconditional: the session's running flag reads false while
        // startRunning is still in flight, and gating on it would leave the
        // camera running. The serial queue runs this stop after that start.
        sessionQueue.async { [session] in session.stopRunning() }
    }

    @objc private func cancelTapped() { finish(nil) }

    private func finish(_ text: String?) {
        guard !finished else { return }
        finished = true
        pendingText = text
        hasPendingResult = true
        deliverIfReady()
    }

    /// Invokes the result closure exactly once, and only after the scanner has
    /// fully appeared: the closure's dismiss then always runs its completion,
    /// so the caller's continuation resumes exactly once on every path
    /// (camera failure in viewDidLoad, Cancel, or a decoded QR).
    private func deliverIfReady() {
        guard appeared, hasPendingResult else { return }
        hasPendingResult = false
        let result = onResult
        onResult = nil
        let text = pendingText
        pendingText = nil
        result?(text)
    }

    func metadataOutput(_ output: AVCaptureMetadataOutput, didOutput metadataObjects: [AVMetadataObject], from connection: AVCaptureConnection) {
        guard let object = metadataObjects.first as? AVMetadataMachineReadableCodeObject,
              object.type == .qr, let text = object.stringValue, !text.isEmpty else { return }
        finish(text)
    }
}

#endif
