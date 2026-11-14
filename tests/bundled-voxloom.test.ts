import { afterAll, describe, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { chmodSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { aboutText, parseBuildInfo } from "../src/main/about.ts"
import { bundledChecker, checkBundled, hashFile, MANIFEST_SCHEMA, parseManifest, type BundledIo } from "../src/main/bundled-voxloom.ts"
import { SidecarManager, resolveBinary } from "../src/main/sidecar.ts"
import { describeStatus } from "../src/renderer/state/status-text.ts"
import type { AppStatus } from "../src/shared/model.ts"
import { cleanup, script, tempDir } from "./helpers.ts"

afterAll(cleanup)

const sha = (text: string): string => createHash("sha256").update(text).digest("hex")
function bundleDir(content = "#!/bin/sh\necho 'voxloom 9.9.9'\n", over: Record<string, unknown> = {}): string {
  const dir = join(tempDir(), "voxloom")
  const bin = script(dir, "voxloom", content.replace(/^#!\/bin\/sh\n/u, "").replace(/\n$/u, ""))
  const actual = readFileSync(bin, "utf8")
  writeFileSync(join(dir, "manifest.json"), JSON.stringify({ schema: MANIFEST_SCHEMA, file: "voxloom", sha256: sha(actual), size: Buffer.byteLength(actual), version: "voxloom 9.9.9", platform: "linux", arch: "x64", ...over }))
  return dir
}

describe("bundled VoxLoom check", () => {
  test("a binary that matches its manifest is usable, with the version the manifest recorded", () => {
    const dir = bundleDir()
    expect(checkBundled(dir)).toEqual({ ok: true, path: join(dir, "voxloom"), version: "voxloom 9.9.9" })
  })
  test("nothing bundled is not an error: null", () => { expect(checkBundled(tempDir())).toBeNull() })
  test("a changed binary is refused, with the reason", () => {
    const dir = bundleDir()
    writeFileSync(join(dir, "voxloom"), "#!/bin/sh\necho evil\n")
    const result = checkBundled(dir)
    expect(result).toMatchObject({ ok: false })
    expect((result as { reason: string }).reason).toContain("does not match its checksum")
  })
  test("same size, different content is refused too (the hash decides, not the length)", () => {
    const dir = bundleDir("#!/bin/sh\nexit 0\n")
    writeFileSync(join(dir, "voxloom"), "#!/bin/sh\nexit 1\n")
    expect(checkBundled(dir)).toMatchObject({ ok: false })
  })
  test("a binary without a manifest, a manifest without a binary, a malformed manifest, a symlink are all refused", () => {
    const dir = bundleDir()
    writeFileSync(join(dir, "manifest.json"), "{not json")
    expect(checkBundled(dir)).toMatchObject({ ok: false })
    const noManifest = join(tempDir(), "voxloom")
    script(noManifest, "voxloom", "exit 0")
    expect(checkBundled(noManifest)).toMatchObject({ ok: false })
    const noBinary = join(tempDir(), "voxloom")
    mkdirSync(noBinary)
    writeFileSync(join(noBinary, "manifest.json"), "{}")
    expect(checkBundled(noBinary)).toMatchObject({ ok: false })
    const linked = join(tempDir(), "voxloom")
    mkdirSync(linked)
    const real = bundleDir()
    symlinkSync(join(real, "voxloom"), join(linked, "voxloom"))
    writeFileSync(join(linked, "manifest.json"), readFileSync(join(real, "manifest.json")))
    expect(checkBundled(linked)).toMatchObject({ ok: false, reason: expect.stringContaining("not a plain file") })
  })
  test("the manifest must be exactly the documented shape", () => {
    const good = { schema: MANIFEST_SCHEMA, file: "voxloom", sha256: "a".repeat(64), size: 1, version: null, platform: "linux", arch: "x64" }
    expect(parseManifest(JSON.stringify(good))).toMatchObject({ version: null })
    for (const bad of [{ ...good, schema: "x" }, { ...good, file: "../voxloom" }, { ...good, sha256: "A".repeat(64) }, { ...good, size: 0 }, { ...good, size: 1.5 }, { ...good, version: 5 }]) expect(parseManifest(JSON.stringify(bad))).toBeNull()
    expect(parseManifest("[]")).toBeNull()
  })
  test("a success is hashed once per run; a refusal is checked again next time", () => {
    let hashes = 0
    const dir = bundleDir()
    const io: BundledIo = { readText: (p) => readFileSync(p, "utf8"), kind: () => "file", hash: (p) => { hashes += 1; return hashFile(p) } }
    const check = bundledChecker(dir, io)
    expect(check()).toMatchObject({ ok: true })
    expect(check()).toMatchObject({ ok: true })
    expect(hashes).toBe(1)
    writeFileSync(join(dir, "manifest.json"), JSON.stringify({ schema: MANIFEST_SCHEMA, file: "voxloom", sha256: "0".repeat(64), size: 5, version: null, platform: "linux", arch: "x64" }))
    const fresh = bundledChecker(dir, io)
    expect(fresh()).toMatchObject({ ok: false })
    expect(fresh()).toMatchObject({ ok: false })
    expect(hashes).toBe(3)
  })
})

describe("resolveBinary with a bundled VoxLoom", () => {
  test("order: setting, FLYBOTS_VOXLOOM_BIN, bundled, then PATH", () => {
    const dir = tempDir()
    const setting = script(dir, "setting-bin", "exit 0")
    const env = script(dir, "env-bin", "exit 0")
    const onPath = script(join(dir, "bin"), "voxloom", "exit 0")
    const bundledDir = bundleDir()
    const bundled = () => checkBundled(bundledDir)
    const pathEnv = join(dir, "bin")
    expect(resolveBinary({ setting, envValue: env, pathEnv, bundled })).toEqual({ path: setting })
    expect(resolveBinary({ envValue: env, pathEnv, bundled })).toEqual({ path: env })
    expect(resolveBinary({ pathEnv, bundled })).toEqual({ path: join(bundledDir, "voxloom"), bundled: { version: "voxloom 9.9.9" } })
    expect(resolveBinary({ pathEnv, bundled: () => null })).toEqual({ path: onPath })
    expect(resolveBinary({ pathEnv })).toEqual({ path: onPath })
  })
  test("the packaged binary is not even checked when a setting or the environment names one", () => {
    const dir = tempDir()
    const setting = script(dir, "s", "exit 0")
    let checked = 0
    resolveBinary({ setting, pathEnv: "", bundled: () => { checked += 1; return null } })
    expect(checked).toBe(0)
  })
  test("a bundled binary that fails its check is refused, and PATH is NOT used instead", () => {
    const dir = tempDir()
    script(join(dir, "bin"), "voxloom", "exit 0")
    const result = resolveBinary({ pathEnv: join(dir, "bin"), bundled: () => ({ ok: false, reason: "does not match" }) })
    expect(result).toEqual({ refused: "does not match" })
  })
  test("a non-executable bundled binary is refused", () => {
    const dirB = bundleDir()
    chmodSync(join(dirB, "voxloom"), 0o644)
    expect(resolveBinary({ pathEnv: "", bundled: () => checkBundled(dirB) })).toMatchObject({ refused: expect.stringContaining("not executable") })
  })
})

describe("the sidecar with a bundled VoxLoom", () => {
  const READY = `{"event":"ready","origin":"http://127.0.0.1:4321","pid":1,"owner":{"accountId":"a"},"executor":"connected","model":"ready","agent":"Assistant"}`
  const fast = { readyTimeoutMs: 2_000, stopGraceMs: 2_000, killGraceMs: 200, backoffMs: [5], maxImmediateFailures: 1 }

  test("it starts the verified bundled binary and every state says so; the status line names it", async () => {
    const dir = tempDir()
    const content = `echo '${READY}'\ncat >/dev/null`
    const bundled = bundleDir(`#!/bin/sh\n${content}\n`, { version: "voxloom 1.2.3" })
    const m = new SidecarManager({ env: { PATH: join(dir, "none") }, bundled: bundledChecker(bundled), ...fast }, { readEndpoint: () => null })
    const view = await m.start()
    expect(view).toMatchObject({ state: "running", bundled: { version: "voxloom 1.2.3" } })
    expect(m.binary).toBe(join(bundled, "voxloom"))
    const status = { sidecar: view, login: "ok", consoleAvailable: true, dataDir: null, shortcut: { accelerator: "", state: "off" }, versions: { app: "0", sdk: "0", apiMajor: 1, apiRevision: 3 } } as AppStatus
    expect(describeStatus(status).text).toBe("VoxLoom (bundled voxloom 1.2.3) is running · Agent: Assistant")
    await m.stop()
    expect(m.view).toMatchObject({ state: "stopped", bundled: { version: "voxloom 1.2.3" } })
  })

  test("a tampered binary is refused with an explicit failed state, and is never executed", async () => {
    const dir = tempDir()
    const marker = join(dir, "ran")
    const bundled = bundleDir(`#!/bin/sh\necho '${READY}'\ncat >/dev/null\n`)
    writeFileSync(join(bundled, "voxloom"), `#!/bin/sh\ntouch ${marker}\n`)
    chmodSync(join(bundled, "voxloom"), 0o755)
    const m = new SidecarManager({ env: { PATH: join(dir, "none") }, bundled: bundledChecker(bundled), ...fast }, { readEndpoint: () => null })
    const view = await m.start()
    expect(view.state).toBe("failed")
    expect(view.reason).toContain("does not match its checksum")
    expect(view.reason).toContain("Reinstall Flybots")
    expect(m.binary).toBeNull()
    expect(existsSync(marker)).toBe(false)
    expect(describeStatus({ sidecar: view, login: "unknown", consoleAvailable: false, dataDir: null, shortcut: { accelerator: "", state: "off" }, versions: { app: "0", sdk: "0", apiMajor: 1, apiRevision: 3 } }).tone).toBe("bad")
  })

  test("without a bundled binary the wording is the old one", () => {
    const status = { sidecar: { state: "running", ready: { executor: "connected", model: "ready", agent: "A" } }, login: "ok", consoleAvailable: true, dataDir: null, shortcut: { accelerator: "", state: "off" }, versions: { app: "0", sdk: "0", apiMajor: 1, apiRevision: 3 } } as AppStatus
    expect(describeStatus(status).text).toBe("VoxLoom is running · Agent: A")
    expect(describeStatus({ ...status, sidecar: { ...status.sidecar, bundled: { version: null } } }).text).toBe("VoxLoom (bundled) is running · Agent: A")
  })
})

describe("About", () => {
  test("lists the app, Electron, SDK, contract revision, the bundled VoxLoom and the build", () => {
    const about = aboutText({ appVersion: "0.1.0", electronVersion: "45.2.1", sdkVersion: "1.3.2", apiMajor: 1, apiRevision: 3, build: { version: "0.1.0", commit: "abc123", dirty: true, builtAt: "2026-11-14T10:00:00.000Z" }, bundled: { ok: true, path: "/x", version: "voxloom 1.2.3" }, packaged: true })
    expect(about.message).toBe("Flybots 0.1.0")
    for (const part of ["Electron 45.2.1", "Agent client SDK 1.3.2", "contract revision 3", "Bundled VoxLoom: voxloom 1.2.3", "commit abc123 (with uncommitted changes)", "2026-11-14T10:00:00.000Z"]) expect(about.detail).toContain(part)
  })
  test("no bundled VoxLoom, a refused one, no build info", () => {
    const base = { appVersion: "0.1.0", electronVersion: "45", sdkVersion: "1", apiMajor: 1, apiRevision: 3, build: null, packaged: false }
    expect(aboutText({ ...base, bundled: null }).detail).toContain("Bundled VoxLoom: none")
    expect(aboutText({ ...base, bundled: { ok: false, reason: "x" } }).detail).toContain("REFUSED")
    expect(aboutText({ ...base, bundled: null }).detail).toContain("running from source")
  })
  test("build info parsing ignores junk", () => {
    expect(parseBuildInfo('{"version":"0.1.0","commit":null,"dirty":false,"builtAt":"t"}')).toEqual({ version: "0.1.0", commit: null, dirty: false, builtAt: "t" })
    expect(parseBuildInfo("nope")).toBeNull()
    expect(parseBuildInfo(null)).toBeNull()
    expect(parseBuildInfo("{}")).toBeNull()
  })
})
