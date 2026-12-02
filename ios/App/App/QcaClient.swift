// The native QCA Forward client and gateway service (Task 5).
//
// Security rules, mirroring the desktop main-process gateway:
//  - URLSession only ever reaches the two official origins, pinned below, and
//    only bounded Forward paths built from validated resource ids;
//  - the PAT is read from the Keychain here and attached here; it never
//    crosses the Capacitor bridge and is never logged;
//  - redirects are refused, so a response can never bounce the PAT elsewhere;
//  - submissions are idempotency keys: a 503 retry reuses the same body and key.
//
// Stream rules (same as desktop qca-shell.ts): one live stream per session,
// reconnect recovery is history FIRST from the durable complete-event cursor,
// then the SSE tail resumed with Last-Event-ID; an expired cursor rebuilds
// history, it is never reported as a deleted session; a 401 stops the region.
// An oversized SSE frame is never silently dropped: it forces the same
// history-first reconnect so the complete event is recovered over REST.
//
// Deployment target is iOS/iPadOS 17.0; nothing here requires iOS 18+.
import Foundation
import CryptoKit

// MARK: - regions and failures

enum QcaRegion: String {
    case global, cn

    var origin: String { self == .cn ? "https://api.qoder.com.cn" : "https://api.qoder.com" }

    static func parse(_ value: String?) -> QcaRegion? {
        switch value {
        case "global": return .global
        case "cn": return .cn
        default: return nil
        }
    }
}

struct QcaFailure: Error, LocalizedError {
    let code: String
    let message: String
    let status: Int
    var errorDescription: String? { message }
}

private func invalid(_ message: String) -> QcaFailure {
    QcaFailure(code: "invalid_request", message: message, status: 0)
}

// MARK: - bounded resource ids

enum QcaIds {
    // ASCII-only, exactly like the desktop gateway's JavaScript `\w` (which is
    // [A-Za-z0-9_] even with /u). NSRegularExpression's `\w` would also accept
    // Unicode letters, letting ids through that the desktop would reject.
    static func matches(_ value: String, _ pattern: String) -> Bool {
        value.range(of: pattern, options: .regularExpression) != nil
    }
    static func isSessionId(_ value: String) -> Bool { matches(value, "^sess_[A-Za-z0-9_-]{1,128}$") }
    static func isEventId(_ value: String) -> Bool { matches(value, "^evt_[A-Za-z0-9_-]{1,128}$") }
    static func isTemplateId(_ value: String) -> Bool { matches(value, "^tmpl_[A-Za-z0-9_-]{1,128}$") }
    static func isBotId(_ value: String) -> Bool { matches(value, "^qca-[A-Za-z0-9_-]{1,128}$") }
    static func isIdentityId(_ value: String) -> Bool { matches(value, "^[A-Za-z0-9_-]{1,128}$") }
}

struct QcaSessionModel {
    let id: String
    let effort: String?

    static let efforts = ["none", "low", "medium", "high", "xhigh", "max"]

    var jsObject: [String: String] {
        var value = ["model": id]
        if let effort { value["effort"] = effort }
        return value
    }

    static func reported(_ value: Any?, idKey: String) -> QcaSessionModel? {
        if idKey == "id", let id = value as? String, isModelId(id) {
            return QcaSessionModel(id: id, effort: nil)
        }
        guard let spec = value as? [String: Any], let id = spec[idKey] as? String, isModelId(id) else { return nil }
        let effort = (spec["effort"] as? String).flatMap { efforts.contains($0) ? $0 : nil }
        return QcaSessionModel(id: id, effort: effort)
    }

    static func isModelId(_ value: String) -> Bool {
        QcaIds.matches(value, "^[A-Za-z0-9_.-]{1,128}\\z")
    }
}

private struct QcaAvailableModel {
    let id: String
    let name: String
    let efforts: [String]

    var jsObject: [String: Any] {
        ["id": id, "name": name, "efforts": efforts.map { ["id": $0, "name": $0 == "xhigh" ? "Extra high" : $0.capitalized] }]
    }
}

/// encodeURIComponent-equivalent: the exact unreserved set the desktop gateway
/// leaves alone, so a cursor or resource id travels identically on both platforms.
private let queryComponentAllowed = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_.!~*'()")

func encodeQueryComponent(_ value: String) -> String {
    value.addingPercentEncoding(withAllowedCharacters: queryComponentAllowed) ?? value
}

// MARK: - event normalization (mirrors src/qca-ui/projection.ts normalizeQcaEvent)

enum QcaEventNormalizer {
    private static func record(_ value: Any?) -> [String: Any]? {
        value as? [String: Any]
    }

    private static func string(_ value: Any?) -> String? {
        guard let text = value as? String, !text.isEmpty else { return nil }
        return text
    }

    private static func contentText(_ content: Any?, isUserMessage: Bool = false) -> String {
        guard let blocks = content as? [Any] else { return "" }
        return blocks.map { block -> String in
            guard let part = record(block), part["type"] as? String == "text",
                  let text = part["text"] as? String else { return "" }
            if isUserMessage, let attachment = QcaAttachment.displayMountNotice(text) { return attachment }
            return text
        }.joined()
    }

    private static func firstDetail(_ values: [Any?]) -> String? {
        for value in values {
            if let text = value as? String, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return text }
        }
        return nil
    }

    private static func milliseconds(_ iso: Any?) -> Double {
        guard let text = iso as? String else { return 0 }
        let plain = ISO8601DateFormatter()
        plain.formatOptions = [.withInternetDateTime]
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let date = fractional.date(from: text) ?? plain.date(from: text) {
            return date.timeIntervalSince1970 * 1000
        }
        return 0
    }

    /// The evaluated permission when QCA established one; absence never guesses `allow`.
    private static func permission(_ row: [String: Any]) -> String? {
        if let direct = row["evaluated_permission"] as? String,
           direct == "allow" || direct == "ask" || direct == "deny" { return direct }
        if let evaluation = record(row["evaluation"]) {
            if let auto = record(evaluation["evaluated_permission"]),
               let decided = auto["type"] as? String,
               decided == "allow" || decided == "ask" || decided == "deny" { return decided }
            if evaluation["type"] as? String == "always_ask" { return "ask" }
        }
        return nil
    }

    /// Parses one Forward Event or stream frame into the shared QcaEvent shape.
    /// Unreadable frames return nil; every readable envelope survives so history
    /// paging still advances past malformed payloads.
    static func normalize(_ raw: Any?, session expectedSession: String? = nil,
                          previews: QcaImagePreviews? = nil, region: QcaRegion? = nil) -> [String: Any]? {
        guard let row = record(raw),
              let id = string(row["id"]),
              let sessionId = string(row["session_id"]),
              let type = string(row["type"]) else { return nil }
        if let expectedSession, sessionId != expectedSession { return nil }
        var base: [String: Any] = ["id": id, "sessionId": sessionId, "type": type, "at": milliseconds(row["processed_at"])]
        switch type {
        case "user.message", "agent.message":
            base["text"] = contentText(row["content"], isUserMessage: type == "user.message")
            if let previews, let region, let blocks = row["content"] as? [[String: Any]] {
                var images: [[String: Any]] = []
                var remaining = QcaAttachment.maxPerDraft
                for block in blocks where block["type"] as? String == "image" {
                    guard remaining > 0 else { break }
                    remaining -= 1
                    if let source = record(block["source"]), let image = previews.store(source: source, region: region) {
                        images.append(image)
                    }
                }
                if !images.isEmpty { base["images"] = images }
            }
        case "event_delta":
            guard let eventId = string(row["event_id"]),
                  let delta = record(row["delta"]),
                  let content = record(delta["content"]),
                  content["type"] as? String == "text",
                  let text = content["text"] as? String else { return nil }
            base["delta"] = ["eventId": eventId, "text": text]
        case "session.status_idle":
            guard let reason = record(row["stop_reason"]), let stopReason = string(reason["type"]) else { return base }
            base["stopReason"] = stopReason
            let error = record(reason["error"])
            if let detail = firstDetail([reason["message"], error?["message"], reason["error"], error?["code"]]) {
                base["text"] = detail
            }
        case "session.error":
            let error = record(row["error"])
            if let detail = firstDetail([row["message"], error?["message"], error?["code"]]) { base["text"] = detail }
            if let retry = record(error?["retry_status"]), retry["type"] as? String == "retrying" { base["retrying"] = true }
        case "agent.tool_use", "agent.mcp_tool_use", "agent.custom_tool_use":
            let kind = type == "agent.tool_use" ? "builtin" : type == "agent.mcp_tool_use" ? "mcp" : "custom"
            let decided = permission(row)
            let status = kind == "custom" ? "blocked" : decided == "allow" ? "running" : decided == "deny" ? "failed" : "waiting"
            var tool: [String: Any] = [
                "toolUseId": id,
                "name": (row["name"] as? String) ?? "",
                "kind": kind,
                "input": record(row["input"]) ?? [:],
                "status": status,
            ]
            if let server = string(row["mcp_server_name"]) { tool["server"] = server }
            base["tool"] = tool
        case "user.tool_confirmation":
            guard let toolUseId = string(row["tool_use_id"]) else { return base }
            let result = row["result"] as? String
            if result == "allow" {
                base["tool"] = ["toolUseId": toolUseId, "name": "", "kind": "builtin", "input": [:], "status": "running"]
            } else if result == "deny" {
                // Same rule as the shared projection: a blank (whitespace-only)
                // deny_message falls back to the neutral wording; a real one is kept verbatim.
                let raw = (row["deny_message"] as? String) ?? ""
                let denyMessage = raw.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? "The user denied this tool call." : raw
                base["tool"] = ["toolUseId": toolUseId, "name": "", "kind": "builtin", "input": [:], "status": "failed", "result": denyMessage]
            }
        case "agent.tool_result", "user.tool_result", "user.custom_tool_result", "agent.mcp_tool_result":
            guard let toolUseId = string(row["tool_use_id"]) ?? string(row["custom_tool_use_id"]) ?? string(row["mcp_tool_use_id"]) else { return base }
            var tool: [String: Any] = [
                "toolUseId": toolUseId, "name": "", "kind": "builtin", "input": [:],
                "status": (row["is_error"] as? Bool) == true ? "failed" : "done",
            ]
            let text = contentText(row["content"])
            if !text.isEmpty { tool["result"] = text }
            base["tool"] = tool
        default:
            break
        }
        return base
    }

    /// A send contains one user.message. Older or incomplete receipts can be
    /// reconciled through history, so only a complete canonical event is echoed.
    static func acceptedUserMessage(_ rows: [Any], sessionId: String,
                                    previews: QcaImagePreviews? = nil, region: QcaRegion? = nil) -> [String: Any]? {
        guard rows.count == 1, let message = normalize(rows.first, session: sessionId, previews: previews, region: region),
              message["type"] as? String == "user.message",
              let id = message["id"] as? String, QcaIds.isEventId(id),
              let at = message["at"] as? Double, at > 0,
              (message["images"] != nil || (message["text"] as? String)?.isEmpty == false) else { return nil }
        return message
    }
}

// MARK: - transport

/// URLSession transport pinned to the official origins. Redirects are refused.
final class QcaTransport: NSObject, URLSessionTaskDelegate {
    static let shared = QcaTransport()

    private let keys = KeychainStore.shared
    private let session: URLSession
    private let streamSession: URLSession

    override init() {
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 15
        session = URLSession(configuration: config)
        // The established SSE tail must outlive the request idle timeout: a long
        // quiet tail is normal. The connect phase gets its own 15 s deadline in
        // openStream; a stalled stream recovers through the bounded reconnect.
        let streamConfig = URLSessionConfiguration.ephemeral
        streamConfig.timeoutIntervalForRequest = 3600
        streamConfig.timeoutIntervalForResource = 30 * 24 * 3600
        streamSession = URLSession(configuration: streamConfig)
        super.init()
    }

    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil) // a redirect must never carry the PAT to another origin
    }

    private func pat(_ region: QcaRegion, override: String?) throws -> String {
        if let override, !override.isEmpty { return override }
        guard let stored = try keys.string(for: KeychainStore.patAccount(region.rawValue)), !stored.isEmpty else {
            throw QcaFailure(code: "qca_credential_required", message: "Connect your Qoder account using the secure token sheet.", status: 0)
        }
        return stored
    }

    /// Maps a refused response to this app's words (same envelope as desktop qca.ts).
    private func failureOf(_ http: HTTPURLResponse, _ data: Data) -> QcaFailure {
        let body = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
        let error = body?["error"] as? [String: Any]
        let code = error?["code"] as? String
        let trimmedMessage = (error?["message"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
        let message = trimmedMessage.flatMap { $0.isEmpty ? nil : $0 }
        let status = http.statusCode
        if status == 401 { return QcaFailure(code: "qca_credential_required", message: "Qoder refused the token. Reconnect your Qoder account using the secure token sheet.", status: 401) }
        if status == 503 {
            if code == "session_materialization_busy" { return QcaFailure(code: "qca_busy", message: "Qoder is still applying session configuration. Wait for the current turn to finish, then try again.", status: 503) }
            return QcaFailure(code: "qca_busy", message: "Qoder is still preparing this session and did not accept the request in time. Wait a moment, then try again.", status: 503)
        }
        if status == 409 {
            if code == "identity_disabled" { return QcaFailure(code: "identity_disabled", message: "This Qoder identity is disabled. Enable it in Qoder, or choose another identity.", status: 409) }
            if code == "session_archived" { return QcaFailure(code: "session_archived", message: "This session is archived. Start a new session to continue.", status: 409) }
            if code == nil { return QcaFailure(code: "turn_active", message: "Qoder is still working on the previous message. Wait for it to finish or cancel the turn, then send again.", status: 409) }
            return QcaFailure(code: "conflict", message: message ?? "Qoder refused this because the session moved on. Refresh it and try again.", status: 409)
        }
        if status == 404 && code == "event_cursor_not_found" { return QcaFailure(code: "event_cursor_not_found", message: "The stream position expired. Flybots rebuilds the conversation from history and reconnects.", status: 404) }
        if status == 400 && code == "invalid_event_cursor" { return QcaFailure(code: "invalid_event_cursor", message: "The event cursor is not valid. Flybots rebuilds the conversation from history.", status: 400) }
        if status == 404 { return QcaFailure(code: "not_found", message: message ?? "Qoder no longer has this session or template. Refresh the list.", status: 404) }
        if status == 403 { return QcaFailure(code: "not_granted", message: message ?? "Qoder denied access. Check the token's region and the template's access, then reload.", status: 403) }
        return QcaFailure(code: "unavailable", message: "Qoder returned HTTP \(status). Check the selected region, token access and template name, then reload.", status: status)
    }

    private func retryAfterNanoseconds(_ http: HTTPURLResponse) -> UInt64 {
        if let header = http.value(forHTTPHeaderField: "Retry-After"), let seconds = Double(header), seconds > 0 {
            return UInt64(min(seconds, 30) * 1_000_000_000)
        }
        return 1_000_000_000
    }

    /// One bounded Forward request. `path` is built internally from validated ids only.
    func request(_ region: QcaRegion, _ path: String,
                 body: [String: Any]? = nil, submission: String? = nil,
                 method: String? = nil, pat override: String? = nil) async throws -> [String: Any] {
        let encodedBody = try body.map { try JSONSerialization.data(withJSONObject: $0, options: .sortedKeys) }
        return try await request(region, path, encodedBody: encodedBody, contentType: "application/json",
                                 submission: submission, method: method, pat: override)
    }

    private func request(_ region: QcaRegion, _ path: String,
                         encodedBody: Data?, contentType: String, submission: String?,
                         method: String? = nil, pat override: String? = nil) async throws -> [String: Any] {
        let token = try pat(region, override: override)
        guard let url = URL(string: region.origin + "/api/v1/forward" + path) else {
            throw invalid("The Qoder request could not be formed. Reload and try again.")
        }
        var attempt = 0
        while true {
            var request = URLRequest(url: url)
            request.httpMethod = method ?? (submission != nil ? "POST" : "GET")
            request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization")
            if let submission { request.setValue("flybots-" + submission, forHTTPHeaderField: "Idempotency-Key") }
            if let encodedBody {
                request.setValue(contentType, forHTTPHeaderField: "Content-Type")
                request.httpBody = encodedBody
            }
            let data: Data
            let response: URLResponse
            do {
                (data, response) = try await session.data(for: request, delegate: self)
            } catch {
                throw QcaFailure(code: "unavailable", message: "Qoder did not respond. Check the network, then retry.", status: 0)
            }
            guard let http = response as? HTTPURLResponse else {
                throw QcaFailure(code: "unavailable", message: "Qoder did not respond. Check the network, then retry.", status: 0)
            }
            if (200..<300).contains(http.statusCode) {
                if data.isEmpty { return [:] } // e.g. a 204 delete receipt
                guard let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
                    throw invalid("Qoder returned an unreadable response. Reload to try again.")
                }
                return object
            }
            // A 503 retry reuses the SAME body and the SAME idempotency key.
            if http.statusCode == 503 && attempt < 2 {
                attempt += 1
                try await Task.sleep(nanoseconds: retryAfterNanoseconds(http))
                continue
            }
            throw failureOf(http, data)
        }
    }

    /// Opens the SSE tail. `after` becomes Last-Event-ID; absent means tail only.
    /// The connect phase has a 15 s deadline; the established stream lives on the
    /// caller's task cancellation alone.
    func openStream(_ region: QcaRegion, sessionId: String, after: String?) async throws -> URLSession.AsyncBytes {
        guard QcaIds.isSessionId(sessionId), after == nil || QcaIds.isEventId(after!) else {
            throw invalid("Invalid Qoder session checkpoint.")
        }
        let token = try pat(region, override: nil)
        guard let url = URL(string: region.origin + "/api/v1/forward/sessions/" + sessionId
                + "/events/stream?event_deltas%5B%5D=agent.message&include_thinking=false") else {
            throw invalid("The Qoder request could not be formed. Reload and try again.")
        }
        var request = URLRequest(url: url)
        request.httpMethod = "GET"
        request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization")
        request.setValue("text/event-stream", forHTTPHeaderField: "Accept")
        if let after { request.setValue(after, forHTTPHeaderField: "Last-Event-ID") }

        let opened: (URLSession.AsyncBytes, HTTPURLResponse) = try await withThrowingTaskGroup(of: (URLSession.AsyncBytes, HTTPURLResponse).self) { group in
            group.addTask { [streamSession] in
                let (bytes, response) = try await streamSession.bytes(for: request, delegate: self)
                guard let http = response as? HTTPURLResponse else {
                    throw QcaFailure(code: "unavailable", message: "Qoder did not respond. Check the network; Flybots reconnects automatically.", status: 0)
                }
                return (bytes, http)
            }
            group.addTask {
                try await Task.sleep(nanoseconds: 15_000_000_000)
                throw QcaFailure(code: "unavailable", message: "Qoder did not open the event stream in time. Check the network; Flybots reconnects automatically.", status: 0)
            }
            guard let first = try await group.next() else {
                throw QcaFailure(code: "unavailable", message: "Qoder did not respond. Check the network; Flybots reconnects automatically.", status: 0)
            }
            group.cancelAll()
            return first
        }
        if !(200..<300).contains(opened.1.statusCode) {
            // Drain a bounded error body for the failure envelope: at most
            // 64 KiB AND at most 5 s. The stream session's idle timeout is an
            // hour, so a stalled error body must never hold the reconnect open.
            let errorBytes = opened.0
            let body: Data = await withTaskGroup(of: Data.self) { group in
                group.addTask {
                    var data = Data()
                    do {
                        for try await byte in errorBytes {
                            data.append(byte)
                            if data.count > 64 * 1024 { break }
                        }
                    } catch { /* a truncated error body still maps the status */ }
                    return data
                }
                group.addTask {
                    try? await Task.sleep(nanoseconds: 5_000_000_000)
                    return Data()
                }
                let first = await group.next() ?? Data()
                group.cancelAll()
                return first
            }
            throw failureOf(opened.1, body)
        }
        return opened.0
    }

    // MARK: Forward operations (paths mirror desktop qca.ts)

    struct CatalogRow { let id: String; let name: String; let description: String? }

    func list(_ region: QcaRegion, resource: String, pat override: String? = nil) async throws -> [CatalogRow] {
        var rows: [CatalogRow] = []
        var cursors = Set<String>()
        var cursor = ""
        while true {
            let page = try await request(region, "/" + resource + "?limit=100" + (cursor.isEmpty ? "" : "&after_id=" + encodeQueryComponent(cursor)), pat: override)
            guard let data = page["data"] as? [[String: Any]] else {
                throw invalid("Qoder returned an unreadable catalog. Reload to try again.")
            }
            for row in data {
                guard let id = row["id"] as? String, let name = row["name"] as? String else { continue }
                // Only ids that survive the cache's charset validation are offered;
                // a row that would vanish on reload never enters the workspace.
                if resource == "templates" && !QcaIds.isTemplateId(id) { continue }
                if resource == "identities" && !QcaIds.isIdentityId(id) { continue }
                if (row["enabled"] as? Bool) == false { continue }
                if row["archived_at"] != nil && !(row["archived_at"] is NSNull) { continue }
                let a2a = row["a2a"] as? [String: Any]
                if resource == "templates" && (a2a?["enabled"] as? Bool) != true { continue }
                var description: String?
                if resource == "templates" {
                    let advertised = (a2a?["description"] as? String) ?? (row["description"] as? String)
                    if let advertised, !advertised.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                        description = String(advertised.trimmingCharacters(in: .whitespacesAndNewlines).prefix(2048))
                    }
                }
                rows.append(CatalogRow(id: id, name: name, description: description))
            }
            if (page["has_more"] as? Bool) != true { return rows }
            guard let last = page["last_id"] as? String, !last.isEmpty, !cursors.contains(last) else {
                throw invalid("Qoder returned an incomplete catalog. Reload to try again.")
            }
            cursor = last
            cursors.insert(last)
        }
    }

    func catalog(_ region: QcaRegion, pat override: String? = nil) async throws -> (templates: [CatalogRow], identities: [CatalogRow], environments: [CatalogRow]) {
        async let templates = list(region, resource: "templates", pat: override)
        async let identities = list(region, resource: "identities", pat: override)
        async let environments = list(region, resource: "environments", pat: override)
        return try await (templates, identities, environments)
    }

    func createTemplate(_ region: QcaRegion, name: String, purpose: String, environmentId: String, submission: String) async throws -> (id: String, name: String, description: String) {
        let created = try await request(region, "/templates", body: [
            "name": name, "environment_id": environmentId, "model": "auto",
            "system": "This agent was created in Flybots and runs in Qoder Cloud Agents. When a task needs an external account, identify the service, the cloud environment, and the access required. On Flybots desktop, direct the user to the Bot's settings and Connections. Keep passwords, tokens, cookies, and credential files out of chat. A link printed by a cloud command may be hidden in run details. Describe an authorization button or a pending login only when the current client or tool reports it. After sign-in, verify the requested operation in the same cloud environment before claiming access.",
            "a2a": ["enabled": true, "description": purpose, "skills": [["id": "primary", "name": name, "description": purpose]]],
        ], submission: submission)
        guard let id = created["id"] as? String, QcaIds.isTemplateId(id) else {
            throw invalid("Qoder did not return a template id. Reload the list before retrying.")
        }
        let readBack = try await request(region, "/templates/" + id)
        let a2a = readBack["a2a"] as? [String: Any]
        guard (a2a?["enabled"] as? Bool) == true else {
            throw invalid("Qoder created the template but its A2A card is not enabled. Enable A2A for it in Qoder, then reload.")
        }
        let advertised = (a2a?["description"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return (
            id,
            (readBack["name"] as? String) ?? name,
            advertised.isEmpty ? purpose : String(advertised.prefix(2048))
        )
    }

    func listSessions(_ region: QcaRegion, templateId: String, identityId: String) async throws -> [[String: Any]] {
        var rows: [[String: Any]] = []
        var seen = Set<String>()
        var cursor = ""
        for _ in 0..<5 {
            let answer = try await request(region, "/sessions?limit=100&order=desc&template_id=" + encodeQueryComponent(templateId) + "&identity_ids=" + encodeQueryComponent(identityId) + (cursor.isEmpty ? "" : "&after_id=" + encodeQueryComponent(cursor)))
            guard let data = answer["data"] as? [[String: Any]] else {
                throw invalid("Qoder returned an unreadable session list. Reload to try again.")
            }
            rows.append(contentsOf: data)
            if (answer["has_more"] as? Bool) != true { return rows }
            guard let last = answer["last_id"] as? String, !last.isEmpty, !seen.contains(last) else {
                throw invalid("Qoder returned an incomplete session list. Reload to try again.")
            }
            cursor = last
            seen.insert(last)
        }
        return rows
    }

    func getSession(_ region: QcaRegion, _ id: String) async throws -> [String: Any] {
        guard QcaIds.isSessionId(id) else { throw invalid("Invalid Qoder session id.") }
        let row = try await request(region, "/sessions/" + id)
        guard (row["id"] as? String) == id else {
            throw invalid("Qoder returned an unexpected session. Reload the list before retrying.")
        }
        return row
    }

    fileprivate func sessionModels(_ region: QcaRegion) async throws -> [QcaAvailableModel] {
        let page = try await request(region, "/models")
        guard let rows = page["data"] as? [[String: Any]] else {
            throw invalid("Qoder returned an unreadable model catalog. Reload to try again.")
        }
        var seen = Set<String>()
        return rows.compactMap { row in
            guard (row["is_enabled"] as? Bool) != false,
                  let id = row["id"] as? String, QcaSessionModel.isModelId(id),
                  seen.insert(id).inserted else { return nil }
            let name = (row["display_name"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
            let advertised = (row["efforts"] as? [String]) ?? []
            let efforts = QcaSessionModel.efforts.filter { advertised.contains($0) || ($0 == "none" && (row["support_disable_reasoning"] as? Bool) == true) }
            return QcaAvailableModel(id: id, name: name.flatMap { $0.isEmpty ? nil : String($0.prefix(128)) } ?? id, efforts: efforts)
        }
    }

    private func validatedModel(_ region: QcaRegion, _ override: QcaSessionModel) async throws -> [String: String] {
        let models = try await sessionModels(region)
        guard let model = models.first(where: { $0.id == override.id }) else {
            throw invalid("That model is no longer available. Reload the model list and choose another.")
        }
        var config = ["id": model.id]
        if let effort = override.effort {
            guard model.efforts.contains(effort) else {
                throw invalid("That reasoning effort is unavailable for this model. Choose another effort.")
            }
            config["effort"] = effort
        }
        return config
    }

    func createSession(_ region: QcaRegion, identityId: String, templateId: String, title: String?, submission: String, modelOverride: QcaSessionModel? = nil) async throws -> [String: Any] {
        var body: [String: Any] = ["identity_id": identityId, "template_id": templateId]
        if let title, !title.isEmpty { body["title"] = title }
        if let modelOverride {
            body["config"] = ["model": try await validatedModel(region, modelOverride)]
        }
        let row = try await request(region, "/sessions", body: body, submission: submission)
        guard let id = row["id"] as? String, QcaIds.isSessionId(id) else {
            throw invalid("Qoder returned an unreadable session id. Reload the list before retrying.")
        }
        let template = row["template"] as? [String: Any]
        guard (row["identity_id"] as? String) == identityId, (template?["id"] as? String) == templateId else {
            throw invalid("Qoder returned a session for an unexpected identity or template. Nothing was opened; reload the catalog and try again.")
        }
        return row
    }

    func updateSessionModel(_ region: QcaRegion, _ id: String, submission: String, modelOverride: QcaSessionModel?) async throws -> [String: Any] {
        guard QcaIds.isSessionId(id) else { throw invalid("Invalid Qoder session id.") }
        var model: Any = NSNull()
        if let modelOverride { model = try await validatedModel(region, modelOverride) }
        let row = try await request(region, "/sessions/" + id, body: ["config": ["model": model]], submission: submission)
        guard (row["id"] as? String) == id else {
            throw invalid("Qoder returned an unexpected session. Refresh the conversation before retrying.")
        }
        let raw = (row["config"] as? [String: Any])?["model"]
        if let modelOverride {
            let reported = QcaSessionModel.reported(raw, idKey: "id")
            guard reported?.id == modelOverride.id,
                  modelOverride.effort == nil || reported?.effort == modelOverride.effort else {
                throw invalid("Qoder did not confirm the model change. Refresh the conversation before retrying.")
            }
        } else if let raw, !(raw is NSNull) {
            throw invalid("Qoder did not confirm the bot default. Refresh the conversation before retrying.")
        }
        return row
    }

    func events(_ region: QcaRegion, _ id: String, after: String?) async throws -> (data: [[String: Any]], lastId: String?, hasMore: Bool) {
        guard QcaIds.isSessionId(id), after == nil || QcaIds.isEventId(after!) else {
            throw invalid("Invalid Qoder session checkpoint.")
        }
        let page = try await request(region, "/sessions/" + id + "/events?order=asc&limit=100&include_thinking=false" + (after.map { "&after_id=" + encodeQueryComponent($0) } ?? ""))
        guard let data = page["data"] as? [[String: Any]] else {
            throw invalid("Qoder returned an unreadable event page. Reload to try again.")
        }
        let last = data.last?["id"] as? String
        let lastId = last.flatMap { QcaIds.isEventId($0) ? $0 : nil }
        return (data, lastId, (page["has_more"] as? Bool) == true)
    }

    func send(_ region: QcaRegion, _ id: String, events: [[String: Any]], submission: String) async throws -> [Any]? {
        guard QcaIds.isSessionId(id) else { throw invalid("Invalid Qoder session id.") }
        let answer = try await request(region, "/sessions/" + id + "/events", body: ["events": events], submission: submission)
        return answer["data"] as? [Any]
    }

    func uploadAttachment(_ region: QcaRegion, identityId: String, data: Data, name: String,
                          mediaType: String, submission: String) async throws -> String {
        guard QcaIds.isIdentityId(identityId) else { throw invalid("Reload the bot to select a valid Qoder identity.") }
        let boundary = "Flybots-" + submission
        let filename = name.replacingOccurrences(of: "\\", with: "_").replacingOccurrences(of: "\"", with: "_")
        var body = Data("--\(boundary)\r\nContent-Disposition: form-data; name=\"purpose\"\r\n\r\nsession_resource\r\n".utf8)
        body.append(Data("--\(boundary)\r\nContent-Disposition: form-data; name=\"file\"; filename=\"\(filename)\"\r\nContent-Type: \(mediaType)\r\n\r\n".utf8))
        body.append(data)
        body.append(Data("\r\n--\(boundary)--\r\n".utf8))
        let result: [String: Any]
        do {
            result = try await request(region, "/files?identity_id=" + encodeQueryComponent(identityId),
                                       encodedBody: body, contentType: "multipart/form-data; boundary=" + boundary, submission: submission)
        } catch let failure as QcaFailure where failure.status == 400 {
            throw QcaFailure(code: "invalid_attachment", message: "Qoder rejected the file upload (HTTP 400). Try a UTF-8 text file with a supported extension such as .txt, .md or .csv.", status: 400)
        }
        guard let fileId = result["id"] as? String, QcaIds.matches(fileId, "^file_[A-Za-z0-9_-]{1,128}\\z") else {
            throw invalid("Qoder returned an unreadable file receipt. Retry sending to check the same upload.")
        }
        return fileId
    }

    func mountAttachment(_ region: QcaRegion, sessionId: String, fileId: String,
                         path: String, submission: String) async throws -> String {
        guard QcaIds.isSessionId(sessionId) else { throw invalid("Invalid Qoder session id.") }
        let resource: [String: Any] = ["type": "file", "file_id": fileId, "mount_path": path]
        do {
            let result = try await request(region, "/sessions/" + sessionId + "/resources", body: resource, submission: submission)
            guard (result["file_id"] as? String) == fileId, (result["mount_path"] as? String) == path else {
                throw invalid("Qoder returned an unreadable file mount receipt. Retry sending to check the same mount.")
            }
            return path
        } catch let failure as QcaFailure where failure.status == 409 {
            // Some deployments report an existing mount even with an idempotency key.
            let session = try await getSession(region, sessionId)
            let resources = session["resources"] as? [[String: Any]] ?? []
            guard resources.contains(where: { ($0["file_id"] as? String) == fileId && ($0["mount_path"] as? String) == path }) else {
                throw failure
            }
            return path
        }
    }

    func cancel(_ region: QcaRegion, _ id: String, submission: String) async throws -> [String: Any] {
        guard QcaIds.isSessionId(id) else { throw invalid("Invalid Qoder session id.") }
        let row = try await request(region, "/sessions/" + id + "/cancel", submission: submission)
        guard (row["id"] as? String) == id else {
            throw invalid("Qoder returned cancellation for an unexpected session.")
        }
        return row
    }
}

// MARK: - SSE frame assembly

/// Assembles SSE lines into bounded frames. A frame that exceeds the byte
/// budget is reported as `.oversized` — never silently truncated — so the
/// service can force a history-first reconnect and recover the complete event.
/// Memory stays bounded even for a hostile endless frame: past the budget the
/// payload is released and only the frame id and terminator are tracked.
struct QcaSseAssembler {
    enum Piece {
        case pending
        case frame(id: String?, data: String)
        case oversized(id: String?)
    }

    static let maxFrameBytes = 256 * 1024

    private var frameId: String?
    private var dataLines: [String] = []
    private var dataBytes = 0
    private var overflow = false

    private var lineBytes = [UInt8]()
    private var discardLine = false
    private var previousCR = false
    private var firstLine = true

    // Foundation's AsyncBytes.lines skips empty lines. SSE needs each empty line
    // to dispatch a frame immediately, even when the connection stays open.
    mutating func feed(byte: UInt8) -> Piece {
        if byte == 10 && previousCR {
            previousCR = false
            return .pending
        }
        previousCR = byte == 13
        if byte == 10 || previousCR {
            defer {
                firstLine = false
                discardLine = false
                lineBytes.removeAll(keepingCapacity: true)
            }
            if discardLine { return .pending }
            let bytes = firstLine && lineBytes.starts(with: [0xef, 0xbb, 0xbf])
                ? lineBytes.dropFirst(3) : lineBytes[...]
            return feed(String(decoding: bytes, as: UTF8.self))
        }
        guard !discardLine else { return .pending }
        guard lineBytes.count < Self.maxFrameBytes + 9 else {
            discardLine = true
            overflow = true
            dataLines.removeAll()
            return .pending
        }
        lineBytes.append(byte)
        return .pending
    }

    mutating func feed(_ line: String) -> Piece {
        if line.isEmpty {
            let id = frameId
            let piece: Piece
            if overflow {
                piece = .oversized(id: id)
            } else if dataLines.isEmpty {
                piece = .pending
            } else {
                piece = .frame(id: id, data: dataLines.joined(separator: "\n"))
            }
            frameId = nil
            dataLines = []
            dataBytes = 0
            overflow = false
            return piece
        }
        if line.hasPrefix(":") { return .pending } // SSE comment / keepalive
        guard let colon = line.firstIndex(of: ":") else { return .pending }
        let field = String(line[line.startIndex..<colon])
        var value = String(line[line.index(after: colon)...])
        if value.hasPrefix(" ") { value.removeFirst() }
        if field == "id" {
            frameId = value
        } else if field == "data" {
            if overflow { return .pending } // already over budget; scan for the terminator only
            dataBytes += value.utf8.count + (dataLines.isEmpty ? 0 : 1)
            if dataBytes > Self.maxFrameBytes {
                overflow = true
                dataLines = [] // release the partial payload; it is never delivered
            } else {
                dataLines.append(value)
            }
        }
        return .pending
    }
}

// MARK: - view cache (no credential, no origin)

struct CachedBot {
    var region: QcaRegion
    var templateId: String
    var identityId: String
    var name: String
    var description: String
    var accent: String

    var jsObject: [String: Any] {
        ["id": "", "region": region.rawValue, "templateId": templateId, "identityId": identityId,
         "name": name, "description": description, "accent": accent]
    }
}

struct CachedSession {
    var botId: String
    var title: String
    var status: String
    var updatedAt: Double
    var preview: String
    var outcome: String
    var cursor: String?
    var modelOverride: QcaSessionModel? = nil
    var modelRevision = 0
}

private let accents = ["#e8590c", "#1971c2", "#2f9e44", "#9c36b5", "#e03131", "#0c8599", "#f08c00", "#6741d9"]
private let outcomes: Set<String> = ["running", "waiting", "complete", "failed", "cancelled", "unavailable", "unknown"]
private let streamOnlyTypes: Set<String> = ["event_delta", "event_start"]
private let maxCached = 200
private let maxHistoryPages = 10
/// Fast reconnects (0.5 s doubling to 5 s) before the pump slows down. It never gives up: a phone loses its network and
/// is suspended as a matter of course, so a stream ends only on detach, a refused credential or a deleted session.
private let maxStreamRetries = 6
private let slowStreamRetrySeconds: UInt64 = 30

/// A stable, safe bot id for region × template × identity (same digest as desktop).
private func botIdentity(_ region: QcaRegion, _ templateId: String, _ identityId: String) -> (id: String, accent: String) {
    let digest = SHA256.hash(data: Data("\(region.rawValue)\n\(templateId)\n\(identityId)".utf8))
        .map { String(format: "%02x", $0) }.joined()
    let prefix = String(digest.prefix(32))
    let accentBits = Int(digest.dropFirst(32).prefix(2), radix: 16) ?? 0
    return ("qca-" + prefix, accents[accentBits % accents.count])
}

private func outcomeForStatus(_ status: String, prior: String?) -> String {
    if status == "running" || status == "rescheduling" || status == "canceling" { return "running" }
    if status == "terminated" { return "unavailable" }
    if let prior, ["complete", "failed", "cancelled", "waiting"].contains(prior) { return prior }
    return "unknown"
}

extension CachedSession {
    /// Folds one complete event into the summary, purely — the same rules the
    /// desktop projection applies to a session row: the preview is the latest
    /// message text collapsed and bounded, `updatedAt` never rewinds, and an
    /// inconclusive idle never demotes an established outcome. Delta frames
    /// establish nothing here; the conversation projection owns streaming text.
    func folding(_ event: [String: Any]) -> CachedSession {
        guard event["delta"] == nil else { return self }
        var cached = self
        let type = (event["type"] as? String) ?? ""
        let at = (event["at"] as? Double) ?? 0
        switch type {
        case "user.message", "agent.message":
            if let text = event["text"] as? String, !text.isEmpty {
                let collapsed = text.split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
                cached.preview = String(collapsed.prefix(140))
            }
            if type == "user.message" { cached.outcome = "running" }
        case "session.status_running":
            cached.status = "running"
            cached.outcome = "running"
        case "session.status_idle":
            cached.status = "idle"
            switch (event["stopReason"] as? String) ?? "" {
            case "end_turn": cached.outcome = "complete"
            case "requires_action": cached.outcome = "waiting"
            case "error": cached.outcome = "failed"
            case "cancelled", "canceled", "interrupted": cached.outcome = "cancelled"
            default:
                // Same rule as the desktop gateway: an inconclusive idle never
                // demotes an already established outcome.
                if !["complete", "failed", "cancelled", "waiting"].contains(cached.outcome) { cached.outcome = "unknown" }
            }
        case "session.status_terminated", "session.deleted":
            cached.status = "terminated"
            cached.outcome = "unavailable"
        case "session.error":
            cached.outcome = (event["retrying"] as? Bool) == true ? "running" : "failed"
        default:
            break
        }
        cached.updatedAt = max(cached.updatedAt, at)
        return cached
    }
}

// MARK: - the gateway service

/// Implements every QcaGateway operation natively. All mutable state lives on
/// the main actor; network work hops off it through URLSession.
@MainActor
final class QcaService {
    var onEvent: ((String, [String: Any]) -> Void)?
    var imagePreviews: QcaImagePreviews?

    private let keys = KeychainStore.shared
    private let transport = QcaTransport.shared
    private var bots: [String: CachedBot] = [:]
    private var sessions: [String: CachedSession] = [:]
    private var modelRevision = 0
    private var modelUpdates = Set<String>()
    private var invalidRegions = Set<QcaRegion>()
    private var credentialRevision: [QcaRegion: Int] = [:]
    private var streams: [String: LiveStream] = [:]
    private var pendingAttachments: [String: QcaAttachment] = [:]
    private var sendingAttachments: Set<String> = []
    private let cacheURL: URL

    final class LiveStream {
        let sessionId: String
        let region: QcaRegion
        var task: Task<Void, Never>?
        var stopped = false
        var durable: String?
        var lastFrame: String?
        var attempts = 0
        var primed = false
        init(sessionId: String, region: QcaRegion) {
            self.sessionId = sessionId
            self.region = region
        }
    }

    init() {
        let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        let dir = support.appendingPathComponent("Flybots", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        cacheURL = dir.appendingPathComponent("qca-shell.json")
        loadCache()
    }

    // MARK: credentials

    func credentialState(_ region: QcaRegion) -> [String: Any] {
        if invalidRegions.contains(region) {
            return ["region": region.rawValue, "state": "invalid",
                    "detail": "Qoder refused the stored token. Reconnect your Qoder account using the secure token sheet."]
        }
        do {
            if let pat = try keys.string(for: KeychainStore.patAccount(region.rawValue)), !pat.isEmpty {
                return ["region": region.rawValue, "state": "connected"]
            }
            return ["region": region.rawValue, "state": "missing",
                    "detail": "Connect your Qoder account using the secure token sheet."]
        } catch {
            return ["region": region.rawValue, "state": "unavailable",
                    "detail": "The Keychain is locked or unreadable. Unlock the device, then try again."]
        }
    }

    /// Validates the PAT against Qoder, then stores it in the Keychain. The PAT
    /// arrives from the SwiftUI sheet and never returns to JavaScript.
    func validateAndStore(_ region: QcaRegion, pat: String) async throws {
        let revision = credentialRevision[region]
        _ = try await transport.catalog(region, pat: pat)
        try ensureCredentialRevision(region, revision)
        try keys.set(pat, for: KeychainStore.patAccount(region.rawValue))
        clearRegionPreviews(region)
        invalidRegions.remove(region)
    }

    func disconnect(_ region: QcaRegion) -> [String: Any] {
        clearRegionPreviews(region)
        invalidRegions.remove(region)
        try? keys.remove(KeychainStore.patAccount(region.rawValue))
        return ["region": region.rawValue, "state": "missing",
                "detail": "Disconnected. Connect again to use Qoder assistants."]
    }

    private func clearRegionPreviews(_ region: QcaRegion) {
        credentialRevision[region, default: 0] += 1
        stopRegion(region)
        imagePreviews?.clear(region: region)
        pendingAttachments = pendingAttachments.filter { $0.value.region != region }
    }

    private func ensureCredentialRevision(_ region: QcaRegion, _ revision: Int?) throws {
        guard credentialRevision[region] == revision else {
            throw QcaFailure(code: "qca_credential_required", message: "Your Qoder account changed. Reload the conversation and try again.", status: 0)
        }
    }

    private func defaultRegion() -> QcaRegion {
        if let pat = try? keys.string(for: KeychainStore.patAccount("global")), !pat.isEmpty { return .global }
        if let pat = try? keys.string(for: KeychainStore.patAccount("cn")), !pat.isEmpty { return .cn }
        return .global
    }

    /// Every API call goes through here: a 401 marks the region invalid and stops its streams.
    private func call<T>(_ region: QcaRegion, _ work: () async throws -> T) async throws -> T {
        let revision = credentialRevision[region]
        do {
            let result = try await work()
            try ensureCredentialRevision(region, revision)
            invalidRegions.remove(region)
            return result
        } catch let failure as QcaFailure where failure.status == 401 {
            try ensureCredentialRevision(region, revision)
            invalidRegions.insert(region)
            clearRegionPreviews(region)
            throw failure
        }
    }

    // MARK: bots

    func catalog(_ requested: QcaRegion?) async throws -> [String: Any] {
        let region = requested ?? defaultRegion()
        let listed = try await call(region) { try await self.transport.catalog(region) }
        var botRows: [[String: Any]] = []
        outer: for template in listed.templates {
            for identity in listed.identities {
                let bot = projectBot(region, template.id, identity.id, template.name, template.description ?? "")
                botRows.append(bot)
                if botRows.count >= maxCached { break outer }
            }
        }
        persist()
        return [
            "region": region.rawValue,
            "bots": botRows,
            "identities": listed.identities.map { ["id": $0.id, "name": $0.name] },
            "environments": listed.environments.map { ["id": $0.id, "name": $0.name] },
            "fetchedAt": Date().timeIntervalSince1970 * 1000,
        ]
    }

    func createBot(region: QcaRegion, name: String, purpose: String, identityId: String, environmentId: String, submission: String) async throws -> [String: Any] {
        let listed = try await call(region) { try await self.transport.catalog(region) }
        guard listed.identities.contains(where: { $0.id == identityId }) else {
            throw invalid("The Qoder identity is unavailable. Reload and choose an enabled identity.")
        }
        guard listed.environments.contains(where: { $0.id == environmentId }) else {
            throw invalid("The Qoder environment is unavailable. Reload and choose an environment.")
        }
        let created = try await call(region) {
            try await self.transport.createTemplate(region, name: name, purpose: purpose, environmentId: environmentId, submission: submission)
        }
        let bot = projectBot(region, created.id, identityId, created.name, created.description)
        persist()
        return bot
    }

    private func projectBot(_ region: QcaRegion, _ templateId: String, _ identityId: String, _ name: String, _ description: String) -> [String: Any] {
        let identity = botIdentity(region, templateId, identityId)
        let bot = CachedBot(region: region, templateId: templateId, identityId: identityId, name: name, description: description, accent: identity.accent)
        bots[identity.id] = bot
        var row = bot.jsObject
        row["id"] = identity.id
        return row
    }

    private func bot(_ botId: String) throws -> CachedBot {
        guard QcaIds.isBotId(botId), let bot = bots[botId] else {
            throw QcaFailure(code: "not_found", message: "Flybots does not know this Qoder bot. Reload the catalog and try again.", status: 404)
        }
        return bot
    }

    private func resolve(_ sessionId: String) throws -> (region: QcaRegion, cached: CachedSession) {
        guard let cached = sessions[sessionId], let bot = bots[cached.botId] else {
            throw QcaFailure(code: "not_found", message: "Flybots does not know this Qoder session yet. Open the bot's conversation list first.", status: 404)
        }
        return (bot.region, cached)
    }

    // MARK: sessions

    private func sessionRow(_ id: String, _ cached: CachedSession) -> [String: Any] {
        var row: [String: Any] = [
            "id": id, "botId": cached.botId, "title": cached.title, "status": cached.status,
            "updatedAt": cached.updatedAt, "preview": cached.preview, "outcome": cached.outcome,
        ]
        if let modelOverride = cached.modelOverride { row["modelOverride"] = modelOverride.jsObject }
        return row
    }

    private func summarize(_ row: [String: Any], botId: String, authoritativeModel: Bool = false, readModelRevision: Int? = nil) -> CachedSession {
        let id = (row["id"] as? String) ?? ""
        let held = sessions[id]
        let prior = held?.botId == botId ? held : nil
        let config = row["config"] as? [String: Any]
        let priorModelRevision = prior?.modelRevision ?? 0
        let modelOverride = priorModelRevision > (readModelRevision ?? modelRevision)
            ? prior?.modelOverride
            : QcaSessionModel.reported(config?["model"], idKey: "id") ?? (authoritativeModel ? nil : prior?.modelOverride)
        let status = (row["status"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? prior?.status ?? "idle"
        var updatedAt = prior?.updatedAt ?? 0
        if let text = row["updated_at"] as? String {
            let plain = ISO8601DateFormatter()
            plain.formatOptions = [.withInternetDateTime]
            let fractional = ISO8601DateFormatter()
            fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
            if let date = fractional.date(from: text) ?? plain.date(from: text) {
                updatedAt = date.timeIntervalSince1970 * 1000
            }
        }
        return CachedSession(
            botId: botId,
            title: (row["title"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? prior?.title ?? "",
            status: status,
            updatedAt: updatedAt,
            preview: prior?.preview ?? "",
            outcome: outcomeForStatus(status, prior: prior?.outcome),
            cursor: prior?.cursor,
            modelOverride: modelOverride,
            modelRevision: priorModelRevision
        )
    }

    func sessions(botId: String) async throws -> [[String: Any]] {
        let bot = try bot(botId)
        let readModelRevision = modelRevision
        let rows = try await call(bot.region) {
            try await self.transport.listSessions(bot.region, templateId: bot.templateId, identityId: bot.identityId)
        }
        var out: [[String: Any]] = []
        for row in rows {
            guard let id = row["id"] as? String, QcaIds.isSessionId(id) else { continue }
            let cached = summarize(row, botId: botId, readModelRevision: readModelRevision)
            sessions[id] = cached
            out.append(sessionRow(id, cached))
        }
        persist()
        return out
    }

    func session(_ sessionId: String) async throws -> [String: Any] {
        let (region, cached) = try resolve(sessionId)
        let readModelRevision = modelRevision
        let row = try await call(region) { try await self.transport.getSession(region, sessionId) }
        let next = summarize(row, botId: cached.botId, authoritativeModel: true, readModelRevision: readModelRevision)
        sessions[sessionId] = next
        persist()
        return sessionRow(sessionId, next)
    }

    func history(_ sessionId: String, after: String?) async throws -> [String: Any] {
        let (region, _) = try resolve(sessionId)
        let page = try await call(region) { try await self.transport.events(region, sessionId, after: after) }
        let events = page.data.compactMap { QcaEventNormalizer.normalize($0, session: sessionId, previews: imagePreviews, region: region) }
        // Fold the page into the cached summary exactly like the desktop
        // gateway: an old session's list preview and outcome must be honest
        // right after a history read, never only once live events arrive.
        for event in events { foldSummary(sessionId, event) }
        // The durable cursor is monotonic: only the first established cursor or a
        // page read from the durable position may advance it.
        let cachedCursor = sessions[sessionId]?.cursor
        let durable = page.lastId != nil && (cachedCursor == nil || after == cachedCursor) ? page.lastId : cachedCursor
        if var cached = sessions[sessionId], let durable {
            cached.cursor = durable
            sessions[sessionId] = cached
        }
        persist()
        var out: [String: Any] = ["sessionId": sessionId, "events": events, "hasMore": page.hasMore]
        if let lastId = page.lastId { out["lastEventId"] = lastId }
        return out
    }

    func sessionModels(botId: String) async throws -> [String: Any] {
        let bot = try bot(botId)
        let models = try await call(bot.region) { try await self.transport.sessionModels(bot.region) }
        return ["models": models.map { $0.jsObject }]
    }

    func createSession(botId: String, title: String?, submission: String, modelOverride: QcaSessionModel? = nil) async throws -> [String: Any] {
        let bot = try bot(botId)
        let row = try await call(bot.region) {
            try await self.transport.createSession(bot.region, identityId: bot.identityId, templateId: bot.templateId, title: title, submission: submission, modelOverride: modelOverride)
        }
        guard let id = row["id"] as? String else {
            throw invalid("Qoder returned an unreadable session id. Reload the list before retrying.")
        }
        let cached = summarize(row, botId: botId)
        sessions[id] = cached
        persist()
        return sessionRow(id, cached)
    }

    func updateSessionModel(_ sessionId: String, submission: String, modelOverride: QcaSessionModel?) async throws -> [String: Any] {
        let (region, cached) = try resolve(sessionId)
        guard modelUpdates.insert(sessionId).inserted else {
            throw QcaFailure(code: "qca_busy", message: "A model change is already in progress. Wait for it to finish before trying again.", status: 0)
        }
        defer { modelUpdates.remove(sessionId) }
        let row = try await call(region) {
            try await self.transport.updateSessionModel(region, sessionId, submission: submission, modelOverride: modelOverride)
        }
        var next = summarize(row, botId: cached.botId, authoritativeModel: true)
        modelRevision += 1
        next.modelRevision = modelRevision
        sessions[sessionId] = next
        persist()
        return sessionRow(sessionId, next)
    }

    func stageAttachment(_ sessionId: String, selection: QcaAttachmentSelection) throws -> [String: Any] {
        let (region, _) = try resolve(sessionId)
        guard (credentialState(region)["state"] as? String) == "connected" else {
            throw QcaAttachment.failure("Reconnect your Qoder account before choosing an attachment.")
        }
        guard pendingAttachments.count < QcaAttachment.maxPending else {
            throw QcaAttachment.failure("Too many files are selected. Remove or send files in other conversations, then try again.")
        }
        guard pendingAttachments.values.filter({ $0.sessionId == sessionId }).count < QcaAttachment.maxPerDraft else {
            throw QcaAttachment.failure("A message supports up to four attachments. Remove a file before adding another.")
        }
        let attachment = try QcaAttachment(selection: selection, sessionId: sessionId, region: region)
        pendingAttachments[attachment.id] = attachment
        return attachment.jsObject(previews: imagePreviews)
    }

    func removeAttachment(_ sessionId: String, attachmentId: String) {
        guard pendingAttachments[attachmentId]?.sessionId == sessionId else { return }
        pendingAttachments.removeValue(forKey: attachmentId)
    }

    private func attachmentBlock(_ attachment: QcaAttachment, identityId: String) async throws -> [String: Any] {
        if let imageType = attachment.imageType {
            return ["type": "image", "source": ["type": "base64", "media_type": imageType, "data": attachment.data.base64EncodedString()]]
        }
        let region = attachment.region
        let fileId: String
        if let uploaded = attachment.fileId {
            fileId = uploaded
        } else {
            fileId = try await call(region) {
                try await self.transport.uploadAttachment(region, identityId: identityId, data: attachment.data,
                    name: attachment.name, mediaType: attachment.uploadType, submission: "upload-" + attachment.id)
            }
            attachment.fileId = fileId
        }
        let path: String
        if let mounted = attachment.mountPath {
            path = mounted
        } else {
            path = try await call(region) {
                try await self.transport.mountAttachment(region, sessionId: attachment.sessionId, fileId: fileId,
                    path: attachment.requestedMountPath, submission: "mount-" + attachment.id)
            }
            attachment.mountPath = path
        }
        return ["type": "text", "text": "\n\nFile path: " + path]
    }

    func send(_ sessionId: String, text: String, submission: String, attachmentIds: [String] = []) async throws -> [String: Any] {
        let (region, cached) = try resolve(sessionId)
        let attachments = attachmentIds.compactMap { pendingAttachments[$0] }
        guard attachments.count == attachmentIds.count,
              attachments.allSatisfy({ $0.sessionId == sessionId && $0.region == region }) else {
            throw QcaAttachment.failure("An attachment is unavailable. Remove it and select the file again.")
        }
        guard !sendingAttachments.contains(sessionId) else {
            throw QcaAttachment.failure("Flybots is sending this message. Wait before trying again.")
        }
        if !attachments.isEmpty { sendingAttachments.insert(sessionId) }
        defer { if !attachments.isEmpty { sendingAttachments.remove(sessionId) } }
        var blocks: [[String: Any]] = text.isEmpty ? [] : [["type": "text", "text": text]]
        if !attachments.isEmpty {
            let identityId = try bot(cached.botId).identityId
            for attachment in attachments {
                if attachment.imageType != nil { blocks.append(["type": "text", "text": "\n\nImage: " + attachment.name]) }
                blocks.append(try await attachmentBlock(attachment, identityId: identityId))
            }
        }
        let rows: [Any]?
        do {
            rows = try await call(region) {
                try await self.transport.send(region, sessionId, events: [["type": "user.message", "content": blocks]], submission: submission)
            }
        } catch {
            await refreshOnConflict(sessionId, region: region, error: error)
            if attachments.contains(where: { $0.imageType != nil }), (error as? QcaFailure)?.status == 400 {
                throw QcaFailure(code: "invalid_attachment", message: "Qoder rejected the image message (HTTP 400). Try a smaller image or a bot with image support.", status: 400)
            }
            throw error
        }
        for attachment in attachments { pendingAttachments.removeValue(forKey: attachment.id) }
        var accepted = rows.flatMap { QcaEventNormalizer.acceptedUserMessage($0, sessionId: sessionId, previews: imagePreviews, region: region) }
        if accepted != nil, accepted?["images"] == nil {
            let images = attachments.compactMap { $0.preview(imagePreviews) }
            if !images.isEmpty { accepted?["images"] = images }
        }
        let held = sessions[sessionId]
        var next = held?.botId == cached.botId ? held ?? cached : cached
        if next.cursor == cached.cursor {
            if let accepted { next = next.folding(accepted) }
            next.status = "running"
            next.outcome = "running"
            next.updatedAt = max(next.updatedAt, Date().timeIntervalSince1970 * 1000)
        }
        sessions[sessionId] = next
        persist()
        var receipt = sessionRow(sessionId, next)
        if let accepted { receipt["acceptedMessage"] = accepted }
        else { receipt["reloadAfterSend"] = true }
        return receipt
    }

    func confirm(_ sessionId: String, toolUseId: String, decision: String, submission: String) async throws -> [String: Any] {
        let (region, cached) = try resolve(sessionId)
        do {
            let receipt = try await call(region) {
                try await self.transport.send(region, sessionId, events: [["type": "user.tool_confirmation", "tool_use_id": toolUseId, "result": decision]], submission: submission)
            }
            guard receipt != nil else {
                throw invalid("Qoder returned an unreadable send receipt. Refresh the session before retrying.")
            }
        } catch {
            await refreshOnConflict(sessionId, region: region, error: error)
            throw error
        }
        let held = sessions[sessionId]
        return sessionRow(sessionId, held?.botId == cached.botId ? held ?? cached : cached)
    }

    func cancel(_ sessionId: String, submission: String) async throws -> [String: Any] {
        let (region, cached) = try resolve(sessionId)
        let row = try await call(region) { try await self.transport.cancel(region, sessionId, submission: submission) }
        let next = summarize(row, botId: cached.botId)
        sessions[sessionId] = next
        persist()
        return sessionRow(sessionId, next)
    }

    private func refreshOnConflict(_ sessionId: String, region: QcaRegion, error: Error) async {
        guard let failure = error as? QcaFailure, failure.code == "turn_active" else { return }
        guard let cached = sessions[sessionId] else { return }
        if let row = try? await call(region, { try await self.transport.getSession(region, sessionId) }) {
            sessions[sessionId] = summarize(row, botId: cached.botId)
            persist()
        }
    }

    // MARK: streams

    func attach(_ sessionId: String, after: String?) throws {
        let (region, cached) = try resolve(sessionId)
        detach(sessionId) // one live stream per session: the new attach replaces the old
        let stream = LiveStream(sessionId: sessionId, region: region)
        let cursor = after ?? cached.cursor
        stream.durable = cursor
        stream.lastFrame = cursor
        streams[sessionId] = stream
        stream.task = Task { [weak self] in await self?.pump(stream) }
    }

    func detach(_ sessionId: String) {
        guard let stream = streams[sessionId] else { return }
        stop(stream)
    }

    /// The app is back in the foreground: iOS may have suspended it with sockets that are now dead but not yet reported,
    /// or left a pump waiting out a slow retry. Reopen every live stream now from its durable complete-event cursor.
    func resumeStreams() {
        for (sessionId, stream) in streams where !stream.stopped {
            try? attach(sessionId, after: stream.durable)
        }
    }

    private func stop(_ stream: LiveStream) {
        stream.stopped = true
        stream.task?.cancel()
        if streams[stream.sessionId] === stream { streams.removeValue(forKey: stream.sessionId) }
    }

    private func stopRegion(_ region: QcaRegion) {
        for stream in streams.values where stream.region == region { stop(stream) }
    }

    private func backoff(_ attempts: Int) -> UInt64 {
        // Past the fast attempts a server that keeps refusing or dropping the stream is asked at a slow, fixed pace: no spin, no give-up.
        if attempts > maxStreamRetries { return slowStreamRetrySeconds * 1_000_000_000 }
        return UInt64(min(500 * (1 << min(attempts - 1, 10)), 5000)) * 1_000_000
    }

    private func pump(_ stream: LiveStream) async {
        while !stream.stopped {
            do {
                // Tailing without a cursor: close the startup gap with history first.
                if stream.durable == nil && !stream.primed {
                    try await historyInto(stream, after: nil)
                    stream.primed = true
                }
                try await streamOnce(stream)
            } catch {
                if stream.stopped { return }
                if let failure = error as? QcaFailure {
                    if failure.status == 401 || failure.code == "qca_credential_required" { stop(stream); return }
                    if failure.code == "not_found" { stop(stream); return } // the session itself is gone
                    if failure.code == "event_cursor_not_found" || failure.code == "invalid_event_cursor" {
                        // An expired stream position is recoverable: rebuild history, never "deleted".
                        let before = stream.lastFrame
                        let rebuilt = await rebuild(stream)
                        if stream.stopped { return }
                        if rebuilt {
                            stream.primed = true
                            if stream.lastFrame != before {
                                stream.attempts += 1
                                try? await Task.sleep(nanoseconds: backoff(stream.attempts))
                                if stream.stopped { return }
                                continue
                            }
                            stream.lastFrame = nil
                            stream.durable = nil
                        }
                    }
                }
            }
            // Reconnect: history FIRST from the durable cursor, then resume with Last-Event-ID.
            stream.attempts += 1
            try? await Task.sleep(nanoseconds: backoff(stream.attempts))
            if stream.stopped { return }
            do {
                try await historyInto(stream, after: stream.durable)
                stream.primed = true
            } catch {
                if stream.stopped { return }
                if let failure = error as? QcaFailure {
                    if failure.status == 401 || failure.code == "qca_credential_required" || failure.code == "not_found" { stop(stream); return }
                    if failure.code == "event_cursor_not_found" || failure.code == "invalid_event_cursor" {
                        if await rebuild(stream) { stream.primed = true }
                        if stream.stopped { return }
                    }
                }
            }
        }
    }

    private func rebuild(_ stream: LiveStream) async -> Bool {
        do {
            try await historyInto(stream, after: stream.durable)
            return !stream.stopped
        } catch let failure as QcaFailure {
            if stream.stopped { return false }
            if failure.code == "event_cursor_not_found" || failure.code == "invalid_event_cursor" {
                stream.durable = nil
                do {
                    try await historyInto(stream, after: nil)
                    return !stream.stopped
                } catch let again as QcaFailure {
                    if again.status == 401 || again.code == "not_found" { stop(stream) }
                    return false
                } catch { return false }
            }
            if failure.status == 401 || failure.code == "not_found" { stop(stream) }
            return false
        } catch { return false }
    }

    private func historyInto(_ stream: LiveStream, after: String?) async throws {
        var cursor = after
        for _ in 0..<maxHistoryPages {
            if stream.stopped { return }
            let answer = try await call(stream.region) {
                try await self.transport.events(stream.region, stream.sessionId, after: cursor)
            }
            let events = answer.data.compactMap {
                QcaEventNormalizer.normalize($0, session: stream.sessionId, previews: imagePreviews, region: stream.region)
            }
            deliver(stream, events)
            if !answer.hasMore || answer.lastId == nil { return }
            cursor = answer.lastId
        }
    }

    private func streamOnce(_ stream: LiveStream) async throws {
        let bytes = try await call(stream.region) {
            try await self.transport.openStream(stream.region, sessionId: stream.sessionId, after: stream.lastFrame)
        }
        if stream.stopped { return }
        let openedAt = Date()
        var settled = false
        var assembler = QcaSseAssembler()
        for try await byte in bytes {
            if stream.stopped { return }
            switch assembler.feed(byte: byte) {
            case .pending:
                continue
            case .frame(let id, let data):
                if !settled { settled = true; stream.attempts = 0 }
                deliverFrame(stream, id: id, data: data)
            case .oversized(let id):
                // An oversized frame is never silently dropped: a healthy stream
                // would otherwise run on with the event permanently missing.
                // Skip the unreadable frame in the tail (its id is a valid resume
                // point), leave the durable cursor behind it, and throw a
                // retryable failure so the pump's bounded reconnect runs history
                // FIRST: history reads complete events over REST with no frame
                // budget, so the full event is recovered, never lost.
                if let id, QcaIds.isEventId(id) { stream.lastFrame = id }
                throw QcaFailure(code: "stream_frame_too_large",
                                 message: "Qoder sent an event too large to read live. Flybots reconnects and rebuilds it from history.",
                                 status: 0)
            }
        }
        // A quiet tail that lived past the stable window also proved health.
        if !settled && Date().timeIntervalSince(openedAt) >= 10 { stream.attempts = 0 }
    }

    private func deliverFrame(_ stream: LiveStream, id: String?, data: String) {
        if let id, QcaIds.isEventId(id) { stream.lastFrame = id }
        guard let raw = try? JSONSerialization.jsonObject(with: Data(data.utf8)),
              let event = QcaEventNormalizer.normalize(raw, session: stream.sessionId, previews: imagePreviews, region: stream.region) else { return }
        deliver(stream, [event])
    }

    private func deliver(_ stream: LiveStream, _ events: [[String: Any]]) {
        if events.isEmpty { return }
        var complete = false
        for event in events {
            if let id = event["id"] as? String, QcaIds.isEventId(id) {
                stream.lastFrame = id
                let type = (event["type"] as? String) ?? ""
                if !streamOnlyTypes.contains(type) && event["delta"] == nil {
                    stream.durable = id
                    complete = true
                }
            }
            foldSummary(stream.sessionId, event)
            onEvent?(stream.sessionId, event)
        }
        if complete {
            if let durable = stream.durable, var cached = sessions[stream.sessionId] {
                cached.cursor = durable
                sessions[stream.sessionId] = cached
            }
            persist()
        }
    }

    /// Keeps the cached session summary honest for the bot list, on the live
    /// path and on history reads alike. The workspace's own projection remains
    /// the conversation authority; this only mirrors what the events establish
    /// (idle alone is never success).
    private func foldSummary(_ sessionId: String, _ event: [String: Any]) {
        guard let cached = sessions[sessionId] else { return }
        sessions[sessionId] = cached.folding(event)
    }

    // MARK: cache persistence

    private func loadCache() {
        guard let data = try? Data(contentsOf: cacheURL),
              let raw = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              (raw["version"] as? Int) == 1 else { return }
        if let botRows = raw["bots"] as? [String: Any] {
            for (id, value) in botRows {
                guard QcaIds.isBotId(id), let row = value as? [String: Any],
                      let region = QcaRegion.parse(row["region"] as? String),
                      let templateId = row["templateId"] as? String, QcaIds.isTemplateId(templateId),
                      let identityId = row["identityId"] as? String, QcaIds.isIdentityId(identityId) else { continue }
                bots[id] = CachedBot(
                    region: region, templateId: templateId, identityId: identityId,
                    name: (row["name"] as? String) ?? "",
                    description: (row["description"] as? String) ?? "",
                    accent: (row["accent"] as? String) ?? accents[0]
                )
            }
        }
        if let sessionRows = raw["sessions"] as? [String: Any] {
            for (id, value) in sessionRows {
                guard QcaIds.isSessionId(id), let row = value as? [String: Any],
                      let botId = row["botId"] as? String, QcaIds.isBotId(botId) else { continue }
                let cursor = (row["cursor"] as? String).flatMap { QcaIds.isEventId($0) ? $0 : nil }
                let outcome = (row["outcome"] as? String).flatMap { outcomes.contains($0) ? $0 : nil } ?? "unknown"
                sessions[id] = CachedSession(
                    botId: botId,
                    title: (row["title"] as? String) ?? "",
                    status: (row["status"] as? String) ?? "idle",
                    updatedAt: (row["updatedAt"] as? Double) ?? 0,
                    preview: (row["preview"] as? String) ?? "",
                    outcome: outcome,
                    cursor: cursor,
                    modelOverride: QcaSessionModel.reported(row["modelOverride"], idKey: "model")
                )
            }
        }
    }

    private func persist() {
        // Explicit eviction, never Dictionary's random iteration order: the
        // least recently updated sessions go first (ties broken by id so the
        // choice is deterministic), and a session with a live stream is kept
        // while any non-streaming session can still be evicted.
        if sessions.count > maxCached {
            let ordered = sessions.sorted { ($0.value.updatedAt, $0.key) < ($1.value.updatedAt, $1.key) }
            var excess = sessions.count - maxCached
            for (id, _) in ordered where streams[id] == nil {
                if excess == 0 { break }
                sessions.removeValue(forKey: id)
                excess -= 1
            }
            for (id, _) in ordered {
                if excess == 0 { break }
                if sessions[id] != nil {
                    sessions.removeValue(forKey: id)
                    excess -= 1
                }
            }
        }
        if bots.count > maxCached {
            // Bots carry no timestamp: keep every bot a retained session still
            // references, then evict the rest in deterministic id order.
            let referenced = Set(sessions.values.map { $0.botId })
            var excess = bots.count - maxCached
            for id in bots.keys.filter({ !referenced.contains($0) }).sorted() {
                if excess == 0 { break }
                bots.removeValue(forKey: id)
                excess -= 1
            }
            if excess > 0 {
                for id in bots.keys.sorted().prefix(excess) { bots.removeValue(forKey: id) }
            }
        }
        var botRows: [String: Any] = [:]
        for (id, bot) in bots {
            botRows[id] = ["region": bot.region.rawValue, "templateId": bot.templateId, "identityId": bot.identityId,
                           "name": bot.name, "description": bot.description, "accent": bot.accent]
        }
        var sessionRows: [String: Any] = [:]
        for (id, session) in sessions {
            var row: [String: Any] = ["botId": session.botId, "title": session.title, "status": session.status,
                                      "updatedAt": session.updatedAt, "preview": session.preview, "outcome": session.outcome]
            if let cursor = session.cursor { row["cursor"] = cursor }
            if let modelOverride = session.modelOverride { row["modelOverride"] = modelOverride.jsObject }
            sessionRows[id] = row
        }
        let payload: [String: Any] = ["version": 1, "bots": botRows, "sessions": sessionRows]
        // A full disk must not break the conversation; the cache rebuilds on the next read.
        if let data = try? JSONSerialization.data(withJSONObject: payload) {
            try? data.write(to: cacheURL, options: .atomic)
        }
    }
}
