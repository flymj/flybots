// The built-in input method's data files, fetched from the main process (the page cannot read files) and verified
// against the digests this build pins: a dictionary swapped inside the package must never take over the keyboard.
import type { ImeAssetName } from "../../shared/ipc.ts"
import { PINYIN_DICTIONARY_SHA256, PINYIN_INDEX_SHA256, WUBI_INDEX_SHA256 } from "./types.ts"

const PINNED: { readonly [N in ImeAssetName]: string } = {
  "pinyin-dict": PINYIN_DICTIONARY_SHA256,
  "pinyin-index": PINYIN_INDEX_SHA256,
  "wubi86-index": WUBI_INDEX_SHA256,
}

function hex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer), (byte) => byte.toString(16).padStart(2, "0")).join("")
}

/**
 * One asset, verified twice: the digest the main process reports must be the pinned one, and when SubtleCrypto exists
 * the bytes are hashed here too. Either mismatch refuses the asset instead of typing with the wrong data.
 */
export async function loadImeAsset(name: ImeAssetName): Promise<Uint8Array> {
  const result = await window.flybots.imeAsset(name)
  if (!result.ok) throw new Error(result.error.message)
  const { bytes, sha256 } = result.value
  if (sha256 !== PINNED[name]) throw new Error(`${name}: the main process reported an unexpected digest`)
  if (!(bytes instanceof Uint8Array)) throw new Error(`${name}: the bytes did not arrive intact`)
  const subtle = globalThis.crypto?.subtle
  if (subtle && hex(await subtle.digest("SHA-256", bytes)) !== PINNED[name]) throw new Error(`${name}: digest mismatch`)
  return bytes
}

/** The v2 pinyin dictionary (decode is CPU work; the caller keeps the decoded value). */
export async function loadPinyinDictionary(): Promise<Uint8Array> {
  return loadImeAsset("pinyin-dict")
}

/** A text index (pinyin fallback, wubi): decoded as UTF-8 by the caller through `parseImeIndex`. */
export async function loadImeIndexText(name: "pinyin-index" | "wubi86-index"): Promise<string> {
  return new TextDecoder().decode(await loadImeAsset(name))
}
