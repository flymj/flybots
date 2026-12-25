// Keychain-only secret storage for the Flybots QCA bridge (Task 5).
// The Qoder PAT, the relay installation secret and the webhook endpoint ids
// live here and nowhere else: never in UserDefaults, never in logs, never
// across the Capacitor bridge. Items are device-only and readable after the
// first unlock so background notification registration can use them.
import Foundation
import Security

final class KeychainStore: SecretStore {
    static let shared = KeychainStore()

    private let service = "family.fly.flybots.qca"

    struct KeychainFailure: Error, LocalizedError {
        let message: String
        var errorDescription: String? { message }
    }

    // MARK: accounts

    static func patAccount(_ region: String) -> String { "pat-" + region }
    static let installationIdAccount = "notification-installation-id"
    static let registrationSecretAccount = "notification-registration-secret"
    static let registeredFlagAccount = "notification-registered"
    static let pendingCleanupAccount = "notification-pending-cleanup"
    static let pendingTokenAccount = "notification-pending-token"
    static func endpointAccount(_ region: String) -> String { "notification-webhook-endpoint-" + region }
    static func endpointBoundAccount(_ region: String) -> String { "notification-webhook-bound-" + region }
    static func endpointRegionAccount() -> String { "notification-webhook-region" }
    // A2A (Task 2): the bot key and certificate pin, under the stable derived
    // bot id (a2a-<first 32 hex of sha256(agentUrl)>). Never logged, never bridged.
    static func a2aKeyAccount(_ botId: String) -> String { "a2a-key-" + botId }
    static func a2aPinAccount(_ botId: String) -> String { "a2a-pin-" + botId }

    // MARK: CRUD

    func string(for account: String) throws -> String? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        var item: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &item)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = item as? Data,
              let value = String(data: data, encoding: .utf8) else {
            throw KeychainFailure(message: "The Keychain could not be read (status \(status)). Unlock the device, then try again.")
        }
        return value
    }

    func set(_ value: String, for account: String) throws {
        let base: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
        // Update in place first: a delete-then-add window would lose the old
        // value entirely if the add failed (locked Keychain, interrupted app).
        let update: [String: Any] = [
            kSecValueData as String: Data(value.utf8),
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
        ]
        let updated = SecItemUpdate(base as CFDictionary, update as CFDictionary)
        if updated == errSecSuccess { return }
        guard updated == errSecItemNotFound else {
            throw KeychainFailure(message: "The Keychain refused to save (status \(updated)). Unlock the device, then try again.")
        }
        var add = base
        add[kSecValueData as String] = Data(value.utf8)
        add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let status = SecItemAdd(add as CFDictionary, nil)
        guard status == errSecSuccess else {
            throw KeychainFailure(message: "The Keychain refused to save (status \(status)). Unlock the device, then try again.")
        }
    }

    func remove(_ account: String) throws {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
        let status = SecItemDelete(query as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else {
            throw KeychainFailure(message: "The Keychain refused to delete (status \(status)). Unlock the device, then try again.")
        }
    }

    // MARK: high-entropy material (never logged)

    /// Hex string of `count` random bytes, or nil when the system RNG fails.
    static func randomHex(_ count: Int) -> String? {
        var bytes = [UInt8](repeating: 0, count: count)
        guard SecRandomCopyBytes(kSecRandomDefault, count, &bytes) == errSecSuccess else { return nil }
        return bytes.map { String(format: "%02x", $0) }.joined()
    }

    /// base64url string of `count` random bytes, or nil when the system RNG fails.
    static func randomBase64URL(_ count: Int) -> String? {
        var bytes = [UInt8](repeating: 0, count: count)
        guard SecRandomCopyBytes(kSecRandomDefault, count, &bytes) == errSecSuccess else { return nil }
        return Data(bytes).base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }
}

/// What AccountSession keeps secrets in: the Keychain, or memory in a test.
protocol SecretStore {
    func string(for account: String) throws -> String?
    func set(_ value: String, for account: String) throws
    func remove(_ account: String) throws
}
