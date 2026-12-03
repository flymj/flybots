// Keys of user-added A2A bots, encrypted with the operating system's secure storage (Electron `safeStorage`) and kept
// in `bot-keys.json` (mode 0600) as base64 ciphertext per bot id. The settings file never holds a key, a key is never
// logged, and no error raised here contains one. When secure storage is unavailable (some Linux sessions without a
// keyring), a key is REFUSED rather than stored in the clear; a bot without a key is unaffected.
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"

/** The part of Electron's `safeStorage` this module uses (injected, so tests need no Electron). */
export interface SafeStorageLike {
  isEncryptionAvailable(): boolean
  encryptString(plainText: string): Buffer
  decryptString(encrypted: Buffer): string
}

export type KeyStoreErrorCode = "unavailable" | "unreadable"
export class KeyStoreError extends Error {
  readonly code: KeyStoreErrorCode
  constructor(code: KeyStoreErrorCode, message: string) { super(message); this.name = "KeyStoreError"; this.code = code }
}

export const KEY_STORAGE_UNAVAILABLE = "This session has no secure storage for keys (on Linux a keyring such as GNOME Keyring or KWallet must be running). Save the bot without a key, or set up a keyring and try again."

export class BotKeyStore {
  readonly #file: string
  readonly #safe: SafeStorageLike
  constructor(file: string, safeStorage: SafeStorageLike) { this.#file = file; this.#safe = safeStorage }

  available(): boolean { try { return this.#safe.isEncryptionAvailable() } catch { return false } }

  #read(): Record<string, string> {
    try {
      const parsed: unknown = JSON.parse(readFileSync(this.#file, "utf8"))
      const keys = typeof parsed === "object" && parsed !== null ? (parsed as { keys?: unknown }).keys : undefined
      if (typeof keys !== "object" || keys === null || Array.isArray(keys)) return {}
      return Object.fromEntries(Object.entries(keys).filter((entry): entry is [string, string] => typeof entry[1] === "string"))
    } catch { return {} }
  }

  #write(keys: Record<string, string>): void {
    mkdirSync(dirname(this.#file), { recursive: true })
    const temp = `${this.#file}.${process.pid}.tmp`
    writeFileSync(temp, `${JSON.stringify({ version: 1, keys }, null, 2)}\n`, { mode: 0o600 })
    renameSync(temp, this.#file)
    try { chmodSync(this.#file, 0o600) } catch { /* best effort */ }
  }

  has(botId: string): boolean { return this.#read()[botId] !== undefined }

  hasPlazaBindings(): boolean { return Object.keys(this.#read()).some(key => key.startsWith("pzone:")) }

  /** Encrypts and stores. Throws `KeyStoreError("unavailable")` (and stores nothing) when secure storage cannot be used. */
  set(botId: string, key: string): void {
    if (!this.available()) throw new KeyStoreError("unavailable", KEY_STORAGE_UNAVAILABLE)
    let cipher: Buffer
    try { cipher = this.#safe.encryptString(key) } catch { throw new KeyStoreError("unavailable", KEY_STORAGE_UNAVAILABLE) }
    this.#write({ ...this.#read(), [botId]: cipher.toString("base64") })
  }

  /** The stored key, or undefined when there is none. Throws `KeyStoreError("unreadable")` when it cannot be decrypted. */
  get(botId: string): string | undefined {
    const stored = this.#read()[botId]
    if (stored === undefined) return undefined
    try { return this.#safe.decryptString(Buffer.from(stored, "base64")) } catch {
      throw new KeyStoreError("unreadable", "The stored key for this bot cannot be read any more (the system's secure storage changed). Remove the bot and add it again with its key.")
    }
  }

  remove(botId: string): void {
    const keys = this.#read()
    if (keys[botId] === undefined) return
    delete keys[botId]
    this.#write(keys)
  }
}
