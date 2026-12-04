import { spawnSync } from "node:child_process"
import { chmodSync, copyFileSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { hashFile } from "../src/main/bundled-voxloom.ts"
import pkg from "../package.json"

const defaultFamilyRoot = "/ppusw/share/flymj_share/flyclaw-family"
const stableVersion = /^(?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){2}$/u
const maxArchiveSize = 2 * 1024 ** 3
const schema = "flyclaw.ota.v1"
const platform = "linux-x64"
const filename = (version: string) => `Flybots-${version}-${platform}.tar.gz`

/** Inspect with the source checkout's updater in a private local directory. Nothing inside the release runs. */
function validateArchive(archive: string, version: string): void {
  const validator = join(import.meta.dir, "..", "packaging", "linux", "update.py")
  const check = spawnSync("python3", ["-I", "-c", [
    "import runpy, sys, tempfile",
    "from pathlib import Path",
    "unpack = runpy.run_path(sys.argv[1])['unpack']",
    "try:",
    "    with tempfile.TemporaryDirectory(prefix='flybots-publish-') as temp:",
    "        unpack(Path(sys.argv[2]), Path(temp), sys.argv[3])",
    "except Exception as error:",
    "    sys.exit(str(error))",
  ].join("\n"), validator, archive, version], { encoding: "utf8", maxBuffer: 8192 })
  if (check.error) throw new Error(`Cannot validate the Linux archive. Check that Python 3 is installed: ${check.error.message}`)
  if (check.status !== 0) throw new Error(`The Linux updater cannot install this archive. ${check.stderr.trim()} Rebuild the Linux package.`)
}

function currentManifest(file: string): { version: string; sha256: string; size: number } | null {
  if (!lstatSync(file, { throwIfNoEntry: false })) return null
  const manifest = JSON.parse(readFileSync(file, "utf8"))
  const artifact = manifest?.artifacts?.[platform]
  if (manifest?.schema_version !== schema || manifest.product !== "flybots" || manifest.channel !== "stable" ||
      typeof manifest.version !== "string" || !stableVersion.test(manifest.version) || artifact?.url !== filename(manifest.version) ||
      typeof artifact.sha256 !== "string" || !/^[0-9a-f]{64}$/u.test(artifact.sha256) || !Number.isSafeInteger(artifact.size) || artifact.size <= 0 || artifact.size > maxArchiveSize) {
    throw new Error(`Invalid existing channel manifest. Check ${file} before publishing.`)
  }
  return { version: manifest.version, sha256: artifact.sha256, size: artifact.size }
}

/** Publish only immutable versioned artifacts. Readers discover them through the final manifest rename. */
export function publishLinux(releaseDir: string, familyRoot: string, version: string): string {
  if (!stableVersion.test(version)) throw new Error("Use a stable X.Y.Z package version with at most nine digits per component.")
  if (!statSync(familyRoot, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`Mount or create the family root before publishing: ${familyRoot}`)
  const name = filename(version)
  const source = join(releaseDir, name)
  const sourceStat = lstatSync(source)
  if (!sourceStat.isFile() || sourceStat.size === 0 || sourceStat.size > maxArchiveSize) throw new Error("The release archive must be a nonempty regular file of at most 2 GiB. Rebuild the Linux package.")
  const checksum = readFileSync(`${source}.sha256`, "utf8").trimEnd()
  const expected = checksum.slice(0, 64)
  if (!/^[0-9a-f]{64}$/u.test(expected) || checksum !== `${expected}  ${name}`) throw new Error(`Invalid checksum file for ${name}. Rebuild the Linux package.`)

  const channel = join(familyRoot, "flybots")
  const created = mkdirSync(channel, { recursive: true })
  if (created) chmodSync(channel, (statSync(channel).mode & 0o7777) | 0o555)
  const work = join(channel, ".publish-work")
  try { mkdirSync(work, { mode: 0o700 }) } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new Error(`Publish directory is busy: ${work}. Retry after the publisher finishes. If it was interrupted, remove that directory once the writer has stopped.`)
    throw error
  }
  try {
    const manifestPath = join(channel, "manifest.json")
    const current = currentManifest(manifestPath)
    if (current && Bun.semver.order(version, current.version) < 0) throw new Error(`Refusing to replace ${current.version} with older version ${version}.`)
    const staged = join(work, name)
    copyFileSync(source, staged)
    if (statSync(staged).size !== sourceStat.size) throw new Error("The archive size changed during publication. Retry with a completed Linux package.")
    const { sha256, size } = hashFile(staged)
    if (sha256 !== expected) throw new Error(`SHA-256 verification failed for ${name}. Rebuild the Linux package.`)
    validateArchive(staged, version)
    const destination = join(channel, name)
    if (current?.version === version && (current.sha256 !== sha256 || current.size !== size)) throw new Error(`Version ${version} is already published with different bytes. Bump the package version.`)
    const existing = lstatSync(destination, { throwIfNoEntry: false })
    if (existing) {
      if (!existing.isFile() || existing.size !== size || hashFile(destination).sha256 !== sha256) throw new Error(`The existing ${name} conflicts with this package. Check the channel and publish under a new version.`)
    } else {
      chmodSync(staged, 0o644)
      renameSync(staged, destination)
    }
    const checksumName = `${name}.sha256`
    writeFileSync(join(work, checksumName), `${checksum}\n`)
    chmodSync(join(work, checksumName), 0o644)
    renameSync(join(work, checksumName), join(channel, checksumName))
    if (current?.version !== version) {
      const manifest = { schema_version: schema, product: "flybots", version, released_at: new Date().toISOString(), channel: "stable",
        artifacts: { [platform]: { url: name, sha256, size } } }
      writeFileSync(join(work, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`)
      chmodSync(join(work, "manifest.json"), 0o644)
      renameSync(join(work, "manifest.json"), manifestPath)
    }
    return manifestPath
  } finally { rmSync(work, { recursive: true, force: true }) }
}

if (import.meta.main) {
  try {
    const args = process.argv.slice(2)
    if (args[0] === "--") args.shift()
    if (args.length !== 0 && !(args.length === 2 && args[0] === "--family-root" && args[1]?.trim())) {
      throw new Error("Usage: bun run publish:linux [--family-root PATH]")
    }
    const familyRoot = resolve(args[1] ?? (process.env.FLYCLAW_FAMILY_ROOT?.trim() || defaultFamilyRoot))
    console.log(`Published Flybots ${pkg.version} to ${publishLinux(join(import.meta.dir, "..", "release"), familyRoot, pkg.version)}`)
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
}
