// The VoxLoom binary packaged with the app (`resources/voxloom/voxloom` + `manifest.json`, written by
// scripts/package.ts). Before it is first used its sha256 and size are checked against the manifest: a binary that was
// replaced or damaged after packaging is refused, never run. This is a tamper-evidence check for accidents and casual
// swaps, not a defence against someone who can also rewrite the manifest (both live in the same install directory).
import { createHash } from "node:crypto"
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, readSync } from "node:fs"
import { join } from "node:path"
import type { ServerEngine } from "./remote.ts"

export const BUNDLED_BINARY = "voxloom"
export const BUNDLED_MANIFEST = "manifest.json"
export const MANIFEST_SCHEMA = "flybots.voxloom-manifest.v1"

export interface BundledManifest {
  schema: typeof MANIFEST_SCHEMA
  file: typeof BUNDLED_BINARY
  sha256: string
  size: number
  /** What `<binary> --version` printed when it was packaged (first line), or null when it printed nothing usable. */
  version: string | null
  platform: string
  arch: string
}

export type BundledCheck = { ok: true; path: string; version: string | null } | { ok: false; reason: string }

export function parseManifest(text: string): BundledManifest | null {
  let raw: unknown
  try { raw = JSON.parse(text) } catch { return null }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  if (r.schema !== MANIFEST_SCHEMA || r.file !== BUNDLED_BINARY) return null
  if (typeof r.sha256 !== "string" || !/^[0-9a-f]{64}$/u.test(r.sha256)) return null
  if (typeof r.size !== "number" || !Number.isSafeInteger(r.size) || r.size <= 0) return null
  if (r.version !== null && (typeof r.version !== "string" || r.version.length > 200)) return null
  if (typeof r.platform !== "string" || typeof r.arch !== "string") return null
  return { schema: MANIFEST_SCHEMA, file: BUNDLED_BINARY, sha256: r.sha256, size: r.size, version: r.version, platform: r.platform, arch: r.arch }
}

/** sha256 and size of a regular file, read in chunks (a VoxLoom binary is tens of megabytes). */
export function hashFile(path: string): { sha256: string; size: number } {
  const fd = openSync(path, constants.O_RDONLY)
  try {
    if (!fstatSync(fd).isFile()) throw new Error("not a regular file")
    const hash = createHash("sha256")
    const chunk = Buffer.allocUnsafe(1 << 20)
    let size = 0
    for (;;) {
      const got = readSync(fd, chunk, 0, chunk.length, null)
      if (got === 0) break
      hash.update(chunk.subarray(0, got))
      size += got
    }
    return { sha256: hash.digest("hex"), size }
  } finally { closeSync(fd) }
}

export interface BundledIo {
  readText(path: string): string | null
  /** `null` when nothing is there; a symlink or anything not a regular file is reported as such. */
  kind(path: string): "file" | "other" | null
  hash(path: string): { sha256: string; size: number }
}

export const realBundledIo: BundledIo = {
  readText: (path) => { try { return readFileSync(path, "utf8") } catch { return null } },
  kind: (path) => { try { const s = lstatSync(path); return s.isFile() ? "file" : "other" } catch { return null } },
  hash: hashFile,
}

/**
 * `null`: nothing is bundled here (no binary, no manifest). Otherwise the binary is usable only when the manifest is
 * valid and the file matches it; every other combination is an explicit refusal with its reason.
 */
export function checkBundled(dir: string, io: BundledIo = realBundledIo): BundledCheck | null {
  const binary = join(dir, BUNDLED_BINARY)
  const manifestPath = join(dir, BUNDLED_MANIFEST)
  const kind = io.kind(binary)
  const text = io.readText(manifestPath)
  if (kind === null && text === null) return null
  if (kind !== "file") return { ok: false, reason: kind === null ? "The VoxLoom packaged with this app is missing." : "The VoxLoom packaged with this app is not a plain file." }
  const manifest = text === null ? null : parseManifest(text)
  if (manifest === null) return { ok: false, reason: "The VoxLoom packaged with this app has no valid manifest to check it against." }
  let actual: { sha256: string; size: number }
  try { actual = io.hash(binary) } catch { return { ok: false, reason: "The VoxLoom packaged with this app could not be read to check it." } }
  if (actual.size !== manifest.size || actual.sha256 !== manifest.sha256) return { ok: false, reason: `The VoxLoom packaged with this app does not match its checksum (expected ${manifest.sha256.slice(0, 12)}…, found ${actual.sha256.slice(0, 12)}…).` }
  return { ok: true, path: binary, version: manifest.version }
}

/** A checker for `dir` that remembers a success (the binary is hashed once per run), and re-checks after a refusal. */
export function bundledChecker(dir: string, io: BundledIo = realBundledIo): () => BundledCheck | null {
  let verified: BundledCheck | null = null
  return () => {
    if (verified !== null) return verified
    const result = checkBundled(dir, io)
    if (result?.ok === true) verified = result
    return result
  }
}

export const SERVER_ENGINES = "servers.json"

/**
 * The engines for ssh servers of another kind (a Mac's Flybots with a Linux server): `servers.json` lists them, each a gzip file beside it.
 * None listed, or a list that is not valid: none. The checksum is of the unpacked engine, and the server checks it after the copy.
 */
export function readServerEngines(dir: string, io: Pick<BundledIo, "readText"> = realBundledIo): ServerEngine[] {
  let raw: unknown
  try { raw = JSON.parse(io.readText(join(dir, SERVER_ENGINES)) ?? "[]") } catch { return [] }
  if (!Array.isArray(raw)) return []
  return raw.flatMap((item: Record<string, unknown> | null) => {
    const { platform, arch, file, sha256 } = item ?? {}
    if (typeof platform !== "string" || typeof arch !== "string" || typeof sha256 !== "string" || !/^[0-9a-f]{64}$/u.test(sha256)) return []
    return typeof file === "string" && /^[a-z0-9-]+\.gz$/u.test(file) ? [{ platform, arch, path: join(dir, file), sha256 }] : []
  })
}
