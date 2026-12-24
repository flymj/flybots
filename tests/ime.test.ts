// The built-in input method is only useful if the bytes it types with are exactly the ones this build shipped, and if
// the engine behind it still reads them. These tests pin both, plus the platform default that turns it on.
import { expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { parseImeIndex, PinyinDictionary, PinyinScheme, SmartPinyinScheme, WubiScheme } from "../vendor/ime-core/src/index.ts"
import { IME_ASSET_DIGESTS, fileImeAssets } from "../src/main/ime-assets.ts"
import { PINYIN_DICTIONARY_SHA256, PINYIN_INDEX_SHA256, WUBI_INDEX_SHA256 } from "../src/renderer/ime/types.ts"
import { builtinImePlatformDefault, resolveBuiltinImeEnabled } from "../src/renderer/ime/enabled-storage.ts"
import { parsers, CHANNELS, CHANNEL_SURFACES, IME_ASSET_NAMES } from "../src/shared/ipc.ts"
import { isGitCheckout, siblingFiles, vendoredDifferences } from "../scripts/sync-ime-core.ts"

const root = join(import.meta.dir, "..")
const assets = join(root, "assets", "ime")
const digest = (path: string): string => createHash("sha256").update(readFileSync(path)).digest("hex")

test("the renderer, the main process and the shipped files agree on every asset digest", () => {
  expect(PINYIN_DICTIONARY_SHA256).toBe(IME_ASSET_DIGESTS["pinyin-dict"])
  expect(PINYIN_INDEX_SHA256).toBe(IME_ASSET_DIGESTS["pinyin-index"])
  expect(WUBI_INDEX_SHA256).toBe(IME_ASSET_DIGESTS["wubi86-index"])
  for (const name of IME_ASSET_NAMES) {
    const asset = fileImeAssets(assets).read(name)
    expect(asset.bytes.length).toBeGreaterThan(0)
    expect(asset.sha256).toBe(IME_ASSET_DIGESTS[name])
  }
})

test("the shipped dictionary types a sentence and carries its licence and source", () => {
  const scheme = new SmartPinyinScheme(PinyinDictionary.decode(fileImeAssets(assets).read("pinyin-dict").bytes))
  for (const letter of "rengongzhineng") scheme.press(letter)
  expect(scheme.candidates()[0]).toBe("人工智能")
  const source = JSON.parse(readFileSync(join(assets, "SOURCE.dict.json"), "utf8")) as { dictionary: { id: string; license: string; license_file: string }; output: { sha256: string } }
  expect(source.dictionary).toMatchObject({ id: "rime-ice", license: "GPL-3.0-only" })
  expect(source.output.sha256).toBe(PINYIN_DICTIONARY_SHA256)
  for (const file of [source.dictionary.license_file, "NOTICE.dict.md", "dict.manifest.json"]) expect(existsSync(join(assets, file))).toBe(true)
})

test("the v1 pinyin index still types a common word", () => {
  const index = parseImeIndex(readFileSync(join(assets, "pinyin.index"), "utf8"), { maxCodeLength: 24, lastCodeCharCode: 122 })
  const scheme = new PinyinScheme(index)
  for (const letter of "nihao") scheme.press(letter)
  expect(scheme.candidates()).toContain("你好")
})

test("the wubi index still types through a four-letter code", () => {
  const index = parseImeIndex(readFileSync(join(assets, "wubi86.index"), "utf8"), { maxCodeLength: 4, lastCodeCharCode: 121 })
  const scheme = new WubiScheme(index)
  for (const letter of "wqvb") scheme.press(letter)
  expect(scheme.candidates().length).toBeGreaterThan(0)
})

test("the built-in IME is the default everywhere except macOS", () => {
  expect(builtinImePlatformDefault({ userAgentData: { platform: "macOS" } })).toBe(false)
  expect(builtinImePlatformDefault({ platform: "MacIntel", userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)" })).toBe(false)
  expect(builtinImePlatformDefault({ userAgentData: { platform: "Windows" } })).toBe(true)
  expect(builtinImePlatformDefault({ platform: "Win32", userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" })).toBe(true)
  expect(builtinImePlatformDefault({ platform: "Linux x86_64", userAgent: "Mozilla/5.0 (X11; Linux x86_64)" })).toBe(true)
  expect(builtinImePlatformDefault({})).toBe(true)
  expect(builtinImePlatformDefault({ platform: "iPhone", userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)" })).toBe(false)
})

test("an explicit preference overrides the platform default", () => {
  const macOS = { userAgentData: { platform: "macOS" } }
  const linux = { userAgentData: { platform: "Linux" } }
  expect(resolveBuiltinImeEnabled({ preference: "on", platform: macOS })).toBe(true)
  expect(resolveBuiltinImeEnabled({ preference: "off", platform: linux })).toBe(false)
  expect(resolveBuiltinImeEnabled({ preference: "auto", platform: macOS })).toBe(false)
  expect(resolveBuiltinImeEnabled({ preference: "auto", platform: linux })).toBe(true)
})

test("the IPC parser only accepts the asset names this build has", () => {
  for (const name of IME_ASSET_NAMES) expect(parsers[CHANNELS.imeAsset]({ name })).toEqual({ name })
  expect(() => parsers[CHANNELS.imeAsset]({ name: "pinyin.dict" })).toThrow()
  expect(() => parsers[CHANNELS.imeAsset]({ name: "../credentials" })).toThrow()
  expect(() => parsers[CHANNELS.imeAsset]({})).toThrow()
})

test("every page that types gets the input method, and the secure window never does", () => {
  expect([...CHANNEL_SURFACES[CHANNELS.imeAsset]].sort()).toEqual(["main", "qca", "quick"])
  for (const page of ["src/renderer/app.tsx", "src/renderer/quick/quick-app.tsx", "src/renderer/qca-main.tsx"]) {
    expect(readFileSync(join(root, page), "utf8")).toContain("<BuiltinIme")
  }
  for (const page of ["index.html", "quick/index.html", "qca.html"]) {
    expect(readFileSync(join(root, "src/renderer", page), "utf8")).toContain('href="ime.css"')
  }
  expect(readFileSync(join(root, "src/renderer/secure/main.tsx"), "utf8")).not.toContain("BuiltinIme")
})

const sibling = join(root, "..", "aerie")
const freshness = existsSync(join(sibling, "packages", "ime-core")) && isGitCheckout(sibling) ? test : test.skip
freshness("the vendored engine and assets are identical to the sibling Aerie checkout (skipped: no ../aerie checkout)", () => {
  const differing = vendoredDifferences(siblingFiles(sibling))
  if (differing.length > 0) {
    throw new Error(`Aerie's input method changed; run: bun scripts/sync-ime-core.ts\n  differing: ${differing.join(", ")}`)
  }
})