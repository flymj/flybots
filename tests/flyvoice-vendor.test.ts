import { expect, test } from "bun:test"
import { resolve } from "node:path"

test("iOS, desktop and the audio worklet use the same pinned FlyVoice source", () => {
  const check = Bun.spawnSync(["node", "vendor/flyvoice/verify.mjs"], { cwd: resolve(import.meta.dir, "..") })
  if (check.exitCode !== 0) throw new Error(check.stderr.toString())
  expect(check.stdout.toString()).toMatch(/FlyVoice verified at [0-9a-f]{40}/)
})
