// The iOS copy path: the JS bridge carries only the message text, and the Swift side validates it before
// UIPasteboard. The pure Swift validator is compiled and exercised here like the PmHub harness.
import { describe, expect, mock, test } from "bun:test"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

type RecordedCall = { method: string; args: unknown[] }
const calls: RecordedCall[] = []

const fakePlugin = new Proxy({} as Record<string, unknown>, {
  get(_target, method) {
    if (typeof method !== "string") return undefined
    return (...args: unknown[]) => {
      calls.push({ method, args })
      return Promise.resolve({})
    }
  },
})

mock.module("@capacitor/core", () => ({
  registerPlugin: () => fakePlugin,
}))

const hasSwift = process.platform === "darwin"
  && Bun.spawnSync(["swiftc", "--version"], { stdout: "pipe", stderr: "pipe" }).exitCode === 0
  && Bun.spawnSync(["swift", "--version"], { stdout: "pipe", stderr: "pipe" }).exitCode === 0

const harness = String.raw`
var failures = 0
func check(_ ok: Bool, _ label: String) {
    if !ok {
        print("FAIL: \(label)")
        failures += 1
    }
}

check(MessageCopy.validated("whole message\n\nwith code") == "whole message\n\nwith code", "keeps the whole message including newlines")
check(MessageCopy.validated(nil) == nil, "nil text is refused")
check(MessageCopy.validated("") == nil, "empty text is refused")
check(MessageCopy.validated(" \n\t ") == nil, "whitespace-only text is refused")
check(MessageCopy.validated(String(repeating: "a", count: MessageCopy.limit)) != nil, "text at the limit is accepted")
check(MessageCopy.validated(String(repeating: "a", count: MessageCopy.limit + 1)) == nil, "text past the limit is refused")

if failures > 0 { print("FAILURES: \(failures)"); exit(1) }
print("ALL OK")
`

describe("message copy on iOS", () => {
  test("the bridge sends only the text key, dropping smuggled credentials and URLs", async () => {
    const { FlybotsQca } = await import("../src/mobile/plugin.ts")
    calls.length = 0
    await (FlybotsQca.copyText as (input: unknown) => Promise<void>)({
      text: "整条消息", pat: "secret", token: "secret", url: "https://evil.example", headers: { authorization: "Bearer x" },
    })
    expect(calls).toHaveLength(1)
    expect(calls[0]!.method).toBe("copyText")
    expect(calls[0]!.args[0]).toEqual({ text: "整条消息" })
  })

  test("copyText is registered in both the Swift plugin method list and the ObjC bridge", () => {
    const swift = readFileSync(fileURLToPath(new URL("../ios/App/App/FlybotsQcaPlugin.swift", import.meta.url)), "utf8")
    const objc = readFileSync(fileURLToPath(new URL("../ios/App/App/FlybotsQcaPlugin.m", import.meta.url)), "utf8")
    expect(swift).toContain('CAPPluginMethod(name: "copyText", returnType: CAPPluginReturnPromise)')
    expect(swift).toContain("@objc func copyText(_ call: CAPPluginCall)")
    expect(swift).toContain("UIPasteboard.general.string = text")
    expect(objc).toContain("CAP_PLUGIN_METHOD(copyText, CAPPluginReturnPromise);")
  })

  test.skipIf(!hasSwift)("the Swift validator keeps whole messages and refuses empty or oversized text", () => {
    const dir = mkdtempSync(join(tmpdir(), "flybots-copy-swift-"))
    try {
      const source = readFileSync(fileURLToPath(new URL("../ios/App/App/FlybotsQcaPlugin.swift", import.meta.url)), "utf8")
      const start = source.indexOf("// MARK: - MessageCopy (pure)")
      const end = source.indexOf("// MARK: - End MessageCopy")
      expect(start).toBeGreaterThan(-1)
      expect(end).toBeGreaterThan(start)
      const snippet = source.slice(start, end)
      writeFileSync(join(dir, "main.swift"), `import Foundation\n\n${snippet}\n\n${harness}`)
      const run = Bun.spawnSync(["swift", "-module-cache-path", join(dir, "modules"), join(dir, "main.swift")], { stdout: "pipe", stderr: "pipe" })
      expect(run.exitCode, run.stdout.toString() + run.stderr.toString()).toBe(0)
      expect(run.stdout.toString()).toContain("ALL OK")
      expect(run.stdout.toString()).not.toContain("FAIL")
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }, 120_000)
})