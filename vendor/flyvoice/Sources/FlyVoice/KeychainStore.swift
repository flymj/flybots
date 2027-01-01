import Foundation
import Security

final class KeychainStore: Sendable {
    static let shared = KeychainStore()

    // The host may supply the service used by its earlier native release.
    private let service = Bundle.main.object(forInfoDictionaryKey: "FlyVoiceKeychainService") as? String
        ?? Bundle.main.bundleIdentifier ?? "FlyVoice"

    struct KeychainFailure: Error, LocalizedError {
        let message: String
        var errorDescription: String? { message }
    }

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
            kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
        ]
        let updated = SecItemUpdate(base as CFDictionary, update as CFDictionary)
        if updated == errSecSuccess { return }
        guard updated == errSecItemNotFound else {
            throw KeychainFailure(message: "The Keychain refused to save (status \(updated)). Unlock the device, then try again.")
        }
        var add = base
        add[kSecValueData as String] = Data(value.utf8)
        add[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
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
}
