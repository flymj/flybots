// Native PM ledger. Only explicit text projections may leave the device vault.
import Foundation
import CryptoKit

struct PMMessage: Codable, Equatable, Identifiable {
    let id, role, text: String
    var chatView: PMObject { ["id": id, "role": role, "text": text] }
}

struct PMThread: Codable, Equatable, Identifiable {
    let id: String // stable contextId even before the remote task exists
    var taskID: String?
    var state = "QUEUED"
    var revision = 0
    var messages: [PMMessage] = []
    var pending: PMMessage?
    var cancelling = false
    var ownerApproval: String?
    var terminal: Bool { ["COMPLETED","FAILED","CANCELED","REJECTED"].contains(state) }
    var chatView: PMObject {
        var view: PMObject = ["id": id, "state": state, "messages": messages.map(\.chatView), "cancelling": cancelling]
        if let pending { view["pending"] = pending.chatView }
        if let ownerApproval { view["ownerApproval"] = ownerApproval }
        return view
    }
    mutating func enqueue(_ draft: String, submission: String = UUID().uuidString) throws {
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, text.utf16.count <= 4096, !text.contains("\0"), !cancelling, pending == nil,
              messages.count < 127, UUID(uuidString: submission) != nil,
              state == "INPUT_REQUIRED" || (state == "QUEUED" && messages.isEmpty) else { throw PMError.invalid }
        pending = PMMessage(id: submission, role: "ROLE_USER", text: text)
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
            // Keep the local cancelled submission visible and deduplicated on a bridge retry.
            if let pending { messages.append(pending) }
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
        let approval = (task["metadata"] as? PMObject)?["fly.pm.ownerApproval"] as? String
        ownerApproval = approval.flatMap { ["pending","denied","resolved"].contains($0) ? $0 : nil }
        messages = all; state = next; taskID = remote; revision = rev; pending = nil
        if terminal { cancelling = false }
    }
}

struct PMContact: Codable, Identifiable {
    let card: PMCard
    var proof: String?
    var state = "pending"
    var threads: [PMThread] = []
    var boundRelay: PMPreset?
    var id: String { card.id }

    func chatView(at now: Int64) -> PMObject {
        let expired = state == "pending" && card.expires <= now
        return ["id": id, "name": card.name, "fingerprint": card.fingerprint,
                "state": expired ? "expired" : state, "status": pairingLabel(at: now)]
    }

    mutating func send(text: String, submission: String, threadId: String?) throws {
        guard state == "active" else { throw PMError.denied }
        // A stale or repeated bridge call must never become another task, even after an ACK.
        for item in threads {
            let history = item.messages + (item.pending.map { [$0] } ?? [])
            if let index = history.firstIndex(where: { $0.id == submission }) {
                guard history[index].role == "ROLE_USER",
                      history[index].text == text.trimmingCharacters(in: .whitespacesAndNewlines),
                      threadId == (index == 0 ? nil : item.id) else { throw PMError.invalid }
                return
            }
        }
        if let threadId {
            guard let i = threads.firstIndex(where: { $0.id == threadId && $0.state == "INPUT_REQUIRED" }),
                  threads[i].taskID != nil else { throw PMError.invalid }
            try threads[i].enqueue(text, submission: submission)
        } else {
            guard threads.filter({ !$0.terminal }).count < 16 else { throw PMError.invalid }
            var item = PMThread(id: UUID().uuidString)
            try item.enqueue(text, submission: submission)
            threads.insert(item, at: 0)
        }
    }

    mutating func cancel(threadId: String) throws {
        guard state == "active" else { throw PMError.denied }
        guard let i = threads.firstIndex(where: { $0.id == threadId }) else { throw PMError.invalid }
        if !threads[i].terminal { threads[i].cancelling = true }
    }

    func pairingLabel(at now: Int64) -> String {
        guard state == "pending" else { return state.capitalized }
        if card.expires <= now { return "Invitation expired" }
        return proof == nil ? "Waiting for owner approval" : "Saved on this phone · Open to pair"
    }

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

enum PMPreset: String, Codable { case google, work104 }

enum PMRelay: Hashable {
    case auto, google, work104, off, custom(String)

    // Only anonymous discovery can choose an origin. Registration/pairing failures
    // must never retry the request, invitation or device identity at a second relay.
    @MainActor func resolve(bound: PMPreset?, workReady: () async -> Bool, googleReady: () async -> Bool) async -> PMRelay? {
        switch self {
        case .off: return nil
        case .work104, .custom: return self
        case .google: return await googleReady() ? .google : nil
        case .auto:
            if bound != .google {
                if await workReady() { return .work104 }
                guard bound == nil, !Task.isCancelled else { return nil }
            }
            return await googleReady() ? .google : nil
        }
    }
}

/// No generic RPC, pairing material or transport settings on the Capacitor surface.
private func pmValidChatID(_ id: String) -> Bool {
    if id.hasPrefix("hub:") {
        let rest = id.dropFirst(4)
        return !rest.isEmpty && rest.utf8.count <= 192 && rest.utf8.allSatisfy {
            (65...90).contains($0) || (97...122).contains($0) || (48...57).contains($0) || $0 == 45 || $0 == 95 || $0 == 58 || $0 == 46
        }
    }
    return pmValidID(id)
}

struct PMChatCommand {
    enum Action {
        case list, open, refresh
        case send(String, String, String?)
        case cancel(String)
    }
    let action: Action
    let contactId: String?

    init(_ fields: [String: String]) throws {
        contactId = fields["contactId"]
        if fields == ["op": "list"] { action = .list; return }
        guard let contactId, pmValidChatID(contactId) else { throw PMError.invalid }
        let thread = fields["threadId"]
        if let thread, !pmValidChatID(thread) { throw PMError.invalid }
        switch fields["op"] {
        case "open" where fields.count == 2: action = .open
        case "refresh" where fields.count == 2: action = .refresh
        case "send":
            guard let text = fields["text"], text.utf16.count <= 4096,
                  let submission = fields["submission"], UUID(uuidString: submission) != nil,
                  fields.count == (thread == nil ? 4 : 5) else { throw PMError.invalid }
            action = .send(text, submission, thread)
        case "cancel" where fields.count == 3:
            guard let thread else { throw PMError.invalid }
            action = .cancel(thread)
        default: throw PMError.invalid
        }
    }
}

struct PMBook: Codable {
    var contacts: [PMContact] = []
    var origin = PMTransport.official // "" is an explicit opt-out
    // New fields are optional so v1 contacts keep their previous choice and trust policy.
    private var explicitPreset: PMPreset?
    private var hasContactBindings: Bool? = true
    private var lastCustom: String?
    func chatView(_ id: String? = nil, notice: String = "") throws -> PMObject {
        let now = PMIdentity.now
        var result: PMObject = ["contacts": contacts.map { $0.chatView(at: now) }]
        if let id {
            guard let contact = contacts.first(where: { $0.id == id }) else { throw PMError.invalid }
            result["conversation"] = ["contactId": id, "threads": contact.threads.map(\.chatView)] as PMObject
            if relay == .off { result["notice"] = "Networking off. Pending requests stay on this phone." }
            else if !notice.isEmpty { result["notice"] = notice }
        }
        return result
    }

    mutating func apply(_ command: PMChatCommand) throws {
        guard let i = contacts.firstIndex(where: { $0.id == command.contactId }) else { throw PMError.invalid }
        switch command.action {
        case let .send(text, submission, thread):
            try contacts[i].send(text: text, submission: submission, threadId: thread)
        case let .cancel(thread):
            try contacts[i].cancel(threadId: thread)
        default: throw PMError.invalid
        }
    }

    var relay: PMRelay {
        if origin.isEmpty { return .off }
        if origin == PMTransport.official { return explicitPreset == .google ? .google : .auto }
        if explicitPreset == .work104 { return .work104 }
        return .custom(origin)
    }
    var customRelay: String? {
        if case .custom(let value) = relay { return value }
        return lastCustom
    }
    mutating func selectRelay(_ choice: PMRelay) throws {
        let previous = customRelay
        switch choice {
        case .off: origin = ""
        case .auto, .google: origin = PMTransport.official
        case .work104: origin = PMWorkRelay.origin
        case .custom(let value):
            _ = try PMTransport.endpoint(value)
            origin = value
        }
        explicitPreset = choice == .work104 ? .work104 : (choice == .google ? .google : nil)
        if case .custom = choice { lastCustom = nil } else { lastCustom = previous }
    }

    mutating func preserveLegacyBindings() {
        // Legacy books stored only the Google origin. A missing proof means
        // pairing already reached the owner, even when approval is pending.
        guard hasContactBindings != true else { return }
        hasContactBindings = true
        guard relay == .auto else { return }
        for i in contacts.indices where contacts[i].boundRelay == nil && contacts[i].proof == nil {
            contacts[i].boundRelay = .google
        }
    }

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
        var book = try JSONDecoder().decode(PMBook.self, from: AES.GCM.open(box, using: storageKey,
                                          authenticating: Data(identity.publicKey.utf8)))
        book.preserveLegacyBindings()
        return book
    }
    func save(_ book: PMBook) throws {
        let data = try JSONEncoder().encode(book)
        guard let sealed = try AES.GCM.seal(data, using: storageKey, authenticating: Data(identity.publicKey.utf8)).combined
        else { throw PMError.storage }
        try sealed.write(to: file, options: [.atomic, .completeFileProtection])
    }
}
