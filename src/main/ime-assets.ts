// The built-in input method's data files, read here because the page may not read files. Each read returns the bytes
// and their SHA-256 so the page can refuse an asset that is not the one this build shipped (a swapped dictionary must
// never silently take over the keyboard).
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { IME_ASSET_NAMES, type ImeAssetName } from "../shared/ipc.ts"
import type { ImeAssetView } from "../shared/model.ts"

/** The file behind each asset name; the page only ever names one of these keys. */
export const IME_ASSET_FILES: { readonly [N in ImeAssetName]: string } = {
  "pinyin-dict": "pinyin.dict",
  "pinyin-index": "pinyin.index",
  "wubi86-index": "wubi86.index",
}

/** What this build ships; the renderer keeps the same digests and refuses anything else. */
export const IME_ASSET_DIGESTS: { readonly [N in ImeAssetName]: string } = {
  "pinyin-dict": "8f123aad877c25087ab824d861fffdaa5790dadf60037c50b595b91eb18e2022",
  "pinyin-index": "ef6dc7badce4c847fc0a6aab3f669c0d345ea281a8c328b7b392f7696fe4589b",
  "wubi86-index": "8e413135247c59c4d2725856cda4837fd5f148f7e5c7611815fac2ec70533885",
}

export interface ImeAssetReader {
  read(name: ImeAssetName): ImeAssetView
}

/**
 * Reads from `dir` (the packaged `assets/ime`) and caches what it read: the dictionary is 1.4 MB and a window may ask
 * once per scheme. A digest mismatch is reported to the caller rather than hidden.
 */
export function fileImeAssets(dir: string, options: { verify?: boolean } = {}): ImeAssetReader {
  const cache = new Map<ImeAssetName, ImeAssetView>()
  const verify = options.verify ?? true
  return {
    read(name) {
      const cached = cache.get(name)
      if (cached !== undefined) return cached
      if (!(IME_ASSET_NAMES as readonly string[]).includes(name)) throw new Error("unknown input-method asset")
      const bytes = readFileSync(join(dir, IME_ASSET_FILES[name]))
      const sha256 = createHash("sha256").update(bytes).digest("hex")
      if (verify && sha256 !== IME_ASSET_DIGESTS[name]) {
        throw new Error(`input-method asset ${name} does not match the digest this build shipped`)
      }
      const view = { bytes: new Uint8Array(bytes), sha256 }
      cache.set(name, view)
      return view
    },
  }
}

/** A build without the assets: every read is refused instead of shipping a silent no-op IME. */
export function noImeAssets(): ImeAssetReader {
  return {
    read() {
      throw new Error("This build has no built-in input method assets.")
    },
  }
}
