# @fly-family/ime-core

Framework-free Wubi 86 and Pinyin composition engines for Bun/TypeScript
applications. The package contains no OpenTUI, Aerie, filesystem, or product
configuration dependency.

```ts
import { PinyinScheme, parseImeIndex } from "@fly-family/ime-core"

const index = parseImeIndex(dictionaryText, {
  maxCodeLength: 24,
  lastCodeCharCode: "z".charCodeAt(0),
})
const ime = new PinyinScheme(index, { maxCandidates: 9 })
```

`maxCandidates` is the number of visible candidates per page. Use
`movePage(-1 | 1)` to page, inspect `pageIndex` and the `hasPreviousPage()` /
`hasNextPage()` boundaries, then select by the visible page's numeric index.

Hosts own persistence and key events. `@fly-family/tui-kit` adds the reusable
OpenTUI controller, embedded dictionaries, and Solid components.

## Binary pinyin dictionary (v2)

Syllable-aware pinyin data (boundaries and upstream weights preserved) uses the
`aerie.pinyin-dict.v2` binary format. Parse a Rime `*.dict.yaml`, encode it, and
decode it anywhere (Bun or browser) without a filesystem dependency:

```ts
import { PinyinDictionary, encodePinyinDictionary, parseRimeDictionary } from "@fly-family/ime-core"

const parsed = parseRimeDictionary(rimeDictYamlText, { defaultWeight: 0 })
const bytes = encodePinyinDictionary(parsed.entries, { title: parsed.name })
const dict = PinyinDictionary.decode(bytes)

dict.lookup(["ni", "hao"]) // exact matches in weight order
const [start, end] = dict.prefixRange([dict.syllableId("ni")]) // ni, ni hao, ni men, ...
for (let i = start; i < end; i += 1) console.log(dict.textOf(i), dict.weightOf(i))
```

The encoder collapses duplicate (syllables, text) pairs to the largest weight
and is deterministic for any input order. v1 `parseImeIndex` remains the
format for Wubi and the legacy pinyin index.
