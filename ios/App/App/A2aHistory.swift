// Durable local store for imported A2A conversation history on iOS
// (`Application Support/Flybots/a2a-history.json`).
//
// Security boundary:
//  - Holds only sanitized conversation/message/file projections per bot id;
//    refuses any payload containing credential, pin, origin, URL or header keys.
//  - Written atomically with iOS complete file protection so history survives
//    app kills and WebView recycling while staying encrypted at rest.
//  - Purged automatically when a bot is removed (`a2aRemove`).
//
// Foundation only so it can be exercised directly in Swift harnesses too.
import Foundation

final class A2aHistoryStore {
    static let maxConversationsPerBot = 50
    /// Slightly above the JS serializer's 512 KiB trim budget to absorb minor
    /// JSON formatting differences across engines while strictly capping disk use.
    static let maxBotBytes = 600 * 1024
    private static let maxDepth = 16

    private static let forbiddenKeys: Set<String> = [
        "pat", "token", "authorization", "origin", "url", "baseurl", "endpoint",
        "headers", "header", "cookie", "key", "pin", "agenturl", "secret",
        "apikey", "password",
    ]

    private let fileURL: URL
    private var bots: [String: [String: Any]] = [:]

    init(fileURL: URL? = nil) {
        if let fileURL {
            self.fileURL = fileURL
        } else {
            let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            let dir = support.appendingPathComponent("Flybots", isDirectory: true)
            try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            self.fileURL = dir.appendingPathComponent("a2a-history.json")
        }
        load()
    }

    static func containsForbiddenKeys(_ value: Any, depth: Int = 0) -> Bool {
        if depth > maxDepth { return true }
        if let dict = value as? [String: Any] {
            for (k, v) in dict {
                if forbiddenKeys.contains(k.lowercased()) { return true }
                if containsForbiddenKeys(v, depth: depth + 1) { return true }
            }
            return false
        }
        if let array = value as? [Any] {
            for item in array {
                if containsForbiddenKeys(item, depth: depth + 1) { return true }
            }
            return false
        }
        return false
    }

    func readAll(knownBotIds: Set<String>) -> [String: Any] {
        var filtered: [String: Any] = [:]
        for (botId, snapshot) in bots where knownBotIds.contains(botId) {
            if !Self.containsForbiddenKeys(snapshot) {
                filtered[botId] = snapshot
            }
        }
        return ["history": filtered]
    }

    func save(botId: String, snapshot: [String: Any]) throws {
        guard A2aConnection.isBotId(botId) else {
            throw QcaFailure(code: "invalid_request", message: "Invalid A2A agent id.", status: 0)
        }
        guard snapshot.keys.allSatisfy({ $0 == "version" || $0 == "botId" || $0 == "conversations" }),
              let version = snapshot["version"] as? NSNumber, version.intValue == 1,
              (snapshot["botId"] == nil || (snapshot["botId"] as? String) == botId),
              let conversations = snapshot["conversations"] as? [[String: Any]],
              conversations.count <= Self.maxConversationsPerBot else {
            throw QcaFailure(code: "invalid_request", message: "Invalid A2A history snapshot.", status: 0)
        }
        guard !Self.containsForbiddenKeys(snapshot) else {
            throw QcaFailure(code: "invalid_request", message: "The Flybots bridge accepts typed references only, never credentials or URLs.", status: 0)
        }
        guard JSONSerialization.isValidJSONObject(snapshot) else {
            throw QcaFailure(code: "invalid_request", message: "Invalid A2A history snapshot.", status: 0)
        }
        let encoded: Data
        do {
            encoded = try JSONSerialization.data(withJSONObject: snapshot)
        } catch {
            throw QcaFailure(code: "invalid_request", message: "Invalid A2A history snapshot.", status: 0)
        }
        guard encoded.count <= Self.maxBotBytes else {
            throw QcaFailure(code: "invalid_request", message: "A2A history snapshot exceeds size limit.", status: 0)
        }
        let previous = bots[botId]
        if conversations.isEmpty {
            if previous == nil { return }
            bots.removeValue(forKey: botId)
        } else if let normalized = (try? JSONSerialization.jsonObject(with: encoded)) as? [String: Any] {
            bots[botId] = normalized
        } else {
            bots[botId] = snapshot
        }
        do {
            try persist()
        } catch {
            if let previous { bots[botId] = previous } else { bots.removeValue(forKey: botId) }
            throw QcaFailure(code: "unavailable", message: "Could not save conversation history. Check available storage and retry.", status: 0)
        }
    }

    func remove(_ botId: String) {
        guard bots.removeValue(forKey: botId) != nil else { return }
        try? persist()
    }

    private func load() {
        guard let data = try? Data(contentsOf: fileURL),
              let raw = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let map = raw["bots"] as? [String: Any] else { return }
        for (botId, value) in map {
            guard A2aConnection.isBotId(botId),
                  let snapshot = value as? [String: Any],
                  snapshot.keys.allSatisfy({ $0 == "version" || $0 == "botId" || $0 == "conversations" }),
                  let version = snapshot["version"] as? NSNumber, version.intValue == 1,
                  (snapshot["botId"] == nil || (snapshot["botId"] as? String) == botId),
                  let conversations = snapshot["conversations"] as? [[String: Any]],
                  conversations.count <= Self.maxConversationsPerBot,
                  !Self.containsForbiddenKeys(snapshot) else { continue }
            bots[botId] = snapshot
        }
    }

    private func persist() throws {
        let dir = fileURL.deletingLastPathComponent()
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let payload: [String: Any] = ["version": 1, "bots": bots]
        let data = try JSONSerialization.data(withJSONObject: payload)
        var options: Data.WritingOptions = [.atomic]
        #if os(iOS)
        options.insert(.completeFileProtection)
        #endif
        try data.write(to: fileURL, options: options)
    }
}
