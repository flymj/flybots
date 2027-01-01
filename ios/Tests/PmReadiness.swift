import Foundation
import Security

private final class PMTestSpace: URLProtectionSpace, @unchecked Sendable {
    var fixture: SecTrust?
    override var serverTrust: SecTrust? { fixture }
}

private final class PMTestSender: NSObject, URLAuthenticationChallengeSender {
    func use(_ credential: URLCredential, for challenge: URLAuthenticationChallenge) {}
    func continueWithoutCredential(for challenge: URLAuthenticationChallenge) {}
    func cancel(_ challenge: URLAuthenticationChallenge) {}
}

@main struct PMReadinessTests {
    @MainActor static func main() async throws {
        func check(_ condition: @autoclosure () -> Bool, _ message: String) throws {
            if !condition() { throw NSError(domain: message, code: 1) }
        }
        let request = PMReadiness.request()
        try check(request.url?.absoluteString == "https://voxloom.cloud.run/relay/v1/readiness", "fixed URL")
        try check(request.httpMethod == "GET" && request.httpBody == nil && !request.httpShouldHandleCookies, "anonymous request")
        try check(request.timeoutInterval == 5 && PMReadiness.retryInterval == 300, "bounded timing")
        var gate = PMReadinessGate()
        let now = Date(timeIntervalSince1970: 1_000)
        try check(gate.shouldCheck(now: now, retry: false), "first check")
        try check(!gate.shouldCheck(now: now.addingTimeInterval(299), retry: false), "rate limit")
        try check(gate.shouldCheck(now: now.addingTimeInterval(299), retry: true), "manual retry")
        try check(gate.shouldCheck(now: now.addingTimeInterval(599), retry: false), "later retry")
        let good = Data(#"{"ready":true,"protocol":"voxloom.pm-relay.v1","admission":"signed-members.v1"}"#.utf8)
        func response(_ status: Int, _ url: URL = PMReadiness.url, _ contentType: String = "application/json") -> HTTPURLResponse {
            HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: ["Content-Type":contentType])!
        }
        try check(PMReadiness.accepts(good, response(200)), "ready")
        try check(!PMReadiness.accepts(good, response(403)), "private")
        try check(!PMReadiness.accepts(good, response(200, URL(string:"https://evil.example/relay/v1/readiness")!)), "redirect")
        try check(!PMReadiness.accepts(good, response(200, PMReadiness.url, "text/plain")), "content type")
        try check(!PMReadiness.accepts(Data(repeating: 32, count: 4097), response(200)), "size bound")
        let session = URLSession(configuration: .ephemeral)
        defer { session.invalidateAndCancel() }
        let task = session.dataTask(with: request)
        var redirected: URLRequest? = request
        PMNoRedirect().urlSession(session, task: task, willPerformHTTPRedirection: response(302), newRequest: request) { redirected = $0 }
        try check(redirected == nil, "redirect refused")
        for bad in [#"{"ready":1,"protocol":"voxloom.pm-relay.v1","admission":"signed-members.v1"}"#,
                    #"{"ready":true,"protocol":"other","admission":"signed-members.v1"}"#,
                    #"{"ready":true,"protocol":"voxloom.pm-relay.v1","admission":"signed-members.v1","url":"https://evil.example"}"#] {
            try check(!PMReadiness.accepts(Data(bad.utf8), response(200)), "bad payload")
        }
        try check((try? PMTransport.endpoint(PMTransport.official)) == nil, "no bypass")
        let official = try PMTransport.endpoint(PMTransport.official, allowOfficial:true)
        try check(official.absoluteString == "wss://voxloom.cloud.run/relay/v1/connect", "official endpoint")
        try check((try? PMTransport.endpoint("https://voxloom.cloud.run.evil.example/path")) == nil, "invalid path")
        let custom = try PMTransport.endpoint("https://custom.example")
        try check(custom.absoluteString == "wss://custom.example/relay/v1/connect", "custom endpoint")
        var original = PMBook(); original.origin = "https://custom.example"
        let restored = try JSONDecoder().decode(PMBook.self, from: JSONEncoder().encode(original))
        try check(restored.origin == original.origin, "preserve custom")
        original.origin = ""
        let off = try JSONDecoder().decode(PMBook.self, from: JSONEncoder().encode(original))
        try check(off.origin.isEmpty, "preserve off")
        let legacy = Data(#"{"contacts":[],"origin":"https://custom.example"}"#.utf8)
        var book = try JSONDecoder().decode(PMBook.self, from: legacy)
        try check(book.relay == .custom("https://custom.example"), "legacy self-hosted")
        try check(PMBook().relay == .auto && off.relay == .off, "auto by default and preserve explicit opt-out")
        let probe = PMWorkRelay.request()
        try check(probe.url?.absoluteString == "https://30.21.200.104:27443/relay/v1/health" &&
                  probe.httpMethod == "GET" && probe.httpBody == nil && !probe.httpShouldHandleCookies &&
                  probe.timeoutInterval == 4 && probe.value(forHTTPHeaderField: "Authorization") == nil, "anonymous work probe")
        let ok = Data(#"{"ok":true}"#.utf8)
        try check(PMWorkRelay.acceptsHealth(ok, response(200, PMWorkRelay.health)), "healthy")
        try check(!PMWorkRelay.acceptsHealth(ok, response(200)) &&
                  !PMWorkRelay.acceptsHealth(ok, response(403, PMWorkRelay.health)) &&
                  !PMWorkRelay.acceptsHealth(ok, response(200, PMWorkRelay.health, "text/plain")) &&
                  !PMWorkRelay.acceptsHealth(Data(#"{"ok":1}"#.utf8), response(200, PMWorkRelay.health)) &&
                  !PMWorkRelay.acceptsHealth(Data(#"{"ok":true,"url":"https://other.example"}"#.utf8), response(200, PMWorkRelay.health)),
                  "work response must be exact")
        func route(_ choice: PMRelay, bound: PMPreset? = nil, work: Bool, google: Bool,
                   expected: PMRelay?, probes: [PMPreset]) async throws {
            var calls: [PMPreset] = []
            let resolved = await choice.resolve(bound: bound, workReady: {
                calls.append(.work104); return work
            }, googleReady: {
                calls.append(.google); return google
            })
            try check(resolved == expected && calls == probes, "discovery order and choice")
        }
        try await route(.auto, work: true, google: true, expected: .work104, probes: [.work104])
        try await route(.auto, work: false, google: true, expected: .google, probes: [.work104, .google])
        try await route(.auto, work: false, google: false, expected: nil, probes: [.work104, .google])
        try await route(.auto, bound: .work104, work: false, google: true, expected: nil, probes: [.work104])
        try await route(.auto, bound: .google, work: true, google: false, expected: nil, probes: [.google])
        try await route(.off, work: true, google: true, expected: nil, probes: [])
        try await route(.work104, work: false, google: true, expected: .work104, probes: [])
        try await route(.google, work: true, google: false, expected: nil, probes: [.google])
        try await route(book.relay, work: true, google: true, expected: book.relay, probes: [])
        let me = PMIdentity(key: .init())
        let member = try JSONDecoder().decode([String:String].self, from: Data(me.publicIdentity.utf8))
        try check(member == ["engineId": me.engineId, "publicKey": me.publicKey], "only public enrollment fields")
        let card = PMCard(tag: "fly.pm.v1", engineId: me.engineId, publicKey: me.publicKey,
                          agentId: "pm", id: "old", name: "Earlier contact", expires: 1)
        var thread = PMThread(id: "context")
        try thread.enqueue("Preserve this request")
        book.contacts = [PMContact(card: card, state: "active", threads: [thread])]
        let saved = PMContact(card: card, proof: "unused")
        try check(saved.pairingLabel(at: 0).contains("Open to pair"), "not delivered")
        try check(PMContact(card: card).pairingLabel(at: 0).contains("owner approval"), "delivered")
        try check(saved.pairingLabel(at: 1).contains("expired"), "expired")
        try check(book.contacts[0].pairingLabel(at: 2) == "Active", "active outlives invite")
        if ProcessInfo.processInfo.environment["FLYBOTS_TEST_104"] == "1" {
            // Exercise URLSession's async bytes delegate, not just the trust callback in isolation.
            let available = await PMWorkRelay.check()
            try check(available, "pinned 104 discovery")
            let client = try PMTransport(me, origin: PMWorkRelay.origin, work104: true)
            defer { client.close() }
            try await client.connect()
        }
        var legacyGoogle = try JSONDecoder().decode(PMBook.self, from: Data(#"{"contacts":[],"origin":"https://voxloom.cloud.run"}"#.utf8))
        legacyGoogle.contacts = [book.contacts[0], PMContact(card: card, proof: "unused"), PMContact(card: card)]
        legacyGoogle.preserveLegacyBindings()
        try check(legacyGoogle.relay == .auto && legacyGoogle.contacts.map(\.boundRelay) == [.google, nil, .google],
                  "unpaired legacy default can discover, previously delivered pairs stay on Google")
        legacyGoogle.contacts[1].boundRelay = .work104
        let rebound = try JSONDecoder().decode(PMBook.self, from: JSONEncoder().encode(legacyGoogle))
        try check(rebound.contacts[1].boundRelay == .work104, "remember work peer")
        try book.selectRelay(.work104)
        book = try JSONDecoder().decode(PMBook.self, from: JSONEncoder().encode(book))
        try check(book.relay == .work104 && book.origin == "https://30.21.200.104:27443", "work network persisted")
        try check(book.customRelay == "https://custom.example", "remember custom relay")
        let work = try PMTransport.endpoint(book.origin, work104: true)
        try check(work.absoluteString == "wss://30.21.200.104:27443/relay/v1/connect", "fixed work endpoint")
        for other in ["", PMTransport.official, "https://30.21.200.104", "https://30.21.200.104:27443/",
                      "wss://30.21.200.104:27443", "https://30.21.200.104:27443@evil.invalid", "https://custom.example"] {
            try check((try? PMTransport.endpoint(other, allowOfficial: true, work104: true)) == nil, "work origin is exact")
        }
        try check(!PMNoRedirect(work104: true).canRegister && PMNoRedirect().canRegister, "no registration before pin")
        func authenticate(_ delegate: PMNoRedirect, _ host: String, _ port: Int,
                          _ leaf: SecCertificate? = nil) throws -> URLSession.AuthChallengeDisposition? {
            let space = PMTestSpace(host: host, port: port, protocol: "https", realm: nil,
                                    authenticationMethod: NSURLAuthenticationMethodServerTrust)
            if let leaf {
                var trust: SecTrust?
                guard SecTrustCreateWithCertificates(leaf, SecPolicyCreateSSL(true, host as CFString), &trust) == errSecSuccess
                else { throw PMError.invalid }
                space.fixture = trust
            }
            let challenge = URLAuthenticationChallenge(protectionSpace: space, proposedCredential: nil,
                previousFailureCount: 0, failureResponse: nil, error: nil, sender: PMTestSender())
            var answer: URLSession.AuthChallengeDisposition?
            delegate.urlSession(session, didReceive: challenge) { disposition, _ in answer = disposition }
            return answer
        }
        let standard = try authenticate(PMNoRedirect(), "voxloom.cloud.run", 443)
        let missing = try authenticate(PMNoRedirect(work104: true), PMWorkRelay.host, PMWorkRelay.port)
        try check(standard == .performDefaultHandling && missing == .cancelAuthenticationChallenge, "scoped trust")
        try book.selectRelay(.off)
        try check(book.relay == .off && book.origin.isEmpty, "work to off")
        try book.selectRelay(.google)
        book = try JSONDecoder().decode(PMBook.self, from: JSONEncoder().encode(book))
        try check(book.relay == .google && (try? PMTransport.endpoint(book.origin)) == nil, "still require official readiness")
        try book.selectRelay(.custom(book.customRelay!))
        try check(book.origin == "https://custom.example" && book.contacts.first?.card == card &&
                  book.contacts.first?.threads == [thread], "preserve contacts and pending requests")
        do {
            try book.selectRelay(.custom("https://bad.example/private"))
            throw NSError(domain: "invalid custom relay accepted", code: 2)
        } catch PMError.invalid {}
        try check(book.origin == "https://custom.example", "invalid choice cannot switch networks")
        if let path = CommandLine.arguments.dropFirst().first {
            // Optional public DER fixture, never a private key or a live connection.
            let der = try Data(contentsOf: URL(fileURLWithPath: path))
            guard let leaf = SecCertificateCreateWithData(nil, der as CFData) else { throw PMError.invalid }
            let valid = Date(timeIntervalSince1970: 1_800_000_000)
            try check(PMWorkRelay.accepts(leaf, at: valid), "104 leaf accepted")
            try check(!PMWorkRelay.accepts(leaf, at: Date(timeIntervalSince1970: 1_798_363_518)), "premature")
            try check(!PMWorkRelay.accepts(leaf, at: Date(timeIntervalSince1970: 1_829_899_520)), "expired")
            var altered = der
            altered[altered.count - 1] ^= 1
            guard let mismatch = SecCertificateCreateWithData(nil, altered as CFData) else { throw PMError.invalid }
            try check(!PMWorkRelay.accepts(mismatch, at: valid), "wrong leaf with same public key")
            let pinned = PMNoRedirect(work104: true)
            let wrongHost = try authenticate(pinned, "other.example", PMWorkRelay.port, leaf)
            let wrongPort = try authenticate(pinned, PMWorkRelay.host, 443, leaf)
            let wrongLeaf = try authenticate(pinned, PMWorkRelay.host, PMWorkRelay.port, mismatch)
            try check([wrongHost, wrongPort, wrongLeaf].allSatisfy { $0 == .cancelAuthenticationChallenge } &&
                      !pinned.canRegister, "reject mismatched trust")
            let approved = try authenticate(pinned, PMWorkRelay.host, PMWorkRelay.port, leaf)
            let live = PMWorkRelay.accepts(leaf)
            try check(approved == (live ? .useCredential : .cancelAuthenticationChallenge) &&
                      pinned.canRegister == live && !PMNoRedirect(work104: true).canRegister, "per-session pin")
        }
        try checkChat()
        print("PM readiness and chat checks passed")
    }

    private static func checkChat() throws {
        func check(_ condition: Bool, _ message: String) throws {
            if !condition { throw NSError(domain: message, code: 2) }
        }
        let device = PMIdentity(key: .init())
        let id = UUID().uuidString
        let card = PMCard(tag: "fly.pm.v1", engineId: device.engineId, publicKey: device.publicKey,
                          agentId: "hidden_agent", id: id, name: "Test PM", expires: PMIdentity.now + 60_000)
        let other = PMCard(tag: card.tag, engineId: card.engineId, publicKey: card.publicKey,
                           agentId: "other_agent", id: "other", name: "Other PM", expires: 1)
        var book = PMBook()
        try book.selectRelay(.custom("https://private.invalid"))
        book.contacts = [PMContact(card: card, proof: "hidden_proof"),
                         PMContact(card: other, threads: [PMThread(id: "different_context")])]
        let list = try book.chatView()
        let contacts = list["contacts"] as! [PMObject]
        try check(list.count == 1 && contacts.count == 2 &&
                  Set(contacts[0].keys) == ["id","name","state","status","fingerprint"] &&
                  contacts[0]["state"] as? String == "pending" && contacts[1]["state"] as? String == "expired",
                  "local list and unconfirmed expiry")
        let submission = UUID().uuidString
        let send = try PMChatCommand(["op": "send", "contactId": id, "submission": submission, "text": "First"])
        for bad in [["op": "list", "proof": "hidden"], ["op": "open", "contactId": id, "origin": "private"],
                    ["op": "refresh", "contactId": "pm:" + id], ["op": "approve", "contactId": id],
                    ["op": "send", "contactId": id, "submission": "wrong", "text": "Hello"],
                    ["op": "cancel", "contactId": id], ["op": "cancel", "contactId": id, "threadId": "../other"]] {
            try check((try? PMChatCommand(bad)) == nil, "reject invalid chat command")
        }
        try check((try? book.apply(send)) == nil && book.contacts[0].threads.isEmpty, "no send before approval")
        book.contacts[0].state = "active"
        try book.apply(send)
        let file = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: file) }
        let vault = PMVault(identity: device, file: file, storageKey: .init(size: .bits256))
        try vault.save(book)
        book = try vault.read()
        try book.apply(send)
        let first = book.contacts[0].threads[0]
        try check(book.contacts[0].threads.count == 1 && first.pending?.id == submission, "retry the durable queue")
        let changed = try PMChatCommand(["op": "send", "contactId": id, "submission": submission, "text": "Different"])
        try check((try? book.apply(changed)) == nil, "a submission cannot be changed")
        let rpc = try first.request()
        let sent = (rpc["params"] as! PMObject)["message"] as! PMObject
        try check(sent["contextId"] as? String == first.id && sent["messageId"] as? String == submission,
                  "preserve message and context across restart")
        func response(_ call: PMObject, _ state: String, _ revision: Int, _ messages: [PMMessage]) -> PMObject {
            let history: [PMObject] = messages.map {
                ["taskId": "remote_task", "contextId": first.id, "messageId": $0.id, "role": $0.role, "parts": [["text": $0.text]]]
            }
            let task: PMObject = ["id": "remote_task", "contextId": first.id, "history": history,
                                  "metadata": ["fly.pm.revision": revision, "fly.pm.ownerApproval": revision == 1 ? "pending" : "resolved"] as PMObject,
                                  "status": ["state": "TASK_STATE_" + state]]
            let result: PMObject = call["method"] as? String == "SendMessage" ? ["task": task] : task
            return ["jsonrpc": "2.0", "id": call["id"]!, "result": result]
        }
        var history = [first.pending!]
        try book.contacts[0].threads[0].consume(response(rpc, "WORKING", 1, history), for: rpc)
        try book.apply(send)
        let opened = try book.chatView(id)
        let conversation = opened["conversation"] as! PMObject
        let threads = conversation["threads"] as! [PMObject]
        try check(conversation["contactId"] as? String == id && threads.count == 1 && threads[0]["ownerApproval"] as? String == "pending",
                  "single chat, approval visible, no duplicate on acknowledged retry")
        let encoded = String(decoding: try JSONSerialization.data(withJSONObject: opened), as: UTF8.self)
        for hidden in [device.engineId, device.publicKey, "hidden_agent", "hidden_proof", "private.invalid", "remote_task", "different_context"] {
            try check(!encoded.contains(hidden), "chat projection must omit private fields and other conversations")
        }
        let poll = try book.contacts[0].threads[0].request()
        history.append(PMMessage(id: "question", role: "ROLE_AGENT", text: "Please clarify"))
        try book.contacts[0].threads[0].consume(response(poll, "INPUT_REQUIRED", 2, history), for: poll)
        let followup = try PMChatCommand(["op": "send", "contactId": id, "threadId": first.id,
                                         "submission": UUID().uuidString, "text": "More detail"])
        try book.apply(followup)
        try book.apply(followup)
        let answer = try book.contacts[0].threads[0].request()
        let message = (answer["params"] as! PMObject)["message"] as! PMObject
        try check(message["taskId"] as? String == "remote_task" && message["contextId"] as? String == first.id,
                  "continue the correct input request")
        history.append(book.contacts[0].threads[0].pending!)
        history.append(PMMessage(id: "result", role: "ROLE_AGENT", text: "Done"))
        try book.contacts[0].threads[0].consume(response(answer, "COMPLETED", 3, history), for: answer)
        try book.apply(followup)
        try check(book.contacts[0].threads[0].messages == history, "follow-up replay after completion")
        try book.selectRelay(.off)
        let second = try PMChatCommand(["op": "send", "contactId": id, "submission": UUID().uuidString, "text": "Next"])
        try book.apply(second)
        let queued = book.contacts[0].threads[0]
        let cancel = try PMChatCommand(["op": "cancel", "contactId": id, "threadId": queued.id])
        try book.apply(cancel)
        let cancellation = try book.contacts[0].threads[0].request()
        try check(cancellation["method"] as? String == "CancelSubmission" && book.contacts[0].threads.count == 2 &&
                  queued.id != first.id && (try book.chatView(id))["notice"] != nil, "new offline task and cancellation")
        let reply: PMObject = ["jsonrpc": "2.0", "id": cancellation["id"]!, "result": NSNull()]
        try book.contacts[0].threads[0].consume(reply, for: cancellation)
        try book.apply(second)
        book.contacts[0].state = "revoked"
        try check((try? book.apply(second)) == nil && (try? book.apply(cancel)) == nil &&
                  book.contacts[0].threads.count == 2 && book.contacts[0].threads[0].state == "CANCELED" &&
                  book.contacts[0].threads[1].messages == history && (try book.chatView(id))["conversation"] != nil,
                  "revocation blocks writes and retains readable history")
    }
}
