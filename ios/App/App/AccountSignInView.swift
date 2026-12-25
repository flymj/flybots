// The native sign-in sheet for a Flybots account. The first way in is the code
// a computer of the account shows, scanned or typed: it says where to sign in
// and as whom. The address, username and password stay as the second way. What
// is entered here is handed to AccountSession; none of it crosses the Capacitor
// bridge, is logged or is echoed back to JavaScript.
import SwiftUI

struct AccountSignInView: View {
    @State var address: String
    @State var username: String
    /// Each signs in and stores the result in the Keychain; throws with a user-facing reason.
    let onSubmit: (String, String, String) async throws -> Void
    let onCode: (String) async throws -> Void
    /// The text of a scanned QR code; nil when the person cancelled.
    let onScan: () async throws -> String?
    /// Called once when the sheet is done, signed in or not.
    let onFinish: () -> Void

    @State private var code = ""
    @State private var password = ""
    @State private var withPassword = false
    @State private var busy = false
    @State private var errorText: String?
    @FocusState private var field: Field?
    private enum Field { case code, address, username, password }

    private func filled(_ text: String) -> Bool { !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    private var ready: Bool { !busy && !password.isEmpty && filled(address) && filled(username) }
    private var plain: Bool { (try? AccountServer.origin(address))?.hasPrefix("http://") == true }

    var body: some View {
        NavigationView {
            Form {
                if let errorText {
                    Section {
                        Text(errorText)
                            .font(.footnote)
                            .foregroundColor(.red)
                            .accessibilityLabel("Sign-in error: \(errorText)")
                    }
                }
                if withPassword { passwordSections } else { codeSections }
                Section {
                    Button(withPassword ? "Use a sign-in code" : "Use address and password") {
                        errorText = nil
                        field = nil
                        withPassword.toggle()
                    }
                    .disabled(busy)
                } footer: {
                    Text("No account yet? Set one up in Flybots on a computer.")
                }
            }
            .navigationTitle("Flybots account")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel", action: onFinish)
                        .disabled(busy)
                }
            }
        }
        .navigationViewStyle(.stack)
    }

    @ViewBuilder private var codeSections: some View {
        Section {
            Button(action: scan) {
                if busy {
                    HStack {
                        ProgressView()
                        Text("Signing in…")
                    }
                } else {
                    Label("Scan code", systemImage: "qrcode.viewfinder")
                }
            }
            .disabled(busy)
        } header: {
            Text("Sign in with your computer")
        } footer: {
            Text("In Flybots on your computer, open 设置 → 我的电脑 and choose 显示登录码. This device and the computer need to reach each other, for example on the same Wi-Fi.")
        }
        Section {
            TextField("XXXX-XXXX-XXXX-XXXX", text: $code)
                .font(.body.monospaced())
                .autocorrectionDisabled(true)
                .textInputAutocapitalization(.characters)
                .focused($field, equals: .code)
                .submitLabel(.go)
                .onSubmit(submitCode)
                .accessibilityLabel("Sign-in code")
                .disabled(busy)
            Button("Sign in", action: submitCode)
                .disabled(busy || !filled(code))
        } header: {
            Text("Or type the code")
        }
    }

    @ViewBuilder private var passwordSections: some View {
        Section {
            TextField("Server address", text: $address)
                .keyboardType(.URL)
                .textContentType(.URL)
                .focused($field, equals: .address)
                .submitLabel(.next)
                .onSubmit { field = .username }
            TextField("Username", text: $username)
                .textContentType(.username)
                .focused($field, equals: .username)
                .submitLabel(.next)
                .onSubmit { field = .password }
            SecureField("Password", text: $password)
                .textContentType(.password)
                .focused($field, equals: .password)
                .submitLabel(.go)
                .onSubmit(submitPassword)
        } header: {
            Text("Use the same account as on your computer")
        } footer: {
            Text(plain
                ? "This address is not encrypted. People on the same network could read your password and chats, so use it only on a network you trust."
                : "Your password is used once and not kept. Your agents and chats stay on your server.")
        }
        .autocorrectionDisabled(true)
        .textInputAutocapitalization(.never)
        .disabled(busy)
        Section {
            Button(action: submitPassword) {
                if busy {
                    HStack {
                        ProgressView()
                        Text("Signing in…")
                    }
                } else {
                    Text("Sign in")
                }
            }
            .disabled(!ready)
        }
    }

    private func submitPassword() {
        guard ready else { return }
        run {
            try await onSubmit(address, username, password)
            return true
        }
    }

    private func submitCode() {
        guard !busy, filled(code) else { return }
        run {
            try await onCode(code)
            return true
        }
    }

    private func scan() {
        guard !busy else { return }
        field = nil
        run {
            guard let text = try await onScan() else { return false }
            try await onCode(text)
            return true
        }
    }

    /// `work` answers whether this device is signed in now.
    private func run(_ work: @escaping @MainActor () async throws -> Bool) {
        busy = true
        errorText = nil
        Task { @MainActor in
            do {
                let done = try await work()
                busy = false
                guard done else { return }
                password = ""
                code = ""
                onFinish()
            } catch {
                busy = false
                errorText = (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
            }
        }
    }
}
