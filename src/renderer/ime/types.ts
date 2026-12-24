/**
 * The built-in input method this app ships: the schemes, the dictionary it loads and the
 * defaults the Aerie desktop applies. There is no host config (this app is its own host), so
 * the plan below is a constant instead of `get_app_config`.
 */
export type WebImeSchemeId = "pinyin" | "wubi86"

export type BuiltinImeSchemeConfig = { id: WebImeSchemeId; index_sha256: string }

export type PinyinDictionaryId = "rime-ice"

/** The one dictionary shipped in assets/ime (Aerie's `rime-ice` build, about 929,000 entries, GPL-3.0-only; see docs/design/2026-11-18-builtin-ime.md). */
export const PINYIN_DICTIONARY_ID: PinyinDictionaryId = "rime-ice"
export const PINYIN_DICTIONARY_SHA256 = "a7742bf4d7b2033c93f5d052dabf09fd069939b042ba7cabb1b97af30a04aef6"
export const PINYIN_INDEX_SHA256 = "ef6dc7badce4c847fc0a6aab3f669c0d345ea281a8c328b7b392f7696fe4589b"
export const WUBI_INDEX_SHA256 = "8e413135247c59c4d2725856cda4837fd5f148f7e5c7611815fac2ec70533885"

/** Both schemes are offered; pinyin is the first and therefore the default. */
export const BUILTIN_IME_SCHEMES: readonly BuiltinImeSchemeConfig[] = [
  { id: "pinyin", index_sha256: PINYIN_INDEX_SHA256 },
  { id: "wubi86", index_sha256: WUBI_INDEX_SHA256 },
]

/** Aerie's default fuzzy-syllable set (`common`), applied unless the person changed it. */
export const PINYIN_FUZZY_DEFAULT: readonly string[] = ["common"]

export type BuiltinImePlan = {
  schemes: readonly BuiltinImeSchemeConfig[]
  startActive: boolean
  pinyinFuzzyDefault: readonly string[]
}

export const BUILTIN_IME_PLAN: BuiltinImePlan = {
  schemes: BUILTIN_IME_SCHEMES,
  startActive: true,
  pinyinFuzzyDefault: PINYIN_FUZZY_DEFAULT,
}