import SwiftUI
import CryptoKit

@MainActor final class PMStore: ObservableObject {
    @Published private(set) var book: PMBook
    @Published private(set) var syncing = false
    @Published var notice = ""
    @Published private(set) var officialAvailable = false
    let vault: PMVault
    private var active: PMTransport?
    private var generation = 0
    private var readinessGate = PMReadinessGate()
    init() throws {
        let root = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask,
                                               appropriateFor: nil, create: true)
        var folder = root.appendingPathComponent("PMContacts", isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        var attributes = URLResourceValues()
        attributes.isExcludedFromBackup = true
        try folder.setResourceValues(attributes)
        let file = folder.appendingPathComponent("contacts.v1")
        let account = "pm-link-v1-device"
        let keys = KeychainStore.shared
        let raw: Data
        if let prior = try keys.string(for: account) {
            raw = try Data(pmURL: prior, size: 64)
        } else {
            guard !FileManager.default.fileExists(atPath: file.path) else { throw PMError.storage }
            raw = Curve25519.Signing.PrivateKey().rawRepresentation + SymmetricKey(size: .bits256).withUnsafeBytes { Data($0) }
            try keys.set(raw.pmURL, for: account)
        }
        vault = try PMVault(identity: PMIdentity(key: .init(rawRepresentation: raw.prefix(32))),
                            file: file, storageKey: SymmetricKey(data: raw.suffix(32)))
        book = try vault.read()
    }
    func stop() {
        generation += 1
        active?.close()
        active = nil
    }
    @discardableResult func change(_ edit: (inout PMBook) throws -> Void) -> Bool {
        var next = book
        do {
            try edit(&next)
            try vault.save(next)
            // Never overwrite a new local decision with an in-flight reply.
            stop()
            if next.origin != book.origin { retryOfficial() }
            book = next
            notice = ""
            return true
        } catch PMError.expired { notice = "Invitation expired. Ask the owner for a new one." }
        catch PMError.invalid { notice = "Check the invitation, relay or request and try again." }
        catch { notice = "Could not save. Check device storage and unlock the phone." }
        return false
    }
    func importInvitation(_ text: String) -> String? {
        var id: String?
        return change({ id = try $0.add(text) }) ? id : nil
    }
    func retryOfficial() {
        readinessGate.reset()
        officialAvailable = false
    }
    func refresh(_ id: String, retry: Bool = false) async {
        guard !syncing, !book.origin.isEmpty,
              let index = book.contacts.firstIndex(where: { $0.id == id && $0.state != "revoked" }) else { return }
        syncing = true
        defer { stop(); syncing = false }
        do {
            let origin = book.origin, expectedGeneration = generation
            if origin == PMTransport.official {
                if readinessGate.shouldCheck(now: Date(), retry: retry) {
                    let ready = await PMReadiness.check()
                    guard generation == expectedGeneration, book.origin == origin, !Task.isCancelled else {
                        readinessGate.reset()
                        return
                    }
                    officialAvailable = ready
                }
                guard officialAvailable else { notice = "Official relay unavailable. Pending requests stay on this phone."; return }
            }
            var contact = book.contacts[index]
            guard generation == expectedGeneration, book.origin == origin, !Task.isCancelled else { return }
            let client = try PMTransport(vault.identity, origin: origin, officialReady: origin == PMTransport.official && officialAvailable)
            active = client
            try await client.connect()
            try await contact.pair(over: client)
            func persist() throws {
                guard active === client, !Task.isCancelled else { throw CancellationError() }
                var next = book
                next.contacts[index] = contact
                if next.contacts[index].state != book.contacts[index].state ||
                    next.contacts[index].proof != book.contacts[index].proof ||
                    next.contacts[index].threads != book.contacts[index].threads {
                    try vault.save(next)
                    book = next
                }
            }
            try persist()
            notice = ""
            guard contact.state == "active" else { return }
            for n in contact.threads.indices where !contact.threads[n].terminal {
                guard active === client, !Task.isCancelled else { return }
                let rpc = try contact.threads[n].request()
                let result = try await client.post(contact.card, ["op":"rpc","rpc":rpc])
                try contact.threads[n].consume(result, for: rpc)
                try persist()
            }
        } catch {
            if active != nil && !Task.isCancelled { notice = "Refresh failed. Pending requests stay on this phone." }
        }
    }
}

@MainActor struct PMLinksView: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var phase
    @ObservedObject var store: PMStore
    let scan: @MainActor () async -> String?
    @State private var selected: String?
    @State private var custom = ""
    @State private var drafts: [String:String] = [:]
    init(store: PMStore, selected: String? = nil, scan: @escaping @MainActor () async -> String?) {
        self.store = store
        _selected = State(initialValue: selected)
        self.scan = scan
    }
    private var contact: PMContact? { store.book.contacts.first { $0.id == selected } }

    private func add(_ text: String?) {
        guard let text else { store.notice = "Scan a PM invitation or copy it before adding."; return }
        if let id = store.importInvitation(text) { selected = id }
    }
    private func network(_ value: String) {
        if store.change({
            if !value.isEmpty && value != PMTransport.official { _ = try PMTransport.endpoint(value) }
            $0.origin = value
        }), value == PMTransport.official { store.retryOfficial() }
    }
    var body: some View {
        NavigationStack {
            List {
                if !store.notice.isEmpty { Text(store.notice).foregroundStyle(.secondary) }
                if store.book.origin == PMTransport.official {
                    Text(store.officialAvailable ? "Official relay available. Device and contact authorization still apply." : "Official relay unavailable or not yet checked. Invitations and drafts stay on this device.")
                } else if store.book.origin.isEmpty { Text("Networking off") }
                if let contact {
                    Section {
                        Text(contact.card.fingerprint).font(.caption.monospaced())
                        if contact.state == "pending" && contact.proof != nil {
                            Text(contact.card.expires <= PMIdentity.now
                                ? "Invitation expired before pairing. Ask the owner for a new code."
                                : "Saved on this phone. The pairing request has not reached the owner yet.")
                        } else {
                            Text(contact.state == "pending" ? "Waiting for the owner to authorize this device" : contact.state.capitalized)
                        }
                        Button("Refresh") { Task { await store.refresh(contact.id, retry: true) } }.disabled(store.syncing)
                    }
                    if contact.state == "active" { Section("New request") { composer(contact, nil) } }
                    ForEach(contact.threads) { item in conversation(contact, item) }
                } else {
                    Section("Add a PM") {
                        Button("Scan invitation", systemImage: "qrcode.viewfinder") { Task { add(await scan()) } }
                        Button("Add from clipboard", systemImage: "doc.on.clipboard") { add(UIPasteboard.general.string) }
                    }
                    Section("Contacts") {
                        ForEach(store.book.contacts) { c in
                            Button { selected = c.id } label: {
                                VStack(alignment: .leading) {
                                    Text(c.card.name)
                                    Text(c.card.fingerprint + " · " + c.state).font(.caption).foregroundStyle(.secondary)
                                }
                            }
                        }
                    }
                    Section("Network and device") {
                        Text(store.book.origin.isEmpty ? "Off" : store.book.origin).font(.caption)
                        Button("Turn off") { network("") }
                        Button("Use official relay") { network(PMTransport.official) }
                        TextField("https://relay.example.org", text: $custom)
                            .keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                        Button("Use custom relay") { network(custom) }.disabled(custom.isEmpty)
                        Text(store.vault.identity.key.publicKey.rawRepresentation.pmFingerprint).font(.caption.monospaced())
                        Button("Copy public identity") {
                            let me = store.vault.identity
                            let value = ["engineId":me.engineId, "publicKey":me.publicKey]
                            if let data = try? JSONEncoder().encode(value) { UIPasteboard.general.string = String(decoding: data, as: UTF8.self) }
                        }
                    }
                }
            }
            .navigationTitle(contact?.card.name ?? "Agent links")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if selected != nil {
                    ToolbarItem(placement: .topBarLeading) { Button("Contacts") { store.stop(); selected = nil } }
                }
                ToolbarItem(placement: .confirmationAction) { Button("Done") { store.stop(); dismiss() } }
            }
            .task(id: phase == .active ? selected : nil) {
                guard phase == .active, let id = selected else { store.stop(); return }
                while !Task.isCancelled {
                    await store.refresh(id)
                    do { try await Task.sleep(for: .seconds(6)) } catch { return }
                }
            }
            .onDisappear { store.stop() }
        }
    }
    @ViewBuilder private func conversation(_ c: PMContact, _ item: PMThread) -> some View {
        Section(item.cancelling ? "Cancellation queued" : item.state.replacingOccurrences(of: "_", with: " ")) {
            ForEach(item.messages) { message in
                VStack(alignment: .leading) {
                    Text(message.role == "ROLE_AGENT" ? c.card.name : "You").font(.caption).foregroundStyle(.secondary)
                    Text(message.text).textSelection(.enabled)
                }
            }
            if let pending = item.pending { Text("Queued").font(.caption); Text(pending.text) }
            if c.state == "active" && !item.cancelling && !item.terminal {
                if item.state == "INPUT_REQUIRED" && item.pending == nil { composer(c, item) }
                Button("Cancel request", role: .destructive) {
                    if store.change({ book in
                        guard let i = book.contacts.firstIndex(where: { $0.id == c.id }),
                              let j = book.contacts[i].threads.firstIndex(where: { $0.id == item.id }),
                              !book.contacts[i].threads[j].terminal else { throw PMError.invalid }
                        book.contacts[i].threads[j].cancelling = true
                    }) { Task { await store.refresh(c.id) } }
                }
            }
            DisclosureGroup("Conversation details") {
                Text(item.id)
                if let id = item.taskID { Text(id) }
                ForEach(item.messages) { Text($0.id) }
            }.font(.caption).textSelection(.enabled)
        }
    }
    @ViewBuilder private func composer(_ c: PMContact, _ task: PMThread?) -> some View {
        let key = c.id + "/" + (task?.id ?? "new")
        TextField("Message", text: Binding(get: { drafts[key] ?? "" }, set: { drafts[key] = $0 }), axis: .vertical)
        Button("Send to " + c.card.name) {
            let draft = drafts[key] ?? ""
            if store.change({ book in
                guard let i = book.contacts.firstIndex(where: { $0.id == c.id && $0.state == "active" })
                else { throw PMError.invalid }
                if let task {
                    guard let j = book.contacts[i].threads.firstIndex(where: { $0.id == task.id }) else { throw PMError.invalid }
                    try book.contacts[i].threads[j].enqueue(draft)
                } else {
                    guard book.contacts[i].threads.filter({ !$0.terminal }).count < 16 else { throw PMError.invalid }
                    var item = PMThread(id: UUID().uuidString)
                    try item.enqueue(draft)
                    book.contacts[i].threads.insert(item, at: 0)
                }
            }) {
                drafts[key] = nil
                Task { await store.refresh(c.id) }
            }
        }.disabled(drafts[key]?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty != false)
    }
}
