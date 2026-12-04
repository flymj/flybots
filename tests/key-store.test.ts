import { afterAll, describe, expect, test } from "bun:test"
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { BotKeyStore, KEY_STORAGE_UNAVAILABLE, KeyStoreError } from "../src/main/key-store.ts"
import { fakeSafeStorage } from "./fakes.ts"
import { cleanup, tempDir } from "./helpers.ts"

afterAll(cleanup)

const SECRET = "vlu_SuperSecretKey-1234567890abcdef"

describe("bot key store", () => {
  test("a key round-trips through the encrypted file; the file never contains it, in clear or base64", () => {
    const file = join(tempDir(), "bot-keys.json")
    const store = new BotKeyStore(file, fakeSafeStorage())
    store.set("a2a-1", SECRET)
    expect(store.has("a2a-1")).toBe(true)
    expect(store.get("a2a-1")).toBe(SECRET)
    const onDisk = readFileSync(file, "utf8")
    expect(onDisk).not.toContain(SECRET)
    expect(onDisk).not.toContain(Buffer.from(SECRET).toString("base64"))
    expect(JSON.parse(onDisk)).toMatchObject({ version: 1, keys: { "a2a-1": expect.any(String) } })
    // A new store over the same file (a restart) reads it back.
    expect(new BotKeyStore(file, fakeSafeStorage()).get("a2a-1")).toBe(SECRET)
  })

  test("the file is mode 0600, also after an overwrite", () => {
    const file = join(tempDir(), "bot-keys.json")
    const store = new BotKeyStore(file, fakeSafeStorage())
    store.set("a", "one")
    expect(statSync(file).mode & 0o777).toBe(0o600)
    writeFileSync(file, readFileSync(file), { mode: 0o644 })
    store.set("b", "two")
    expect(statSync(file).mode & 0o777).toBe(0o600)
  })

  test("without secure storage a key is refused and nothing is written; the message names the cause and not the key", () => {
    const file = join(tempDir(), "bot-keys.json")
    const store = new BotKeyStore(file, fakeSafeStorage(false))
    expect(store.available()).toBe(false)
    let thrown: unknown
    try { store.set("a", SECRET) } catch (error) { thrown = error }
    expect(thrown).toBeInstanceOf(KeyStoreError)
    expect((thrown as KeyStoreError).code).toBe("unavailable")
    expect((thrown as KeyStoreError).message).toBe(KEY_STORAGE_UNAVAILABLE)
    expect((thrown as KeyStoreError).message).not.toContain(SECRET)
    expect(existsSync(file)).toBe(false)
  })

  test("an encryption failure is reported as unavailable, not as the key", () => {
    const safe = fakeSafeStorage()
    safe.encryptString = () => { throw new Error(`boom ${SECRET}`) }
    const store = new BotKeyStore(join(tempDir(), "k.json"), safe)
    try { store.set("a", SECRET); throw new Error("expected a throw") } catch (error) { expect((error as Error).message).not.toContain(SECRET); expect((error as KeyStoreError).code).toBe("unavailable") }
  })

  test("removing a bot's key removes only that key", () => {
    const file = join(tempDir(), "k.json")
    const store = new BotKeyStore(file, fakeSafeStorage())
    store.set("a", "one"); store.set("b", "two")
    store.remove("a")
    expect(store.has("a")).toBe(false)
    expect(store.get("a")).toBeUndefined()
    expect(store.get("b")).toBe("two")
    store.remove("never-there")
    expect(store.get("b")).toBe("two")
  })

  test("mutations preserve unreadable and unsupported key files byte-for-byte", () => {
    const file = join(tempDir(), "bot-keys.json")
    const store = new BotKeyStore(file, fakeSafeStorage())
    for (const original of [
      `{ "canary": "${SECRET}"`, "[]", '{"keys":[]}',
      JSON.stringify({ version: 2, keys: { old: "cipher" } }),
      JSON.stringify({ version: 1, keys: { old: "cipher", broken: { privateValue: SECRET } } }),
    ]) {
      writeFileSync(file, original)
      for (const mutate of [() => store.set("next", SECRET), () => store.remove("old")]) {
        let failure: unknown
        try { mutate() } catch (error) { failure = error }
        expect(failure).toBeInstanceOf(KeyStoreError)
        expect((failure as KeyStoreError).code).toBe("unreadable")
        expect((failure as KeyStoreError).message).not.toContain(SECRET)
        expect(readFileSync(file, "utf8")).toBe(original)
      }
    }
  })

  test("a supported key file keeps other slots and unknown fields when changed", () => {
    const file = join(tempDir(), "bot-keys.json")
    writeFileSync(file, JSON.stringify({ keys: { old: "cipher" }, extra: { addedByAnotherBuild: true } }))
    const store = new BotKeyStore(file, fakeSafeStorage())
    store.set("new", SECRET)
    store.remove("new")
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ version: 1, keys: { old: "cipher" }, extra: { addedByAnotherBuild: true } })
  })

  test("a key that can no longer be decrypted says so without leaking it; a garbage file reads as empty", () => {
    const file = join(tempDir(), "k.json")
    const safe = fakeSafeStorage()
    const store = new BotKeyStore(file, safe)
    store.set("a", SECRET)
    safe.broken = true
    try { store.get("a"); throw new Error("expected a throw") } catch (error) {
      expect((error as KeyStoreError).code).toBe("unreadable")
      expect((error as Error).message).not.toContain(SECRET)
    }
    writeFileSync(file, "not json")
    expect(new BotKeyStore(file, safe).has("a")).toBe(false)
  })
})
