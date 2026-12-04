import { afterAll, expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, truncateSync, unlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { stageLinuxFiles } from "../scripts/lib/package-lib.ts"
import { publishLinux } from "../scripts/publish-linux.ts"
import { hashFile } from "../src/main/bundled-voxloom.ts"
import { cleanup, tempDir } from "./helpers.ts"

afterAll(cleanup)

function archive(release: string, version: string, customize?: (dir: string) => void): string {
  const build = tempDir()
  const top = `Flybots-${version}-linux-x64`
  const dir = join(build, top)
  stageLinuxFiles(dir, join(import.meta.dir, ".."), version)
  writeFileSync(join(dir, "flybots-bin"), "Electron stand-in", { mode: 0o755 })
  mkdirSync(join(dir, "resources"))
  writeFileSync(join(dir, "resources", "app.asar"), "app stand-in")
  customize?.(dir)
  const name = `${top}.tar.gz`
  const file = join(release, name)
  expect(spawnSync("tar", ["-czf", file, "-C", build, top], { env: { ...process.env, COPYFILE_DISABLE: "1" } }).status).toBe(0)
  writeFileSync(`${file}.sha256`, `${hashFile(file).sha256}  ${name}\n`)
  return name
}

test("publishes a relative Linux artifact and checksum, retaining versions and the family catalog", () => {
  const release = tempDir(), family = tempDir()
  const channel = join(family, "flybots")
  writeFileSync(join(family, "catalog.json"), "existing catalog")
  const oldName = archive(release, "1.2.9")
  const publisherMask = process.umask(0o077)
  let manifest: string
  try { manifest = publishLinux(release, family, "1.2.9") } finally { process.umask(publisherMask) }
  expect(statSync(channel).mode & 0o777).toBe(0o755)
  for (const file of [manifest, join(channel, oldName), join(channel, `${oldName}.sha256`)]) expect(statSync(file).mode & 0o777).toBe(0o644)
  const first = readFileSync(manifest, "utf8")
  expect(publishLinux(release, family, "1.2.9")).toBe(manifest)
  expect(readFileSync(manifest, "utf8")).toBe(first)

  const name = archive(release, "1.2.10")
  publishLinux(release, family, "1.2.10")
  expect(JSON.parse(readFileSync(manifest, "utf8"))).toMatchObject({
    schema_version: "flyclaw.ota.v1", product: "flybots", channel: "stable", version: "1.2.10",
    artifacts: { "linux-x64": { url: name, ...hashFile(join(release, name)) } },
  })
  expect(readFileSync(join(channel, name))).toEqual(readFileSync(join(release, name)))
  expect(readFileSync(join(channel, `${name}.sha256`))).toEqual(readFileSync(join(release, `${name}.sha256`)))
  expect(existsSync(join(channel, oldName))).toBe(true)
  expect(readFileSync(join(family, "catalog.json"), "utf8")).toBe("existing catalog")
  expect(() => publishLinux(release, family, "1.2.9")).toThrow("older version")
})

test("rejects conflicting rebuilds, bad checksums and mislabeled archives without advancing the channel", () => {
  const release = tempDir(), family = tempDir()
  const original = archive(release, "1.0.0")
  const manifest = publishLinux(release, family, "1.0.0")
  const snapshot = readFileSync(manifest, "utf8")
  const file = join(family, "flybots", original)
  const digest = hashFile(file).sha256
  archive(release, "1.0.0", dir => writeFileSync(join(dir, "flybots-bin"), "incompatible rebuild"))
  expect(() => publishLinux(release, family, "1.0.0")).toThrow("different bytes")
  archive(release, "1.1.0", dir => writeFileSync(join(dir, "FLYBOTS_VERSION"), "1.0.0"))
  expect(() => publishLinux(release, family, "1.1.0")).toThrow("version does not match")
  archive(release, "1.1.0", dir => unlinkSync(join(dir, "install.py")))
  expect(() => publishLinux(release, family, "1.1.0")).toThrow("missing install.py")
  const name = archive(release, "1.1.0")
  writeFileSync(join(release, name), "damaged archive")
  expect(() => publishLinux(release, family, "1.1.0")).toThrow("SHA-256")
  expect(readFileSync(manifest, "utf8")).toBe(snapshot)
  expect(hashFile(file).sha256).toBe(digest)
  expect(existsSync(join(family, "flybots", name))).toBe(false)
  expect(existsSync(join(family, "flybots", ".publish-work"))).toBe(false)
})

test("refuses versions and archive sizes outside the Linux updater limits", () => {
  const release = tempDir(), family = tempDir()
  expect(() => publishLinux(release, family, "0.1.1234567890")).toThrow("nine digits")
  const path = join(release, "Flybots-0.2.0-linux-x64.tar.gz")
  writeFileSync(path, "")
  truncateSync(path, 2 * 1024 ** 3 + 1)
  expect(() => publishLinux(release, family, "0.2.0")).toThrow("2 GiB")
  expect(existsSync(join(family, "flybots"))).toBe(false)
})

test("an in-progress publisher keeps exclusive ownership of its staging directory", () => {
  const release = tempDir(), family = tempDir()
  const work = join(family, "flybots", ".publish-work")
  mkdirSync(work, { recursive: true })
  writeFileSync(join(work, "partial-write"), "preserve")
  archive(release, "1.0.0")
  expect(() => publishLinux(release, family, "1.0.0")).toThrow("busy")
  expect(readdirSync(join(family, "flybots"))).toEqual([".publish-work"])
  expect(readFileSync(join(work, "partial-write"), "utf8")).toBe("preserve")
})
