// Standalone CryptoKit client. Run with VoxLoom scripts/pm-interop.ts on macOS.
import Foundation
import CryptoKit

@main struct PMInterop {
    static func main() async throws {
        let me = PMIdentity(key: .init())
        print(me.engineId + " " + me.publicKey)
        fflush(stdout)
        guard let origin = readLine(), let text = readLine() else { throw PMError.invalid }
        var book = PMBook()
        guard PMCard.isInvitation(" \n" + text + "\n"),
              !PMCard.isInvitation(#"{"format":"flybots.a2a.v1"}"#),
              !PMCard.isInvitation("https://example.org/fly.pm.v1."),
              PMCard.isInvitation("fly.pm.v2.invalid"),
              (try? book.add("fly.pm.v2.invalid")) == nil, book.contacts.isEmpty else { throw PMError.invalid }
        let contactId = try book.add(text)
        let duplicate = try book.add(text)
        guard duplicate == contactId, book.contacts.count == 1,
              (try? book.add(text + "x")) == nil,
              (try? PMTransport.endpoint(PMTransport.official)) == nil,
              (try? PMTransport.endpoint("https://example.org/another/path")) == nil,
              (try? PMTransport.endpoint("http://example.org")) == nil else { throw PMError.invalid }
        let tmp = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: tmp) }
        let vault = PMVault(identity: me, file: tmp, storageKey: .init(size: .bits256))
        try vault.save(book)
        let other = PMVault(identity: PMIdentity(key: .init()), file: tmp, storageKey: vault.storageKey)
        guard (try? other.read()) == nil else { throw PMError.invalid }
        book = try vault.read()
        var contact = book.contacts[0]
        let client = try PMTransport(me, origin: origin)
        defer { client.close() }
        try await client.connect()
        try await contact.pair(over: client)
        guard contact.state == "pending" else { throw PMError.invalid }
        print("pending"); fflush(stdout)
        guard readLine() == "grant" else { throw PMError.invalid }
        try await contact.pair(over: client)
        guard contact.state == "active" else { throw PMError.invalid }
        var item = PMThread(id: UUID().uuidString)
        try item.enqueue("Test from Swift")
        contact.threads.append(item)
        book.contacts[0] = contact
        try vault.save(book)
        item = try vault.read().contacts[0].threads[0]
        for _ in 0..<2 {
            let rpc = try vault.read().contacts[0].threads[0].request()
            let response = try await client.post(contact.card, ["op":"rpc","rpc":rpc])
            var restored = try vault.read().contacts[0].threads[0]
            try restored.consume(response, for: rpc)
            if let prior = item.taskID, prior != restored.taskID { throw PMError.invalid }
            item = restored
        }
        guard item.state == "SUBMITTED" else { throw PMError.invalid }
        print("submitted"); fflush(stdout)
        guard readLine() == "complete" else { throw PMError.invalid }
        let rpc = try item.request()
        let response = try await client.post(contact.card, ["op":"rpc","rpc":rpc])
        var wrong = response
        wrong["id"] = "unrelated"
        if (try? item.consume(wrong, for: rpc)) != nil { throw PMError.invalid }
        try item.consume(response, for: rpc)
        guard item.state == "COMPLETED", item.messages.last?.text == "Done", item.messages.count == 2,
              contactId == contact.id else { throw PMError.invalid }
        let terminal = item
        guard (try? item.enqueue("should fail")) == nil, item == terminal else { throw PMError.invalid }
        print("completed")
    }
}
