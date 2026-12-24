# Built-in input method

Flybots ships Aerie's standard input method so Chinese can be typed where the system has no usable IME — the packaged
Linux build (and Windows, if its system IME is not wanted) gets pinyin and wubi without extra setup. macOS keeps its
system input method by default; Settings can force the built-in one on or off on any platform.

## What is in the repository

| Path | What it is |
|---|---|
| `vendor/ime-core/` | Aerie's `packages/ime-core`: the pinyin/wubi engine. Byte-identical to the sibling `../aerie` checkout except for one added `// @ts-nocheck` line; synced by `bun scripts/sync-ime-core.ts`, checked by `tests/ime.test.ts`. Never edit it by hand. |
| `assets/ime/` | Aerie's pinned data files: `pinyin.dict` (rime-ice sentence dictionary, about 929,000 entries, 28 MB, GPL-3.0-only), `pinyin.index` (rime-pinyin-simp, Apache-2.0, only a fallback), `wubi86.index` (LGPL-3.0), with their `SOURCE*.json`, `NOTICE*` and licenses. |
| `src/renderer/ime/` | Aerie's web IME layer, adapted: controller and document adapter, text insertion, caret/panel geometry, mode/fuzzy/learning storage, asset loading. |
| `src/renderer/components/BuiltinIme.tsx` | The React mount: one controller per page, candidate panel, scheme/中英 hint, the adapter on every text control. |
| `src/main/ime-assets.ts` | Reads `assets/ime` for the page and hashes it; a mismatch is refused, never skipped. |

## How it is wired

- The page learns one asset at a time over `flybots:ime.asset` (the chat, quick-ask and Qoder workspace pages, never the secure window).
  The main process answers with the bytes and their SHA-256; the page checks that digest against the ones pinned in
  `src/renderer/ime/types.ts` and hashes the bytes again with SubtleCrypto when it exists. A dictionary swapped inside
  the package is refused instead of typing with it.
- `BuiltinIme` attaches a document-level adapter: every `input`/`textarea` (and `contenteditable`) uses the IME, so the
  composers, the quick-ask box and the Settings fields all behave the same. A control can opt out with
  `data-web-wubi="off"`; a textarea that starts with `/` keeps the slash-command keyboard.
- The dictionary is loaded on first use of pinyin, not at boot. The v2 dictionary falling back to the v1 index is the only
  fallback; wubi and pinyin otherwise fail loudly (the hint shows the reason) rather than silently typing nothing.
- The large dictionary costs about 75 MB more memory in a page that typed pinyin and 17 MB in the main process, which keeps
  the bytes so that later pages load it quickly (measured on Linux: ready 1.4 s into the first page load, 0.2 s after a
  reload; letters typed before that go in as they are). Aerie's sentence model (`pinyin-bigram`) is not shipped here.
- The mode (scheme, 中/英) is remembered per page; fuzzy syllables and learned words live in `localStorage`/IndexedDB,
  under `flybots.` keys so they never collide with Aerie's own.
- The platform default lives in `src/renderer/ime/enabled-storage.ts`: macOS off, everything else on. The Settings page
  writes the preference (`auto` / `on` / `off`) and the page applies it immediately; the Qoder workspace reads it when it loads.

## Keys

| Key | What it does |
|---|---|
| `Ctrl+]`, `Ctrl+Shift+I`, `Ctrl+Shift+Space` | enabled schemes, then off (拼音 → 五笔 → 关) |
| `Ctrl+\`` | switch scheme |
| `Shift` (bare), `Ctrl+L` | 中/英 |
| `Ctrl+Space` | input method on/off |
| `↑`/`↓`, `PageUp`/`PageDown`, `←`/`→` | candidates |
| digits `1`–`9`, `Space` | pick a candidate |
| `Enter` | commit the preedit (it does not send the message) |
| `Escape` | drop the composition |

## The dictionary's licence

`pinyin.dict` is a compiled form of [rime-ice](https://github.com/iDvel/rime-ice) under GPL-3.0-only. It is data the
engine reads; no rime-ice code is linked in. What that asks of this repository and of every package:

- The licence, the notice and the pinned source record travel with the file: next to it in `assets/ime/`, and in
  `resources/licenses/ime/` of an installed app. Settings > Input names the dictionary, its licence and its source.
- Anyone who gets the binary can get its source: the five input files at the revision in `dict.manifest.json`, and the
  program that builds it, `scripts/ime/build-pinyin-dict.ts`. If upstream ever disappears, publish those files here.
- The dictionary stays under GPL-3.0-only, and no terms of ours may restrict passing it on or changing it.

To rebuild it (the output must have the pinned digest):

```bash
git clone https://github.com/iDvel/rime-ice /tmp/rime-ice
git -C /tmp/rime-ice checkout da1fbe602e38f26db846fa10120ee64c2b0324c0
mkdir -p /tmp/dict && cp assets/ime/dict.manifest.json /tmp/dict/
bun scripts/ime/build-pinyin-dict.ts --manifest /tmp/dict/dict.manifest.json --source-root /tmp/rime-ice \
  --expect-sha256 a7742bf4d7b2033c93f5d052dabf09fd069939b042ba7cabb1b97af30a04aef6
```

## Refreshing from Aerie

```bash
bun scripts/sync-ime-core.ts           # copy the engine and the data files from ../aerie
bun scripts/sync-ime-core.ts --check   # exit 1 and list what drifted
```

The data files are Aerie's pinned builds; this repository never regenerates them. A change to the engine, the
dictionary, or their digests must arrive together, because `tests/ime.test.ts` checks the three pinned digests (renderer
config, main process, shipped file) against each other.
