import { afterAll, describe, expect, test } from "bun:test"
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { BUNDLE_MAX_BYTES, readBundleFile, suggestedBundleName, writeBundleFile } from "../src/main/bundle-files.ts"
import { cleanup, tempDir } from "./helpers.ts"

afterAll(cleanup)

describe("readBundleFile", () => {
  test("reads a regular file, refuses a larger one with its size, a directory and a missing path", () => {
    const dir = tempDir()
    writeFileSync(join(dir, "a.vxagent"), "PK\x03\x04hello")
    const ok = readBundleFile(join(dir, "a.vxagent"), 100)
    expect(ok.ok && Buffer.from(ok.bytes).toString()).toBe("PK\x03\x04hello")
    expect(readBundleFile(join(dir, "a.vxagent"), 4)).toEqual({ ok: false, reason: "too_large", size: 9 })
    expect(readBundleFile(dir, 100)).toEqual({ ok: false, reason: "not_a_file" })
    expect(readBundleFile(join(dir, "nope"), 100)).toEqual({ ok: false, reason: "unreadable" })
  })
  test("the default bound is the contract's 72 MiB", () => { expect(BUNDLE_MAX_BYTES).toBe(72 * 1024 * 1024) })
  test("a file exactly at the bound is accepted", () => {
    const dir = tempDir()
    writeFileSync(join(dir, "x"), Buffer.alloc(64, 1))
    expect(readBundleFile(join(dir, "x"), 64)).toMatchObject({ ok: true })
    expect(readBundleFile(join(dir, "x"), 63)).toMatchObject({ ok: false, reason: "too_large" })
  })
})

describe("writeBundleFile", () => {
  test("creates the file with mode 0600 and leaves no temporary file behind", () => {
    const dir = tempDir()
    const target = join(dir, "out.vxagent")
    writeBundleFile(target, new Uint8Array([1, 2, 3]), { overwrite: false })
    expect([...readFileSync(target)]).toEqual([1, 2, 3])
    expect(statSync(target).mode & 0o777).toBe(0o600)
    expect(readdirSync(dir)).toEqual(["out.vxagent"])
  })
  test("without overwrite an existing file is kept untouched (EEXIST), a symlink at the target too", () => {
    const dir = tempDir()
    const target = join(dir, "out.vxagent")
    writeFileSync(target, "precious")
    expect(() => writeBundleFile(target, new Uint8Array([9]), { overwrite: false })).toThrow(expect.objectContaining({ code: "EEXIST" }))
    expect(readFileSync(target, "utf8")).toBe("precious")
    const victim = join(dir, "victim")
    writeFileSync(victim, "keep")
    symlinkSync(victim, join(dir, "link.vxagent"))
    expect(() => writeBundleFile(join(dir, "link.vxagent"), new Uint8Array([9]), { overwrite: false })).toThrow(expect.objectContaining({ code: "EEXIST" }))
    expect(readFileSync(victim, "utf8")).toBe("keep")
    expect(readdirSync(dir).sort()).toEqual(["link.vxagent", "out.vxagent", "victim"])
  })
  test("with overwrite the file is replaced atomically and stays 0600, even over a wider mode", () => {
    const dir = tempDir()
    const target = join(dir, "out.vxagent")
    writeFileSync(target, "old", { mode: 0o644 })
    chmodSync(target, 0o644)
    writeBundleFile(target, new Uint8Array([7, 7]), { overwrite: true })
    expect([...readFileSync(target)]).toEqual([7, 7])
    expect(statSync(target).mode & 0o777).toBe(0o600)
    expect(readdirSync(dir)).toEqual(["out.vxagent"])
  })
  test("a failure (no such directory) leaves nothing behind and does not hide the error", () => {
    const dir = tempDir()
    expect(() => writeBundleFile(join(dir, "missing", "x.vxagent"), new Uint8Array([1]), { overwrite: false })).toThrow(expect.objectContaining({ code: "ENOENT" }))
    expect(existsSync(join(dir, "missing"))).toBe(false)
    mkdirSync(join(dir, "ro"))
    chmodSync(join(dir, "ro"), 0o500)
    try { writeBundleFile(join(dir, "ro", "x"), new Uint8Array([1]), { overwrite: false }) } catch { /* expected, except as root */ }
    chmodSync(join(dir, "ro"), 0o700)
    expect(readdirSync(join(dir, "ro")).filter((name) => name.endsWith(".tmp"))).toEqual([])
  })
})

describe("suggestedBundleName", () => {
  test("keeps a sane name, adds the extension once, strips directories and control characters", () => {
    expect(suggestedBundleName("Research helper.vxagent")).toBe("Research helper.vxagent")
    expect(suggestedBundleName("Research helper")).toBe("Research helper.vxagent")
    expect(suggestedBundleName("../../x/y.VXAGENT")).toBe("y.VXAGENT")
    expect(suggestedBundleName("a\u0000b\nc")).toBe("a_b_c.vxagent")
    expect(suggestedBundleName("...hidden")).toBe("hidden.vxagent")
    expect(suggestedBundleName(undefined)).toBe("agent.vxagent")
    expect(suggestedBundleName("")).toBe("agent.vxagent")
  })
})
