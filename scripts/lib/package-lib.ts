// The parts of packaging that are plain file work, kept apart from scripts/package.ts so tests can run them: staging
// the VoxLoom binary with its manifest, checking it is not another platform's, and staging the Linux install files.
import { spawnSync } from "node:child_process"
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { BUNDLED_BINARY, BUNDLED_MANIFEST, hashFile, MANIFEST_SCHEMA, type BundledManifest } from "../../src/main/bundled-voxloom.ts"

export type TargetPlatform = "linux" | "macos"

/** What kind of executable a file is, from its first bytes. A `#!` script (a wrapper) is fine anywhere. */
export function executableKind(head: Uint8Array): "elf" | "macho" | "script" | "pe" | "unknown" {
  const word = (head[0]! << 24 | head[1]! << 16 | head[2]! << 8 | head[3]!) >>> 0
  if (head[0] === 0x23 && head[1] === 0x21) return "script"
  if (word === 0x7f454c46) return "elf"
  if ([0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe, 0xcafebabe].includes(word)) return "macho"
  if (head[0] === 0x4d && head[1] === 0x5a) return "pe"
  return "unknown"
}

/** A binary built for another platform must not be packaged: the app would fail at first start, far from here. */
export function checkBinaryForPlatform(path: string, platform: TargetPlatform): void {
  const head = readFileSync(path).subarray(0, 4)
  if (head.length < 4) throw new Error(`${path} is too small to be a program`)
  const kind = executableKind(head)
  const ok = kind === "script" || (platform === "linux" ? kind === "elf" : kind === "macho")
  if (!ok) throw new Error(`${path} is ${kind === "unknown" ? "not a program this packager recognises" : `a ${kind} binary`}, which does not run on ${platform === "linux" ? "Linux" : "macOS"}. Build VoxLoom for the target platform.`)
}

/** The first line of `<binary> --version` without a leading "voxloom ", or null when it printed nothing usable. */
export function parseVersionOutput(output: string): string | null {
  const first = output.split(/\r?\n/u).map((line) => line.trim()).find((line) => line !== "")
  if (first === undefined) return null
  const version = first.replace(/^voxloom(\s+|$)/iu, "").slice(0, 200)
  return version === "" ? null : version
}

/** Runs `<binary> --version` with a hard bound; a binary that hangs or fails has no recorded version (and the packager says so). */
export function readVersion(binary: string, timeoutMs = 10_000): string | null {
  const result = spawnSync(binary, ["--version"], { encoding: "utf8", timeout: timeoutMs, stdio: ["ignore", "pipe", "ignore"], maxBuffer: 1 << 16 })
  if (result.error !== undefined || result.status !== 0) return null
  return parseVersionOutput(result.stdout)
}

/**
 * A2A sharing (Share…, the TLS listener the app asks its sidecar for) is a compile-time feature of VoxLoom that its
 * default build leaves out. The package's default VoxLoom is the build with it: VoxLoom's main line plus `a2a`.
 */
export const A2A_FEATURE = "a2a"
export const BUNDLE_FEATURES = ["a2a", "group-memory-basic", "outcome-memory", "personal-memory"] as const
/** How to build it, in VoxLoom's checkout. */
export const BUNDLE_COMPILE_COMMAND = `VOXLOOM_FEATURES=${BUNDLE_FEATURES.join(",")} bun run compile`

/** Where VoxLoom's build script writes that binary in a sibling checkout (it names a non-default feature set in the file name). */
export const defaultVoxloomBinary = (root: string): string => join(root, "..", "voxloom", "dist", `voxloom-${BUNDLE_FEATURES.join("+")}`)

/** The features in `voxloom version --json` output, or null when it is not that. */
export function parseFeaturesOutput(output: string): string[] | null {
  let raw: unknown
  try { raw = JSON.parse(output) } catch { return null }
  const features = (raw as { features?: unknown } | null)?.features
  return Array.isArray(features) && features.every((feature) => typeof feature === "string") ? features as string[] : null
}

/** What the binary says it was compiled with (`<binary> version --json`); null when it cannot be asked (another platform's binary, a hang). */
export function readFeatures(binary: string, timeoutMs = 10_000): string[] | null {
  const result = spawnSync(binary, ["version", "--json"], { encoding: "utf8", timeout: timeoutMs, stdio: ["ignore", "pipe", "ignore"], maxBuffer: 1 << 16 })
  if (result.error !== undefined || result.status !== 0) return null
  return parseFeaturesOutput(result.stdout)
}

export interface StageOptions {
  platform: TargetPlatform
  arch: string
  /** Refuse a binary that does not say it was compiled with A2A (the packager's default; `--allow-no-a2a` turns it off). */
  requireA2a?: boolean
  features?: (path: string) => string[] | null
  /** Runs on the staged copy before it is hashed (macOS: ad-hoc signing, which rewrites the file). */
  prepare?: ((stagedPath: string) => void) | undefined
  version?: (path: string) => string | null
}

/**
 * Copies `binary` to `<dir>/voxloom` (0755) and writes `<dir>/manifest.json` with its sha256, size and version. `dir`
 * is emptied first. Without a binary, `dir` is just emptied: the app is then packaged without a bundled VoxLoom.
 */
export function stageVoxloom(dir: string, binary: string | null, options: StageOptions): BundledManifest | null {
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
  if (binary === null) return null
  if (!existsSync(binary)) throw new Error(`The VoxLoom binary ${binary} does not exist.`)
  checkBinaryForPlatform(binary, options.platform)
  const target = join(dir, BUNDLED_BINARY)
  copyFileSync(binary, target)
  chmodSync(target, 0o755)
  options.prepare?.(target)
  if (options.requireA2a === true) {
    const features = (options.features ?? readFeatures)(target)
    if (features === null) throw new Error(`${binary} did not say which features it was compiled with (\`version --json\`), so it cannot be checked for A2A. Build it in VoxLoom's checkout with: ${BUNDLE_COMPILE_COMMAND} (or pass --allow-no-a2a to package it anyway).`)
    if (!features.includes(A2A_FEATURE)) throw new Error(`${binary} was compiled without A2A (features: ${features.join(", ") || "none"}), so sharing an Agent from the packaged app would not work. Build it in VoxLoom's checkout with: ${BUNDLE_COMPILE_COMMAND} (or pass --allow-no-a2a to package it anyway).`)
  }
  const { sha256, size } = hashFile(target)
  const version = (options.version ?? readVersion)(target)
  const manifest: BundledManifest = { schema: MANIFEST_SCHEMA, file: BUNDLED_BINARY, sha256, size, version, platform: options.platform === "linux" ? "linux" : "darwin", arch: options.arch }
  writeFileSync(join(dir, BUNDLED_MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`)
  return manifest
}

/**
 * The files that sit next to the Electron binary in the Linux archive: launcher, install and uninstall scripts, the
 * desktop entry template, the icon, the version the scripts read (FLYBOTS_VERSION; Electron has its own `version` file) and a README.
 */
export function stageLinuxFiles(dir: string, root: string, version: string): void {
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
  const from = join(root, "packaging", "linux")
  for (const name of ["flybots", "install.sh", "uninstall.sh"]) { copyFileSync(join(from, name), join(dir, name)); chmodSync(join(dir, name), 0o755) }
  copyFileSync(join(from, "flybots.desktop"), join(dir, "flybots.desktop"))
  copyFileSync(join(from, "README-linux.txt"), join(dir, "README.txt"))
  copyFileSync(join(root, "assets", "icons", "512x512.png"), join(dir, "flybots.png"))
  writeFileSync(join(dir, "FLYBOTS_VERSION"), `${version}\n`)
}


