// Keys of user-added A2A bots, encrypted with the operating system's secure storage (Electron `safeStorage`) and kept
// in `bot-keys.json` (mode 0600) as base64 ciphertext per bot id. The settings file never holds a key, a key is never
// logged, and no error raised here contains one. When secure storage is unavailable (some Linux sessions without a
// keyring), a key is REFUSED rather than stored in the clear; a bot without a key is unaffected.
import { readProfileFile, writeProfileFile } from "./profile-file.ts"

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

type KeyFile = Record<string, unknown> & { keys: Record<string, string> }
const isObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value)

// A slash cannot occur in a bot id. Old builds can never mistake an encrypted
// connection for a bearer token and send it to an unpinned endpoint.
const pinnedSlot = (botId: string) => `pinned/${botId}`

export class BotKeyStore {
  readonly #file: string
  readonly #safe: SafeStorageLike
  constructor(file: string, safeStorage: SafeStorageLike) { this.#file = file; this.#safe = safeStorage }

  available(): boolean { try { return this.#safe.isEncryptionAvailable() } catch { return false } }

  #read(forUpdate = false): KeyFile {
    try {
      const text = readProfileFile(this.#file)
      if (text !== null) {
        const parsed: unknown = JSON.parse(text)
        if (!isObject(parsed) || !isObject(parsed.keys)) throw new Error()
        const entries = Object.entries(parsed.keys)
        const strings = entries.filter((entry): entry is [string, string] => typeof entry[1] === "string")
        if (forUpdate && ((parsed.version !== undefined && parsed.version !== 1) || strings.length !== entries.length)) throw new Error()
        return { ...parsed, keys: Object.fromEntries(strings) }
      }
    } catch {
      if (forUpdate) throw new KeyStoreError("unreadable", "Flybots could not read the existing bot-keys.json in a supported format. Check its permissions and contents or restore it from a backup, then retry.")
    }
    return { version: 1, keys: {} }
  }

  #write(doc: KeyFile): void {
    writeProfileFile(this.#file, `${JSON.stringify({ ...doc, version: 1 }, null, 2)}\n`)
  }

  has(botId: string): boolean {
    const { keys } = this.#read()
    return Object.hasOwn(keys, botId) || Object.hasOwn(keys, pinnedSlot(botId))
  }

  hasPlazaBindings(): boolean { return Object.keys(this.#read().keys).some(key => key.startsWith("pzone:")) }

  /** Encrypts and stores. Throws `KeyStoreError("unavailable")` (and stores nothing) when secure storage cannot be used. */
  set(botId: string, key: string): void { this.#store(botId, key) }

  /** Replace the route, pin and key in one durable write, including when upgrading a legacy token. */
  setPinned(botId: string, connection: string): void { this.#store(pinnedSlot(botId), connection, botId) }

  getPinned(botId: string): string | undefined { return this.#load(pinnedSlot(botId)) }

  #store(slot: string, key: string, remove?: string): void {
    if (!this.available()) throw new KeyStoreError("unavailable", KEY_STORAGE_UNAVAILABLE)
    const doc = this.#read(true)
    let cipher: Buffer
    try { cipher = this.#safe.encryptString(key) } catch { throw new KeyStoreError("unavailable", KEY_STORAGE_UNAVAILABLE) }
    if (remove !== undefined) delete doc.keys[remove]
    this.#write({ ...doc, keys: { ...doc.keys, [slot]: cipher.toString("base64") } })
  }

  /** The stored key, or undefined when there is none. Throws `KeyStoreError("unreadable")` when it cannot be decrypted. */
  get(botId: string): string | undefined { return this.#load(botId) }

  #load(botId: string): string | undefined {
    const keys = this.#read().keys
    const stored = Object.hasOwn(keys, botId) ? keys[botId] : undefined
    if (stored === undefined) return undefined
    try { return this.#safe.decryptString(Buffer.from(stored, "base64")) } catch {
      throw new KeyStoreError("unreadable", "The stored key for this bot cannot be read any more (the system's secure storage changed). Remove the bot and add it again with its key.")
    }
  }

  remove(botId: string): void {
    const doc = this.#read(true)
    if (!Object.hasOwn(doc.keys, botId) && !Object.hasOwn(doc.keys, pinnedSlot(botId))) return
    delete doc.keys[botId]
    delete doc.keys[pinnedSlot(botId)]
    this.#write(doc)
  }
}
