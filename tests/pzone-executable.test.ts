import { expect, test } from "bun:test"
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { delimiter, join } from "node:path"
import { plazaExecutable } from "../src/main/pzone.ts"

test.skipIf(process.platform === "win32")("PZone CLI discovery probes a resolved executable once across PATH aliases", async () => {
  const dir = mkdtempSync(join(tmpdir(), "flybots-pzone-path-"))
  try {
    const old = join(dir, "old")
    const alias = join(dir, "alias")
    const current = join(dir, "current")
    for (const folder of [old, alias, current]) mkdirSync(folder)
    const previousCli = join(old, "pzone")
    writeFileSync(previousCli, '#!/bin/sh\necho probed >> "$0.calls"\n', { mode: 0o700 })
    symlinkSync(previousCli, join(alias, "pzone"))
    const currentCli = join(current, "pzone")
    writeFileSync(currentCli, '#!/bin/sh\n[ "$1" = community ] && [ "$2" = --help ] && echo "community mcp"\n', { mode: 0o700 })
    expect(await plazaExecutable({ PATH: [old, alias, current].join(delimiter) })).toBe(realpathSync(currentCli))
    expect(readFileSync(previousCli + ".calls", "utf8")).toBe("probed\n")
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
