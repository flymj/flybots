// The native PAT entry sheet (Task 5). The token is typed here, validated
// against Qoder by the native client and written straight to the Keychain.
// It never crosses the Capacitor bridge, is never logged and is never echoed
// back to JavaScript. SwiftUI only; nothing here requires iOS 18+.
import SwiftUI
import UIKit

struct SecureTokenView: View {
    let region: QcaRegion
    /// Validates the PAT and stores it in the Keychain; throws with a user-facing reason.
    let onSubmit: (String) async throws -> Void
    /// Called once when the sheet is done; `saved` tells whether a token was stored.
    let onFinish: (Bool) -> Void

    @State private var pat = ""
    @State private var busy = false
    @State private var errorText: String?

    private var regionName: String { region == .cn ? "China" : "Global" }
    private var tokenPage: String {
        region == .cn ? "https://qoder.cn/account/integrations" : "https://qoder.com/account/integrations"
    }

    var body: some View {
        NavigationView {
            Form {
                Section {
                    Text("Connect your Qoder account (\(regionName))")
                        .font(.headline)
                    Text("Paste a personal access token. It is stored in this device's Keychain and used only to talk to the official Qoder \(regionName) gateway. It never reaches the app's web view.")
                        .font(.footnote)
                        .foregroundColor(.secondary)
                    SecureField("Personal access token", text: $pat)
                        .textContentType(.password)
                        .autocorrectionDisabled(true)
                        .textInputAutocapitalization(.never)
                        .disabled(busy)
                        .submitLabel(.go)
                        .onSubmit(submit)
                }
                if let errorText {
                    Section {
                        Text(errorText)
                            .font(.footnote)
                            .foregroundColor(.red)
                            .accessibilityLabel("Connection error: \(errorText)")
                    }
                }
                Section {
                    Button(action: submit) {
                        if busy {
                            HStack {
                                ProgressView()
                                Text("Checking the token…")
                            }
                        } else {
                            Text("Connect")
                        }
                    }
                    .disabled(busy || pat.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    Button("Open the Qoder token page") {
                        if let url = URL(string: tokenPage) { UIApplication.shared.open(url) }
                    }
                    .disabled(busy)
                }
            }
            .navigationTitle("Qoder account")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { onFinish(false) }
                        .disabled(busy)
                }
            }
        }
        .navigationViewStyle(.stack)
    }

    private func submit() {
        let trimmed = pat.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, !busy else { return }
        busy = true
        errorText = nil
        Task {
            do {
                try await onSubmit(trimmed)
                pat = "" // the stored token lives in the Keychain only
                busy = false
                onFinish(true)
            } catch {
                busy = false
                errorText = (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
            }
        }
    }
}