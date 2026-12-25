// The native sign-in sheet for a Flybots account. The address, username and
// password are typed here and handed to AccountSession; none of them crosses
// the Capacitor bridge, is logged or is echoed back to JavaScript.
import SwiftUI

struct AccountSignInView: View {
    @State var address: String
    @State var username: String
    /// Signs in and stores the result in the Keychain; throws with a user-facing reason.
    let onSubmit: (String, String, String) async throws -> Void
    /// Called once when the sheet is done, signed in or not.
    let onFinish: () -> Void

    @State private var password = ""
    @State private var busy = false
    @State private var errorText: String?
    @FocusState private var field: Field?
    private enum Field { case address, username, password }

    private var ready: Bool {
        !busy && !password.isEmpty && ![address, username].contains { $0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    }
    private var plain: Bool { (try? AccountServer.origin(address))?.hasPrefix("http://") == true }

    var body: some View {
        NavigationView {
            Form {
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
                        .onSubmit(submit)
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
                if let errorText {
                    Section {
                        Text(errorText)
                            .font(.footnote)
                            .foregroundColor(.red)
                            .accessibilityLabel("Sign-in error: \(errorText)")
                    }
                }
                Section {
                    Button(action: submit) {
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
                } footer: {
                    Text("No account yet? Create one in Flybots on a computer.")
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
            .onAppear { field = address.isEmpty ? .address : username.isEmpty ? .username : .password }
        }
        .navigationViewStyle(.stack)
    }

    private func submit() {
        guard ready else { return }
        busy = true
        errorText = nil
        Task { @MainActor in
            do {
                try await onSubmit(address, username, password)
                password = ""
                busy = false
                onFinish()
            } catch {
                busy = false
                errorText = (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
            }
        }
    }
}
