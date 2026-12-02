# Built-in fonts

Copied unchanged from their publishers; never rebuilt or subset here. `tests/fonts.test.ts` pins each file's sha256.

| Files | Family | Source | Licence |
|---|---|---|---|
| `inter-latin-wght-normal.woff2`, `inter-latin-ext-wght-normal.woff2` | Inter (variable, weight axis) | npm `@fontsource-variable/inter` 5.3.0 (https://github.com/rsms/inter) | SIL Open Font License 1.1, `LICENSE-Inter.txt` |
| `jetbrains-mono-latin-wght-normal.woff2`, `jetbrains-mono-latin-ext-wght-normal.woff2` | JetBrains Mono (variable, weight axis) | npm `@fontsource-variable/jetbrains-mono` 5.3.0 (https://github.com/JetBrains/JetBrainsMono) | SIL Open Font License 1.1, `LICENSE-JetBrainsMono.txt` |
| `AlibabaPuHuiTi-3-55-Regular.woff2`, `AlibabaPuHuiTi-3-75-SemiBold.woff2` | Alibaba PuHuiTi 3.0 (阿里巴巴普惠体 3.0) | https://www.alibabafonts.com (files served by `fonts.alibabadesign.com`), fetched 2026-12-02 | Alibaba's own terms; see below |

## Alibaba PuHuiTi 3.0

The publisher's site states (2026-12-02): "阿里巴巴普惠体开放商业授权给所有个人和商家，让更多用户可以免费使用这款字体" and
"Alibaba PuHuiTi (Sans) is a font family that is permanently free and licensed for commercial use in the world."

The formal legal statement linked from the site was not retrieved when these files were added, so embedding the font files in a
distributed application has not been checked against its exact wording. Confirm it before a public release, and replace this
paragraph with the statement's text or link.
