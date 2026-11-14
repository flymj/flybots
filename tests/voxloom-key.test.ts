import { afterAll, describe, expect, test } from "bun:test"
import { join } from "node:path"
import { readFileSync } from "node:fs"
import { KeyHolder, parseEndpointOutput } from "../src/main/voxloom-key.ts"
import { cleanup, script, tempDir } from "./helpers.ts"

afterAll(cleanup)

const TOKEN = "vlu_SECRETSECRETSECRETSECRET1234"
const good = JSON.stringify({ origin: "http://127.0.0.1:4000", audience: "http://127.0.0.1:4000", api: { agent: { major: 1, revision: 3 } }, account: { accountId: "acc-1", username: "box" }, token: TOKEN })
const holder = (bin: string, extra: { timeoutMs?: number; dataDir?: string } = {}) => new KeyHolder({ binary: () => bin, ...(extra.dataDir === undefined ? {} : { dataDir: () => extra.dataDir }), ...(extra.timeoutMs === undefined ? {} : { timeoutMs: extra.timeoutMs }) })

describe("KeyHolder", () => {
  test("valid output gives the key, kept in memory, and the CLI is called without a shell and with the data dir", async () => {
    const dir = tempDir()
    const args = join(dir, "args")
    const bin = script(dir, "voxloom", `echo "$@" > ${args}\necho '${good}'`)
    const keys = holder(bin, { dataDir: "/tmp/some data dir" })
    expect(keys.login).toBe("unknown")
    const result = await keys.refresh()
    expect(result).toEqual({ ok: true, key: { origin: "http://127.0.0.1:4000", audience: "http://127.0.0.1:4000", account: { accountId: "acc-1", username: "box" }, token: TOKEN } })
    expect(keys.current()?.token).toBe(TOKEN)
    expect(keys.login).toBe("ok")
    expect(readFileSync(args, "utf8").trim()).toBe("--data-dir /tmp/some data dir endpoint --json --with-token")
  })

  test("exit 5 is the not-logged-in state, with the CLI's own words, not a crash", async () => {
    const dir = tempDir()
    const bin = script(dir, "voxloom", `echo 'Not logged in for http://127.0.0.1:4000; run: voxloom login --server http://127.0.0.1:4000 --username USER' >&2\nexit 5`)
    const keys = holder(bin)
    const result = await keys.refresh()
    expect(result).toMatchObject({ ok: false, reason: "not_logged_in" })
    expect((result as { message: string }).message).toContain("voxloom login")
    expect(keys.login).toBe("not_logged_in")
    expect(keys.current()).toBeNull()
  })

  test("malformed output is refused and the token never appears in the message", async () => {
    const dir = tempDir()
    for (const [name, out] of [["junk", `not json ${TOKEN}`], ["shape", JSON.stringify({ token: TOKEN })], ["origin", JSON.stringify({ ...JSON.parse(good), origin: "http://evil.example" })], ["empty", JSON.stringify({ ...JSON.parse(good), token: "" })]] as const) {
      const bin = script(dir, `voxloom-${name}`, `echo '${out}'`)
      const result = await holder(bin).refresh()
      expect(result.ok).toBe(false)
      expect(JSON.stringify(result)).not.toContain("SECRET")
    }
  })

  test("a hung CLI is bounded by the timeout", async () => {
    const dir = tempDir()
    const bin = script(dir, "voxloom", "exec sleep 30")
    const started = Date.now()
    const result = await holder(bin, { timeoutMs: 150 }).refresh()
    expect(result).toMatchObject({ ok: false, reason: "unavailable" })
    expect(Date.now() - started).toBeLessThan(3_000)
  })

  test("stderr that carries a credential is redacted; a missing binary is a state", async () => {
    const dir = tempDir()
    const bin = script(dir, "voxloom", `echo 'failed for token ${TOKEN}' >&2\nexit 1`)
    const result = await holder(bin).refresh()
    expect(JSON.stringify(result)).not.toContain("SECRET")
    expect(await new KeyHolder({ binary: () => null }).refresh()).toMatchObject({ ok: false, reason: "unavailable" })
  })

  test("concurrent refreshes share one process; clear() forgets the key", async () => {
    const dir = tempDir()
    const count = join(dir, "count")
    const bin = script(dir, "voxloom", `echo x >> ${count}\nsleep 0.1\necho '${good}'`)
    const keys = holder(bin)
    await Promise.all([keys.refresh(), keys.refresh(), keys.refresh()])
    expect(readFileSync(count, "utf8").trim().split("\n")).toHaveLength(1)
    keys.clear()
    expect(keys.current()).toBeNull()
  })
})

test("parseEndpointOutput keeps the username optional and audience defaulted", () => {
  expect(parseEndpointOutput(JSON.stringify({ origin: "http://localhost:1", token: "t", account: { accountId: "a" } }))).toEqual({ origin: "http://localhost:1", audience: "http://localhost:1", token: "t", account: { accountId: "a" } })
})
