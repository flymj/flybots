# Vendored: @fly-family/ime-core

Source: Aerie (`../aerie`), `packages/ime-core` and `packaging/{pinyin-ice,pinyin,wubi}`.

Source commit: 6d87c84cc14e80777e74ee21c149638843802b1a

Vendored on: 2026-12-23

The engine in `src/` is byte-identical to the source except for one added first line, `// @ts-nocheck`, because
Flybots' renderer enables `noUncheckedIndexedAccess` and `exactOptionalPropertyTypes`, which Aerie's package does not.
`scripts/sync-ime-core.ts` adds that line on every sync and the freshness test compares the rest byte for byte; never
edit these files by hand.

The data files in `assets/ime/` are Aerie's pinned builds: `pinyin.dict` (rime-ice, GPL-3.0-only), `pinyin.index`
(rime-pinyin-simp, Apache-2.0: the v1 text index used only when the dictionary cannot be decoded), and `wubi86.index` (wubi, LGPL-3.0). Their
`SOURCE*.json`, `NOTICE*` and license files sit next to them.

Refresh with `bun scripts/sync-ime-core.ts`; the copy is checked by `bun test tests/ime.test.ts`.
