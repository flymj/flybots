import { afterAll, describe, expect, test } from "bun:test"
import { createHash, generateKeyPairSync, sign } from "node:crypto"
import { spawnSync } from "node:child_process"
import { replaceAfterExit } from "../src/main/mac-update.ts"
import { mkdirSync, writeFileSync } from "node:fs"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { CHANNELS, CHANNEL_SURFACES, EVENT_SURFACES, EVENT_UPDATE_CHANGED, parsers } from "../src/shared/ipc.ts"
import {
  DEFAULT_RELEASE_ORIGIN,
  ReleaseUpdater,
  RELEASE_SCHEMA,
  detectReleaseTarget,
  isReleaseNewer,
  parseReleaseManifest,
} from "../src/main/release-updates.ts"
import { cleanup, tempDir } from "./helpers.ts"

afterAll(cleanup)

const sha256 = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex")

describe("release updates contract & target detection", () => {
  test("update channels and events are main-window only and accept no renderer paths or URLs", () => {
    for (const ch of [CHANNELS.updatesStatus, CHANNELS.updatesCheck, CHANNELS.updatesDownload, CHANNELS.updatesOpenPage]) {
      expect(CHANNEL_SURFACES[ch]).toEqual(["main"])
      expect(parsers[ch](undefined)).toBeUndefined()
      expect(() => parsers[ch]({ url: "http://evil.test" })).toThrow()
    }
    expect(EVENT_SURFACES[EVENT_UPDATE_CHANGED]).toEqual(["main"])
  })

  test("detectReleaseTarget picks darwin-arm64, linux-x64-centos7, and linux-x64-ubuntu2004", () => {
    expect(detectReleaseTarget({ platform: "darwin", arch: "arm64" })).toBe("darwin-arm64")
    expect(detectReleaseTarget({ platform: "linux", arch: "x64", electronVersion: "28.3.3", hasCentosRelease: false, osRelease: "" })).toBe("linux-x64-centos7")
    expect(detectReleaseTarget({ platform: "linux", arch: "x64", electronVersion: "45.2.1", hasCentosRelease: true, osRelease: "" })).toBe("linux-x64-centos7")
    expect(detectReleaseTarget({ platform: "linux", arch: "x64", electronVersion: "45.2.1", hasCentosRelease: false, osRelease: 'ID="centos"\n' })).toBe("linux-x64-centos7")
    expect(detectReleaseTarget({ platform: "linux", arch: "x64", electronVersion: "45.2.1", hasCentosRelease: false, osRelease: 'ID=ubuntu\n' })).toBe("linux-x64-ubuntu2004")
    expect(detectReleaseTarget({ platform: "win32", arch: "x64" })).toBeNull()
  })

  test("parseReleaseManifest validates schema and drops invalid or off-path artifacts", () => {
    const goodHash = "a".repeat(64)
    const parsed = parseReleaseManifest(JSON.stringify({
      schema: RELEASE_SCHEMA,
      product: "flybots",
      version: "0.1.7",
      commit: "abcdef123456",
      releasedAt: "2026-12-15T02:00:00Z",
      notes: "Bug fixes",
      artifacts: {
        "darwin-arm64": { filename: "Flybots-0.1.7-macOS15-arm64.zip", url: "/downloads/Flybots-0.1.7-macOS15-arm64.zip", sha256: goodHash, size: 1024 },
        "linux-x64-centos7": { filename: "../evil.tar.gz", url: "/downloads/../evil.tar.gz", sha256: goodHash, size: 1024 },
        "linux-x64-ubuntu2004": { filename: "Flybots-0.1.7-linux-x64-ubuntu2004.tar.gz", url: "https://evil.example/x.tar.gz", sha256: goodHash, size: 1024 },
      },
    }))
    expect(parsed.artifacts["darwin-arm64"]?.filename).toBe("Flybots-0.1.7-macOS15-arm64.zip")
    expect(parsed.artifacts["linux-x64-centos7"]).toBeUndefined()
    expect(parsed.artifacts["linux-x64-ubuntu2004"]).toBeUndefined()
  })

  test("isReleaseNewer compares semver first and handles same-version newer clean commits", () => {
    const manifest = (version: string, commit: string | null, releasedAt: string | null) => ({
      schema: RELEASE_SCHEMA, product: "flybots" as const, version, commit, releasedAt, notes: null, artifacts: {},
    })
    const current = { version: "0.1.6", build: { version: "0.1.6", commit: "111111111111", dirty: false, builtAt: "2026-12-15T00:00:00Z" } }
    expect(isReleaseNewer(manifest("0.1.7", "222222222222", "2026-12-15T01:00:00Z"), current)).toBe(true)
    expect(isReleaseNewer(manifest("0.1.5", "222222222222", "2026-12-15T01:00:00Z"), current)).toBe(false)
    expect(isReleaseNewer(manifest("0.1.6", "111111111111", "2026-12-15T01:00:00Z"), current)).toBe(false)
    expect(isReleaseNewer(manifest("0.1.6", "222222222222", "2026-12-15T01:00:00Z"), current)).toBe(true)
    expect(isReleaseNewer(manifest("0.1.6", "222222222222", "2026-12-15T01:00:00Z"), { ...current, build: { ...current.build, dirty: true } })).toBe(false)
  })
})

describe("ReleaseUpdater", () => {
  test("silent check stays idle when offline; manual check reports error cleanly", async () => {
    const updater = new ReleaseUpdater({
      origin: "http://127.0.0.1:1",
      currentVersion: "0.1.6",
      currentBuild: null,
      target: "darwin-arm64",
      fetch: (async () => { throw new Error("network unreachable") }) as unknown as typeof fetch,
      openExternal: () => undefined,
      chooseSavePath: async () => null,
      revealFile: () => undefined,
    })
    expect((await updater.check({ silent: true })).state).toBe("idle")
    const manual = await updater.check({ silent: false })
    expect(manual.state).toBe("error")
    expect(manual.message).toContain("network unreachable")
  })

  test("downloads, verifies sha256, and saves on macOS; refuses corrupted bytes", async () => {
    const payload = new Uint8Array(Buffer.from("fake-flybots-zip-bytes"))
    const hash = sha256(payload)
    let corrupt = false
    const revealed: string[] = []
    const opened: string[] = []
    const manifest = JSON.stringify({
      schema: RELEASE_SCHEMA,
      product: "flybots",
      version: "0.1.7",
      commit: "abcdef123456",
      releasedAt: "2026-12-15T02:00:00Z",
      notes: "A2A files + CentOS fix",
      artifacts: {
        "darwin-arm64": {
          filename: "Flybots-0.1.7-macOS15-arm64.zip",
          url: "/downloads/Flybots-0.1.7-macOS15-arm64.zip",
          sha256: hash,
          size: payload.byteLength,
        },
      },
    })
    const fakeFetch = (async (input: string | URL) => {
      const url = String(input)
      if (url === `${DEFAULT_RELEASE_ORIGIN}/flybots/releases.json`) return new Response(manifest, { status: 200 })
      if (url === `${DEFAULT_RELEASE_ORIGIN}/downloads/Flybots-0.1.7-macOS15-arm64.zip`) {
        const bytes = corrupt ? new Uint8Array(payload).map((b, i) => (i === 0 ? b ^ 0xff : b)) : payload
        return new Response(bytes, { status: 200, headers: { "content-length": String(bytes.byteLength) } })
      }
      return new Response("not found", { status: 404 })
    }) as unknown as typeof fetch

    const saveTo = join(tempDir(), "Flybots-0.1.7-macOS15-arm64.zip")
    const updater = new ReleaseUpdater({
      currentVersion: "0.1.6",
      currentBuild: null,
      target: "darwin-arm64",
      fetch: fakeFetch,
      openExternal: (u) => { opened.push(u) },
      chooseSavePath: async () => saveTo,
      revealFile: (p) => { revealed.push(p) },
    })

    const checked = await updater.check()
    expect(checked).toMatchObject({ state: "available", latestVersion: "0.1.7", canInstallInPlace: false, filename: "Flybots-0.1.7-macOS15-arm64.zip" })

    corrupt = true
    const bad = await updater.downloadAndApply()
    expect(bad.state).toBe("error")
    expect(bad.message).toContain("SHA-256")
    expect(existsSync(saveTo)).toBe(false)

    corrupt = false
    const ok = await updater.downloadAndApply()
    expect(ok.state).toBe("downloaded")
    expect(Buffer.from(readFileSync(saveTo))).toEqual(Buffer.from(payload))
    expect(revealed).toEqual([saveTo])

    updater.openReleasePage()
    expect(opened).toEqual([`${DEFAULT_RELEASE_ORIGIN}/flybots/#download`])
  })

  test("signed macOS updates download once, wait for confirmation, and reject tampering", async () => {
    const keys = generateKeyPairSync("ed25519")
    const payload = Buffer.from("zip")
    const filename = "Flybots-0.1.7-macOS15-arm64.zip"
    const manifest = { schema: RELEASE_SCHEMA, product: "flybots", version: "0.1.7", artifacts: {
      "darwin-arm64": { filename, url: `/downloads/${filename}`, sha256: sha256(payload), size: payload.length },
    } }
    const signature = sign(null, Buffer.from(JSON.stringify(manifest)), keys.privateKey).toString("base64")
    let body = JSON.stringify({ ...manifest, signature })
    let downloads = 0, confirmations = 0, installs = 0
    const updater = new ReleaseUpdater({
      currentVersion: "0.1.6", currentBuild: null, target: "darwin-arm64",
      publicKey: keys.publicKey.export({ type: "spki", format: "pem" }).toString(),
      fetch: (async (url: string) => {
        if (String(url).endsWith(".json")) return new Response(body)
        downloads++
        return new Response(payload)
      }) as unknown as typeof fetch,
      openExternal() {}, revealFile() {}, chooseSavePath: async () => { throw Error() },
      confirmInstall: async () => ++confirmations > 1,
      installMac: async ({ archivePath }) => { expect(readFileSync(archivePath)).toEqual(payload); installs++ },
    })
    body = JSON.stringify({ ...manifest, signature, version: "0.1.8" })
    expect((await updater.check()).state).toBe("error")
    body = JSON.stringify(manifest)
    expect((await updater.check()).canInstallInPlace).toBe(false)
    expect(downloads).toBe(0)
    body = JSON.stringify({ ...manifest, signature })
    expect((await updater.check({ silent: true })).state).toBe("downloading")
    for (let i = 0; i < 50 && updater.status().state === "downloading"; i++) await Bun.sleep(5)
    expect(updater.status().state).toBe("downloaded")
    expect(confirmations).toBe(0)
    expect((await updater.downloadAndApply()).state).toBe("downloaded")
    expect(installs).toBe(0)
    expect((await updater.check()).state).toBe("downloaded")
    await Promise.all([updater.downloadAndApply(), updater.downloadAndApply()])
    expect([downloads, confirmations, installs]).toEqual([1, 2, 1])
  })

  for (const success of [true, false]) test(`macOS swap restores original if open fails (success=${success})`, () => {
    const root = tempDir(), target = join(root, "Flybots.app"), work = join(root, "work dir"), staged = join(work, "Flybots.app")
    mkdirSync(target)
    mkdirSync(staged, { recursive: true })
    writeFileSync(join(target, "version"), "old")
    writeFileSync(join(staged, "version"), "new")
    const script = replaceAfterExit.replaceAll("/usr/bin/open", success ? "true" : "false").replace("/usr/bin/osascript", "true")
    const result = spawnSync("/bin/sh", ["-c", script, "test", "99999999", target, work, staged], { timeout: 3000 })
    expect(result.status).toBe(success ? 0 : 1)
    expect(readFileSync(join(target, "version"), "utf8")).toBe(success ? "new" : "old")
    expect(existsSync(work)).toBe(false)
  })

  test("packaged Linux x64 confirms, verifies, installs in-place, and restarts", async () => {
    const payload = new Uint8Array(Buffer.from("fake-linux-tarball"))
    const hash = sha256(payload)
    const installed: Array<{ version: string; bytes: Buffer }> = []
    const restarted: string[] = []
    const manifest = JSON.stringify({
      schema: RELEASE_SCHEMA,
      product: "flybots",
      version: "0.1.7",
      commit: "abcdef123456",
      releasedAt: "2026-12-15T02:00:00Z",
      artifacts: {
        "linux-x64-centos7": {
          filename: "Flybots-0.1.7-linux-x64-centos7.tar.gz",
          url: "/downloads/Flybots-0.1.7-linux-x64-centos7.tar.gz",
          sha256: hash,
          size: payload.byteLength,
        },
      },
    })
    const fakeFetch = (async (input: string | URL) => {
      const url = String(input)
      if (url.endsWith("/flybots/releases.json")) return new Response(manifest, { status: 200 })
      if (url.endsWith("/downloads/Flybots-0.1.7-linux-x64-centos7.tar.gz")) return new Response(payload, { status: 200, headers: { "content-length": String(payload.byteLength) } })
      return new Response("not found", { status: 404 })
    }) as unknown as typeof fetch

    const updater = new ReleaseUpdater({
      currentVersion: "0.1.6",
      currentBuild: null,
      target: "linux-x64-centos7",
      origin: "https://updates.example.com",
      fetch: fakeFetch,
      openExternal: () => undefined,
      chooseSavePath: async () => { throw new Error("should not prompt Save dialog for in-place Linux install") },
      revealFile: () => undefined,
      confirmInstall: async () => true,
      installLinux: async ({ archivePath, version }) => { installed.push({ version, bytes: readFileSync(archivePath) }) },
      restartLinux: (v) => { restarted.push(v) },
    })

    const checked = await updater.check()
    expect(checked).toMatchObject({ state: "downloading", canInstallInPlace: true, latestVersion: "0.1.7" })
    for (let i = 0; i < 50 && updater.status().state === "downloading"; i++) await Bun.sleep(5)
    expect(updater.status().state).toBe("downloaded")
    await updater.downloadAndApply()
    expect(installed).toEqual([{ version: "0.1.7", bytes: Buffer.from(payload) }])
    expect(restarted).toEqual(["0.1.7"])
  })
})
