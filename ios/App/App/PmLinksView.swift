import SwiftUI
import CryptoKit

@MainActor final class PMStore: ObservableObject {
    // The native sheet and every Capacitor call share one writer, even across WebView reloads.
    private static var instance: PMStore?
    private static func folder(create: Bool) throws -> URL {
        try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask,
                                    appropriateFor: nil, create: create)
            .appendingPathComponent("PMContacts", isDirectory: true)
    }
    // Listing ordinary Agents must not create a PM device identity.
    static var hasBook: Bool {
        if instance != nil || PMHubStore.hasSession { return true }
        guard let directory = try? folder(create: false) else { return true }
        return FileManager.default.fileExists(atPath: directory.appendingPathComponent("contacts.v1").path)
    }
    static func shared() throws -> PMStore {
        if let instance { return instance }
        let store = try PMStore()
        instance = store
        return store
    }
    static func suspend() { instance?.stop() }

    @Published private(set) var book: PMBook
    @Published private(set) var syncingId: String?
    @Published var notice = ""
    @Published private(set) var officialAvailable = false
    let vault: PMVault
    private var active: PMTransport?
    private var generation = 0
    private var noticeId: String?
    private var readinessGate = PMReadinessGate()
    private init() throws {
        var folder = try Self.folder(create: true)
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
        syncingId = nil
    }
    @discardableResult func change(_ edit: (inout PMBook) throws -> Void) -> Bool {
        var next = book
        do {
            try edit(&next)
            try vault.save(next)
            // Never overwrite a new local decision with an in-flight reply.
            stop()
            if next.relay != book.relay { retryOfficial() }
            book = next
            noticeId = nil
            notice = ""
            return true
        } catch PMError.expired { notice = "Invitation expired. Ask the owner for a new one." }
        catch PMError.denied { notice = "The owner must approve this device before you can send a request." }
        catch PMError.invalid { notice = "Check the invitation, relay or request and try again." }
        catch { notice = "Could not save. Check device storage and unlock the phone." }
        noticeId = nil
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

    func chat(_ command: PMChatCommand) async throws -> PMObject {
        let now = PMIdentity.now
        let linkContacts = book.contacts.map { $0.chatView(at: now) }
        if let id = command.contactId, id.hasPrefix("hub:") {
            return await PMHubStore.shared.handleChat(command, existingContacts: linkContacts)
        }
        if command.contactId == nil {
            return ["contacts": PMHubStore.shared.pmContacts() + linkContacts]
        }
        guard let id = command.contactId else { return try book.chatView() }
        switch command.action {
        case .list, .open: break
        case .refresh: await refresh(id)
        case .send, .cancel:
            guard change({ try $0.apply(command) }) else { throw PMError.invalid }
            await refresh(id)
        }
        var view = try book.chatView(id, notice: noticeId == id ? notice : "")
        let hubContacts = PMHubStore.shared.pmContacts()
        if !hubContacts.isEmpty, let existing = view["contacts"] as? [PMObject] {
            view["contacts"] = hubContacts + existing
        }
        return view
    }

    func refresh(_ id: String, retry: Bool = false) async {
        guard syncingId != id, !book.origin.isEmpty, !Task.isCancelled,
              let index = book.contacts.firstIndex(where: { $0.id == id && $0.state != "revoked" }) else { return }
        if syncingId != nil { stop() }
        let expectedGeneration = generation
        syncingId = id
        if noticeId != id { notice = "" }
        noticeId = id
        defer { if generation == expectedGeneration { stop() } }
        var attempted = book.relay
        do {
            let choice = book.relay
            let route = await choice.resolve(bound: book.contacts[index].boundRelay, workReady: {
                await PMWorkRelay.check()
            }, googleReady: {
                guard generation == expectedGeneration, !Task.isCancelled else { return false }
                if readinessGate.shouldCheck(now: Date(), retry: retry) {
                    let ready = await PMReadiness.check()
                    guard generation == expectedGeneration else { return false }
                    guard !Task.isCancelled else {
                        readinessGate.reset()
                        return false
                    }
                    officialAvailable = ready
                }
                return officialAvailable
            })
            guard generation == expectedGeneration, !Task.isCancelled else { return }
            guard let route else {
                notice = choice == .google ? "Official relay unavailable. Pending requests stay on this phone."
                    : "No available relay for this contact. Pending requests stay on this phone."
                return
            }
            let origin = route == .work104 ? PMWorkRelay.origin : book.origin
            attempted = route
            var contact = book.contacts[index]
            let client = try PMTransport(vault.identity, origin: origin,
                                         officialReady: route == .google && officialAvailable,
                                         work104: route == .work104)
            active = client
            try await client.connect()
            func persist() throws {
                guard active === client, !Task.isCancelled else { throw CancellationError() }
                var next = book
                next.contacts[index] = contact
                if next.contacts[index].state != book.contacts[index].state ||
                    next.contacts[index].boundRelay != book.contacts[index].boundRelay ||
                    next.contacts[index].proof != book.contacts[index].proof ||
                    next.contacts[index].threads != book.contacts[index].threads {
                    try vault.save(next)
                    book = next
                }
            }
            if route == .work104 || route == .google {
                contact.boundRelay = route == .work104 ? .work104 : .google
                try persist()
            }
            guard active === client, !Task.isCancelled else { return }
            try await contact.pair(over: client)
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
            if generation == expectedGeneration && !Task.isCancelled {
                let relay = attempted == .work104 ? "104" : attempted == .google ? "Google Cloud" : "the custom relay"
                switch error as? PMError {
                case .peerOffline:
                    notice = "PM not reachable on \(relay). Open Aerie and check that both devices use the same relay."
                case .relayDenied:
                    notice = "This device isn't enrolled on \(relay). Check the relay selection or ask the owner to add this device."
                case .relayFull:
                    notice = "The relay is full. Try again later."
                case .clockSkew:
                    notice = "Check this phone’s date and time and try again."
                default:
                    if attempted == .work104 {
                        notice = "Could not reach the PM on 104. Check work Wi-Fi or VPN and select 104 on Aerie."
                    } else if attempted == .google {
                        notice = "Google Cloud connection failed. Check device enrollment. For a PM on 104, select 104 work network on both devices."
                    } else {
                        notice = "Refresh failed. Pending requests stay on this phone."
                    }
                }
            }
        }
    }
}

@MainActor struct PMLinksView: View {
    @Environment(\.scenePhase) private var phase
    @ObservedObject var store: PMStore
    let scan: @MainActor () async -> String?
    let onFinish: @MainActor (String?) -> Void
    @State private var custom = ""
    @State private var finishing = false
    init(store: PMStore, scan: @escaping @MainActor () async -> String?, onFinish: @escaping @MainActor (String?) -> Void) {
        self.store = store
        self.scan = scan
        self.onFinish = onFinish
    }

    private var refreshTarget: String? {
        guard !finishing, phase == .active, store.book.relay != .off else { return nil }
        // The list may be the first screen after a restart. Resume only the
        // newest pairing, never replay a queue of older invitations or tasks.
        guard let latest = store.book.contacts.first, latest.state == "pending",
              latest.threads.isEmpty, latest.card.expires > PMIdentity.now else { return nil }
        return latest.id
    }

    private func add(_ text: String?) {
        guard let text else { store.notice = "Scan a PM invitation or copy it before adding."; return }
        if let id = store.importInvitation(text) { finish(id) }
    }
    private func finish(_ id: String?) {
        guard !finishing else { return }
        finishing = true
        store.stop()
        onFinish(id)
    }
    private func network(_ choice: PMRelay) {
        guard store.change({ try $0.selectRelay(choice) }) else { return }
        if choice == .google || choice == .auto { store.retryOfficial() }
        if let id = refreshTarget {
            Task { await store.refresh(id, retry: true) }
        }
    }
    private var networkSection: some View {
        Section("Network and device") {
            Picker("Relay", selection: Binding(get: { store.book.relay }, set: { network($0) })) {
                Text("Auto").tag(PMRelay.auto)
                Text("Google Cloud").tag(PMRelay.google)
                Text("104 work network").tag(PMRelay.work104)
                if let saved = store.book.customRelay { Text("Custom").tag(PMRelay.custom(saved)) }
                Text("Off").tag(PMRelay.off)
            }.pickerStyle(.menu)
            switch store.book.relay {
            case .auto:
                Text("For new connections, try 104 on the work network, then Google Cloud. Existing contacts keep their relay.")
            case .google:
                Text(store.officialAvailable ? "Official relay available. Device and contact authorization still apply." : "Official relay unavailable or not yet checked. Invitations and drafts stay on this device.")
            case .work104:
                Text("Connect both devices to the work network or VPN. Select 104 work network in Aerie, then approve the phone on the Mac.")
            case .custom(let address):
                Text(address).font(.caption)
            case .off:
                Text("Networking off")
            }
            DisclosureGroup("Custom relay") {
                TextField("https://relay.example.org", text: $custom)
                    .keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                Button("Use custom relay") { network(.custom(custom)) }.disabled(custom.isEmpty)
            }
            Text(store.vault.identity.key.publicKey.rawRepresentation.pmFingerprint).font(.caption.monospaced())
            Button("Copy public identity") {
                UIPasteboard.general.string = store.vault.identity.publicIdentity
                store.notice = "Copied this device’s engine ID and public key for relay enrollment."
            }
        }
    }
    var body: some View {
        NavigationStack {
            List {
                if !store.notice.isEmpty { Text(store.notice).foregroundStyle(.secondary) }
                PMHubAccountSection(hub: PMHubStore.shared, onOpen: { finish("hub:\($0)") })
                if !store.book.contacts.isEmpty {
                    Section("Legacy paired PMs") {
                        ForEach(store.book.contacts) { contact in
                            Button { finish(contact.id) } label: {
                                VStack(alignment: .leading) {
                                    Text(contact.card.name)
                                    Text(contact.pairingLabel(at: PMIdentity.now)).font(.subheadline)
                                    if case .auto = store.book.relay, let bound = contact.boundRelay {
                                        Text(bound == .work104 ? "104 work network" : "Google Cloud").font(.caption)
                                    }
                                    Text(contact.card.fingerprint).font(.caption.monospaced()).foregroundStyle(.secondary)
                                }
                            }
                        }
                    }
                }
                DisclosureGroup("高级：手动配对与旧中继") {
                    Button("Scan invitation", systemImage: "qrcode.viewfinder") { Task { add(await scan()) } }
                    Button("Add from clipboard", systemImage: "doc.on.clipboard") { add(UIPasteboard.general.string) }
                    networkSection
                }
            }
            .navigationTitle("账号与设备")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("Done") { finish(nil) } }
            }
            .task(id: refreshTarget) {
                guard let id = refreshTarget else { return }
                while !Task.isCancelled, refreshTarget == id {
                    await store.refresh(id)
                    do { try await Task.sleep(for: .seconds(6)) } catch { return }
                }
            }
        }
    }
}
