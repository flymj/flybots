// Native-only, text-only PM conversations. Preserve the submission before sending it.
import Foundation
import CryptoKit

struct PMMessage: Codable, Equatable, Identifiable {
    let id, role, text: String
}

struct PMThread: Codable, Equatable, Identifiable {
    let id: String // stable contextId even before the remote task exists
    var taskID: String?
    var state = "QUEUED"
    var revision = 0
    var messages: [PMMessage] = []
    var pending: PMMessage?
    var cancelling = false
    var terminal: Bool { ["COMPLETED","FAILED","CANCELED","REJECTED"].contains(state) }
    mutating func enqueue(_ draft: String) throws {
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, text.utf16.count <= 4096, !text.contains("\0"), !cancelling, pending == nil,
              state == "INPUT_REQUIRED" || (state == "QUEUED" && messages.isEmpty) else { throw PMError.invalid }
        pending = PMMessage(id: UUID().uuidString, role: "ROLE_USER", text: text)
    }
    func request() throws -> PMObject {
        let method: String, params: PMObject
        if cancelling {
            if let taskID { method = "CancelTask"; params = ["id":taskID] }
            else if let pending { method = "CancelSubmission"; params = ["messageId":pending.id] }
            else { throw PMError.invalid }
        } else if let pending {
            method = "SendMessage"
            var message: PMObject = ["messageId":pending.id,"contextId":id,"role":pending.role,"parts":[["text":pending.text]]]
            if let taskID { message["taskId"] = taskID }
            params = ["message":message,"configuration":["returnImmediately":true]]
        } else {
            guard let taskID else { throw PMError.invalid }
            method = "GetTask"; params = ["id":taskID]
        }
        return ["jsonrpc":"2.0","id":UUID().uuidString,"method":method,"params":params]
    }
    mutating func consume(_ reply: PMObject, for rpc: PMObject) throws {
        guard reply["jsonrpc"] as? String == "2.0", let replyId = reply["id"] as? String,
              replyId == rpc["id"] as? String, !terminal else { throw PMError.invalid }
        if cancelling, taskID == nil, reply["result"] is NSNull {
            state = "CANCELED"; pending = nil; cancelling = false
            return
        }
        guard let result = reply["result"] as? PMObject,
              let task = (rpc["method"] as? String == "SendMessage" ? result["task"] as? PMObject : result),
              let remote = task["id"] as? String, pmValidID(remote), taskID == nil || remote == taskID,
              task["contextId"] as? String == id,
              let rev = (task["metadata"] as? PMObject)?["fly.pm.revision"] as? Int, rev >= max(1, revision),
              let status = (task["status"] as? PMObject)?["state"] as? String, status.hasPrefix("TASK_STATE_"),
              let history = task["history"] as? [PMObject], (1...128).contains(history.count) else { throw PMError.invalid }
        let next = String(status.dropFirst("TASK_STATE_".count))
        guard ["SUBMITTED","WORKING","INPUT_REQUIRED","COMPLETED","FAILED","REJECTED","CANCELED"].contains(next)
        else { throw PMError.invalid }
        var seen = Set<String>()
        let all: [PMMessage] = try history.map { raw in
            guard let mid = raw["messageId"] as? String, pmValidID(mid), seen.insert(mid).inserted,
                  raw["taskId"] as? String == remote, raw["contextId"] as? String == id,
                  let role = raw["role"] as? String, role == "ROLE_AGENT" || role == "ROLE_USER",
                  let parts = raw["parts"] as? [PMObject], parts.count == 1, parts[0].count == 1,
                  let text = parts[0]["text"] as? String, !text.isEmpty, text.utf16.count <= 4096 else { throw PMError.invalid }
            return PMMessage(id: mid, role: role, text: text)
        }
        var expected = messages
        if let pending, !cancelling || taskID == nil || seen.contains(pending.id) { expected.append(pending) }
        guard all.starts(with: expected), all.dropFirst(expected.count).allSatisfy({ $0.role == "ROLE_AGENT" }),
              rev > revision || (all == messages && next == state) else { throw PMError.invalid }
        messages = all; state = next; taskID = remote; revision = rev; pending = nil
        if terminal { cancelling = false }
    }
}

struct PMContact: Codable, Identifiable {
    let card: PMCard
    var proof: String?
    var state = "pending"
    var threads: [PMThread] = []
    var id: String { card.id }

    mutating func pair(over transport: PMTransport) async throws {
        var body: PMObject = ["op":"pair"]
        if let proof { body["proof"] = proof }
        do {
            let response = try await transport.post(card, body)
            guard let status = response["state"] as? String, status == "active" || status == "pending",
                  response["agentId"] as? String == card.agentId else { throw PMError.invalid }
            state = status
            proof = nil
        } catch PMError.denied {
            state = "revoked"; proof = nil
        }
    }
}

struct PMBook: Codable {
    var contacts: [PMContact] = []
    var origin = PMTransport.official // "" is an explicit opt-out
    mutating func add(_ text: String) throws -> String {
        let (card, proof) = try PMCard.parse(text.trimmingCharacters(in: .whitespacesAndNewlines))
        if let old = contacts.first(where: { $0.id == card.id }) {
            guard old.card == card, old.state != "revoked" else { throw PMError.invalid }
        } else {
            contacts.insert(PMContact(card: card, proof: proof), at: 0)
        }
        return card.id
    }
}

/// Separate keys for network signatures and local storage. A lost key never silently rebinds a book.
struct PMVault {
    let identity: PMIdentity
    let file: URL
    let storageKey: SymmetricKey

    func read() throws -> PMBook {
        guard FileManager.default.fileExists(atPath: file.path) else { return PMBook() }
        let box = try AES.GCM.SealedBox(combined: Data(contentsOf: file))
        return try JSONDecoder().decode(PMBook.self, from: AES.GCM.open(box, using: storageKey,
                                      authenticating: Data(identity.publicKey.utf8)))
    }
    func save(_ book: PMBook) throws {
        let data = try JSONEncoder().encode(book)
        guard let sealed = try AES.GCM.seal(data, using: storageKey, authenticating: Data(identity.publicKey.utf8)).combined
        else { throw PMError.storage }
        try sealed.write(to: file, options: [.atomic, .completeFileProtection])
    }
}
