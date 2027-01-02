# Built-in fonts

Copied unchanged from their publisher; never rebuilt or subset here. `tests/fonts.test.ts` pins each file's sha256 and verifies TrueType hinting (`0x00010000` flavor).

All three families belong to the **IBM Plex** static TrueType-hinted suite (`fpgm` / `prep` / `cvt ` / `gasp` bytecode hints intact) and use the dedicated 450 `Text` weight for body text so Latin, Simplified Chinese, digits (`1`/`l`/`I`, `0`/`O`), and code remain crisp and high-contrast on 1x non-HiDPI screens and software-rendered (no-GPU) Linux/VDI desktops.

| Files | Family | Source | Licence |
|---|---|---|---|
| `IBMPlexSans-Text.woff2`, `IBMPlexSans-Medium.woff2`, `IBMPlexSans-SemiBold.woff2` | IBM Plex Sans (static hinted) | npm `@ibm/plex-sans` 2.0.0 (`fonts/complete/woff2/`, https://github.com/IBM/plex) | SIL Open Font License 1.1, `LICENSE-IBMPlex.txt` |
| `IBMPlexSansSC-Text.woff2`, `IBMPlexSansSC-SemiBold.woff2` | IBM Plex Sans SC (static hinted) | npm `@ibm/plex-sans-sc` 1.1.0 (`fonts/complete/woff2/hinted/`, https://github.com/IBM/plex) | SIL Open Font License 1.1, `LICENSE-IBMPlex.txt` |
| `IBMPlexMono-Text.woff2`, `IBMPlexMono-Medium.woff2`, `IBMPlexMono-SemiBold.woff2` | IBM Plex Mono (static hinted) | npm `@ibm/plex-mono` 2.5.0 (`fonts/complete/woff2/`, https://github.com/IBM/plex) | SIL Open Font License 1.1, `LICENSE-IBMPlex.txt` |
