# Vendored: @fly-family/ime-core

Source: Aerie (`../aerie`), `packages/ime-core` and `packaging/{pinyin,wubi}`.

Source commit: 0d3caaa9e6a9ebbe29ed31b5a9c586116cd19f1a

Vendored on: 2026-11-23

The engine in `src/` is byte-identical to the source except for one added first line, `// @ts-nocheck`, because
Flybots' renderer enables `noUncheckedIndexedAccess` and `exactOptionalPropertyTypes`, which Aerie's package does not.
`scripts/sync-ime-core.ts` adds that line on every sync and the freshness test compares the rest byte for byte; never
edit these files by hand.

The data files in `assets/ime/` are Aerie's pinned builds: `pinyin.dict` (SmartPinyin, Apache-2.0), `pinyin.index`
(the v1 text index used only when the dictionary cannot be decoded), and `wubi86.index` (wubi, LGPL-3.0). Their
`SOURCE*.json`, `NOTICE*` and license files sit next to them.

Refresh with `bun scripts/sync-ime-core.ts`; the copy is checked by `bun test tests/ime-vendor.test.ts`.
