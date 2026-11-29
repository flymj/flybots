import { expect, test } from "bun:test"
import { spawnSync } from "node:child_process"

test("the desktop crypto bootstrap supports a main process without a global Web Crypto", () => {
  const bootstrap = new URL("../src/main/runtime-crypto.ts", import.meta.url).href
  const probe = `
    import { strict as assert } from "node:assert"
    require("node:crypto")
    delete globalThis.crypto
    assert.equal(typeof crypto, "undefined")
    await import(${JSON.stringify(bootstrap)})
    assert.match(crypto.randomUUID(), /^[a-f0-9-]{36}$/)
    assert.equal((await crypto.subtle.digest("SHA-256", new Uint8Array())).byteLength, 32)
  `
  const result = spawnSync(process.execPath, ["-e", probe], { encoding: "utf8" })
  expect(result.stderr).toBe("")
  expect(result.status).toBe(0)
})
