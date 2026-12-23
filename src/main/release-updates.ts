// Main-process release update checker & verified downloader targeting the Flybots release site
// (default http://30.21.200.104:27183). The renderer never receives any origin, download URL, or file path:
// The main process owns download, verification, native dialogs and activation.
import { execFile } from "node:child_process"
import { createHash, randomBytes, verify } from "node:crypto"
import { createReadStream } from "node:fs"
import { chmodSync, closeSync, constants, copyFileSync, existsSync, mkdtempSync, openSync, readFileSync, renameSync, rmSync, unlinkSync, writeSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { promisify } from "node:util"
import type { ReleaseUpdateView } from "../shared/model.ts"
import type { BuildInfo } from "./about.ts"

const exec = promisify(execFile)

export const DEFAULT_RELEASE_ORIGIN = "http://30.21.200.104:27183"
export const RELEASE_MANIFEST_PATH = "/flybots/releases.json"
export const RELEASE_PAGE_PATH = "/flybots/#download"
export const RELEASE_SCHEMA = "flybots.release.v1" as const

const STABLE_VERSION = /^(?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){2}$/u
const COMMIT_RE = /^[0-9a-f]{7,40}$/iu
const SHA256_RE = /^[0-9a-f]{64}$/iu
const ARTIFACT_NAME_RE = /^Flybots-(?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){2}-(?:macOS15-arm64\.(?:zip|dmg)|linux-x64-(?:ubuntu2004|centos7)\.tar\.gz)$/u
const MAX_MANIFEST_BYTES = 64 * 1024
const MAX_ARCHIVE_BYTES = 2 * 1024 ** 3
const CHECK_TIMEOUT_MS = 6_000
const DOWNLOAD_TIMEOUT_MS = 10 * 60_000
const PROGRESS_THROTTLE_MS = 150

export type ReleaseTarget = "darwin-arm64" | "linux-x64-ubuntu2004" | "linux-x64-centos7"

export interface ReleaseArtifact {
  filename: string
  url: string
  sha256: string
  size: number
}

export interface ReleaseManifest {
  schema: typeof RELEASE_SCHEMA
  product: "flybots"
  version: string
  commit: string | null
  releasedAt: string | null
  notes: string | null
  artifacts: Partial<Record<ReleaseTarget, ReleaseArtifact>>
}

export function normalizeReleaseOrigin(raw: string | undefined): string {
  const candidate = (raw ?? "").trim() || DEFAULT_RELEASE_ORIGIN
  let parsed: URL
  try { parsed = new URL(candidate) } catch { return DEFAULT_RELEASE_ORIGIN }
  if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || parsed.username !== "" || parsed.password !== "") {
    return DEFAULT_RELEASE_ORIGIN
  }
  return parsed.origin
}

export function compareSemver(a: string, b: string): number {
  const pa = a.split(".").map(Number)
  const pb = b.split(".").map(Number)
  for (let i = 0; i < 3; i += 1) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (diff !== 0) return diff > 0 ? 1 : -1
  }
  return 0
}

export function detectReleaseTarget(env: {
  platform?: NodeJS.Platform
  arch?: string
  electronVersion?: string
  osRelease?: string | null
  hasCentosRelease?: boolean
} = {}): ReleaseTarget | null {
  const platform = env.platform ?? process.platform
  const arch = env.arch ?? process.arch
  if (platform === "darwin" && arch === "arm64") return "darwin-arm64"
  if (platform === "linux" && arch === "x64") {
    const electronMajor = Number((env.electronVersion ?? process.versions.electron ?? "").split(".")[0])
    if (Number.isFinite(electronMajor) && electronMajor > 0 && electronMajor <= 30) return "linux-x64-centos7"
    const hasCentos = env.hasCentosRelease ?? existsSync("/etc/centos-release")
    if (hasCentos) return "linux-x64-centos7"
    let osRelease = env.osRelease
    if (osRelease === undefined) {
      try { osRelease = readFileSync("/etc/os-release", "utf8") } catch { osRelease = null }
    }
    if (typeof osRelease === "string" && /^ID="?centos"?$/im.test(osRelease)) return "linux-x64-centos7"
    return "linux-x64-ubuntu2004"
  }
  return null
}

export function parseReleaseManifest(text: string): ReleaseManifest {
  let raw: unknown
  try { raw = JSON.parse(text) } catch { throw new Error("更新清单 JSON 解析失败。") }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new Error("更新清单格式无效。")
  const r = raw as Record<string, unknown>
  if (r.schema !== RELEASE_SCHEMA || r.product !== "flybots") throw new Error("更新清单版本或产品标识不匹配。")
  if (typeof r.version !== "string" || !STABLE_VERSION.test(r.version)) throw new Error("更新清单版本号无效。")
  const commit = typeof r.commit === "string" && COMMIT_RE.test(r.commit.trim()) ? r.commit.trim().toLowerCase() : null
  const releasedAt = typeof r.releasedAt === "string" && Number.isFinite(Date.parse(r.releasedAt)) ? r.releasedAt.slice(0, 40) : null
  const notes = typeof r.notes === "string" && r.notes.trim() !== "" ? r.notes.trim().slice(0, 500) : null
  const artifactsRaw = r.artifacts
  const artifacts: Partial<Record<ReleaseTarget, ReleaseArtifact>> = {}
  if (typeof artifactsRaw === "object" && artifactsRaw !== null && !Array.isArray(artifactsRaw)) {
    const map = artifactsRaw as Record<string, unknown>
    for (const key of ["darwin-arm64", "linux-x64-ubuntu2004", "linux-x64-centos7"] as const) {
      const entry = map[key]
      if (typeof entry !== "object" || entry === null || Array.isArray(entry)) continue
      const item = entry as Record<string, unknown>
      const filename = typeof item.filename === "string" ? item.filename : ""
      const url = typeof item.url === "string" ? item.url : ""
      const sha256 = typeof item.sha256 === "string" ? item.sha256.toLowerCase() : ""
      const size = typeof item.size === "number" ? item.size : -1
      if (!ARTIFACT_NAME_RE.test(filename)) continue
      if (url !== `/downloads/${filename}`) continue
      if (!SHA256_RE.test(sha256)) continue
      if (!Number.isSafeInteger(size) || size <= 0 || size > MAX_ARCHIVE_BYTES) continue
      artifacts[key] = { filename, url, sha256, size }
    }
  }
  return { schema: RELEASE_SCHEMA, product: "flybots", version: r.version, commit, releasedAt, notes, artifacts }
}

export function isReleaseNewer(manifest: ReleaseManifest, current: { version: string; build: BuildInfo | null }): boolean {
  if (!STABLE_VERSION.test(current.version)) return false
  const cmp = compareSemver(manifest.version, current.version)
  if (cmp > 0) return true
  if (cmp < 0) return false
  const build = current.build
  if (build === null || build.dirty || build.commit === null || manifest.commit === null) return false
  if (manifest.commit.toLowerCase() === build.commit.toLowerCase()) return false
  if (manifest.releasedAt === null) return false
  const remoteMs = Date.parse(manifest.releasedAt)
  const localMs = Date.parse(build.builtAt)
  return Number.isFinite(remoteMs) && Number.isFinite(localMs) && remoteMs > localMs
}

/** Unpacks a verified Linux archive using the running app's trusted `update.py` and activates it via `install.sh --from-update`. */
export async function installVerifiedLinuxArchive(options: {
  runningDir: string
  archivePath: string
  version: string
}): Promise<void> {
  if (!STABLE_VERSION.test(options.version)) throw new Error("无效的版本号。")
  const updateScript = join(options.runningDir, "update.py")
  const installScript = join(options.runningDir, "install.sh")
  if (!existsSync(updateScript) || !existsSync(installScript)) {
    throw new Error("当前安装目录缺少内置更新脚本，请手动解压安装。")
  }
  const work = mkdtempSync(join(tmpdir(), "flybots-http-update-"))
  try {
    const unpackCode = [
      "import runpy, sys",
      "from pathlib import Path",
      "unpack = runpy.run_path(sys.argv[1])['unpack']",
      "root = unpack(Path(sys.argv[2]), Path(sys.argv[3]), sys.argv[4])",
      "print(str(root))",
    ].join("\n")
    const unpacked = await exec("python3", ["-I", "-c", unpackCode, updateScript, options.archivePath, work, options.version], {
      encoding: "utf8",
      maxBuffer: 64 * 1024,
    })
    const packageDir = unpacked.stdout.trim()
    if (packageDir === "" || !existsSync(packageDir)) throw new Error("解压安装包失败。")
    await exec("/bin/sh", [installScript, "--from-update", packageDir], {
      encoding: "utf8",
      maxBuffer: 256 * 1024,
    })
  } catch (error) {
    const stderr = (error as { stderr?: string } | null)?.stderr?.trim()
    throw new Error(stderr || (error instanceof Error ? error.message : "安装新版本失败。"))
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

export interface ReleaseUpdaterDeps {
  publicKey?: string
  installMac?(input: { archivePath: string; version: string }): Promise<void>
  origin?: string | undefined
  currentVersion: string
  currentBuild: BuildInfo | null
  target?: ReleaseTarget | null
  fetch?: typeof fetch
  openExternal(url: string): void
  chooseSavePath(defaultFilename: string): Promise<string | null>
  revealFile(path: string): void
  confirmInstall?(info: { version: string; currentVersion: string; notes: string | null }): Promise<boolean>
  installLinux?(input: { archivePath: string; version: string }): Promise<void>
  restartLinux?(version: string): void
  onChange?(view: ReleaseUpdateView): void
  now?: () => number
}

export class ReleaseUpdater {
  readonly #origin: string
  readonly #currentVersion: string
  readonly #currentBuild: BuildInfo | null
  readonly #target: ReleaseTarget | null
  readonly #fetch: typeof fetch
  readonly #deps: ReleaseUpdaterDeps
  readonly #now: () => number
  #latest: ReleaseManifest | null = null
  #staged: { dir: string; file: string } | null = null
  #workDir: string | null = null
  #checking: Promise<ReleaseUpdateView> | null = null
  #downloading: Promise<ReleaseUpdateView> | null = null
  #view: ReleaseUpdateView

  constructor(deps: ReleaseUpdaterDeps) {
    this.#deps = deps
    this.#origin = normalizeReleaseOrigin(deps.origin)
    this.#currentVersion = deps.currentVersion
    this.#currentBuild = deps.currentBuild
    this.#target = deps.target === undefined ? detectReleaseTarget() : deps.target
    this.#fetch = deps.fetch ?? fetch
    this.#now = deps.now ?? Date.now
    this.#view = {
      state: "idle",
      currentVersion: this.#currentVersion,
      currentCommit: this.#currentBuild?.commit ?? null,
      latestVersion: null,
      latestCommit: null,
      releasedAt: null,
      notes: null,
      filename: null,
      sizeBytes: null,
      downloadedBytes: 0,
      canInstallInPlace: false,
      checkedAt: null,
      message: null,
    }
  }

  status(): ReleaseUpdateView {
    return { ...this.#view }
  }

  openReleasePage(): void {
    this.#deps.openExternal(`${this.#origin}${RELEASE_PAGE_PATH}`)
  }

  async check(options: { silent?: boolean } = {}): Promise<ReleaseUpdateView> {
    if (this.#downloading !== null || this.#staged || this.#view.state === "installing") return this.status()
    if (this.#checking !== null) return await this.#checking
    const silent = options.silent === true
    const run = async (): Promise<ReleaseUpdateView> => {
      if (!silent) this.#set({ ...this.#view, state: "checking", message: null })
      try {
        const response = await this.#fetch(`${this.#origin}${RELEASE_MANIFEST_PATH}`, {
          method: "GET",
          redirect: "error",
          headers: { "cache-control": "no-cache" },
          signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
        })
        if (response.status >= 300 && response.status < 400) {
          await response.body?.cancel().catch(() => undefined)
          throw new Error("更新服务器返回了重定向，已拒绝连接。")
        }
        if (!response.ok) throw new Error(`更新服务器返回 HTTP ${response.status}。`)
        const declared = Number(response.headers.get("content-length"))
        if (Number.isFinite(declared) && declared > MAX_MANIFEST_BYTES) throw new Error("更新清单体积超出限制。")
        const text = await readCappedText(response, MAX_MANIFEST_BYTES)
        const manifest = parseReleaseManifest(text)
        const { signature, ...payload } = JSON.parse(text)
        const signed = typeof signature === "string" && !!this.#deps.publicKey && verify(null,
          Buffer.from(JSON.stringify(payload)), this.#deps.publicKey, Buffer.from(signature, "base64"))
        if (signature !== undefined && !signed) throw new Error("更新清单签名无效，请联系发布者。")
        this.#latest = manifest
        const artifact = this.#target === null ? null : (manifest.artifacts[this.#target] ?? null)
        const newer = isReleaseNewer(manifest, { version: this.#currentVersion, build: this.#currentBuild })
        const trusted = signed || this.#origin.startsWith("https://")
        const mac = this.#target === "darwin-arm64" && !!this.#deps.installMac
          && artifact?.filename === `Flybots-${manifest.version}-macOS15-arm64.zip`
        const linux = this.#target?.startsWith("linux-x64-") && !!this.#deps.installLinux && !!this.#deps.restartLinux
          && artifact?.filename === `Flybots-${manifest.version}-${this.#target}.tar.gz`
        const canInstallInPlace = newer && trusted && !!(mac || linux)
          && compareSemver(manifest.version, this.#currentVersion) > 0
        const view = this.#set({
          state: newer ? "available" : "current",
          currentVersion: this.#currentVersion,
          currentCommit: this.#currentBuild?.commit ?? null,
          latestVersion: manifest.version,
          latestCommit: manifest.commit,
          releasedAt: manifest.releasedAt,
          notes: manifest.notes,
          filename: artifact?.filename ?? null,
          sizeBytes: artifact?.size ?? null,
          downloadedBytes: 0,
          canInstallInPlace,
          checkedAt: this.#now(),
          message: newer ? (!trusted ? "发布清单未经签名，仅支持手动下载。" : null) : `当前已是最新版本（v${this.#currentVersion}）。`,
        })
        if (canInstallInPlace && !this.#downloading) {
          void this.downloadAndApply(true)
          return this.status()
        }
        return view
      } catch (error) {
        if (silent) return this.status()
        const reason = error instanceof Error ? error.message : "无法连接到更新服务器。"
        return this.#set({
          ...this.#view,
          state: "error",
          checkedAt: this.#now(),
          message: `检查更新失败：${reason}`,
        })
      }
    }
    this.#checking = run().finally(() => { this.#checking = null })
    return await this.#checking
  }

  cleanup(): void {
    if (this.#workDir) {
      try { rmSync(this.#workDir, { recursive: true, force: true }) } catch { /* Never block shutdown. */ }
      this.#workDir = null
    }
    this.#staged = null
  }

  async downloadAndApply(background = false): Promise<ReleaseUpdateView> {
    if (this.#downloading !== null) return await this.#downloading
    if (this.#view.state === "installing") return this.status()
    const run = async (): Promise<ReleaseUpdateView> => {
      if (!this.#staged && (this.#latest === null || this.#view.state !== "available")) {
        const checked = await this.check({ silent: false })
        if (checked.state !== "available") return checked
      }
      const manifest = this.#latest!
      const artifact = this.#target === null ? null : (manifest.artifacts[this.#target] ?? null)
      if (artifact === null) {
        this.openReleasePage()
        return this.#set({ ...this.#view, message: "当前平台没有直链安装包，已为您打开发布页。" })
      }
      const inPlace = this.#view.canInstallInPlace
      let saveTarget: string | null = null
      if (!inPlace) {
        saveTarget = await this.#deps.chooseSavePath(artifact.filename)
        if (saveTarget === null) return this.status()
      }

      const workDir = this.#staged?.dir ?? mkdtempSync(join(tmpdir(), "flybots-release-dl-"))
      this.#workDir = workDir
      const tempFile = this.#staged?.file ?? join(workDir, `${artifact.filename}.${randomBytes(4).toString("hex")}.part`)
      try {
        if (!this.#staged) {
          this.#set({ ...this.#view, state: "downloading", downloadedBytes: 0, sizeBytes: artifact.size, message: null })
          await this.#downloadVerified(artifact, tempFile)
        }

        if (inPlace) {
          this.#staged = { dir: workDir, file: tempFile }
          const approved = !background && (this.#deps.confirmInstall
            ? await this.#deps.confirmInstall({ version: manifest.version, currentVersion: this.#currentVersion, notes: manifest.notes })
            : false)
          if (!approved) {
            return this.#set({ ...this.#view, state: "downloaded", message: `Flybots v${manifest.version} 已就绪，重启后生效。` })
          }
          this.#set({ ...this.#view, state: "installing", downloadedBytes: artifact.size, message: `正在安装 Flybots v${manifest.version}…` })
          const hash = createHash("sha256")
          for await (const chunk of createReadStream(tempFile)) hash.update(chunk)
          if (hash.digest("hex") !== artifact.sha256) throw new Error("更新包已改变，请重新下载。")
          const input = { archivePath: tempFile, version: manifest.version }
          if (this.#target === "darwin-arm64") await this.#deps.installMac!(input)
          else {
            await this.#deps.installLinux!(input)
            this.#deps.restartLinux!(manifest.version)
          }
          this.#staged = null
          return this.status()
        }

        const stagedBeside = `${saveTarget!}.part-${randomBytes(4).toString("hex")}`
        try {
          copyToPath(tempFile, stagedBeside)
          renameSync(stagedBeside, saveTarget!)
        } catch (error) {
          try { unlinkSync(stagedBeside) } catch { /* ignore */ }
          throw error
        }
        this.#deps.revealFile(saveTarget!)
        const hint = this.#target === "darwin-arm64"
          ? `Flybots v${manifest.version} 已下载并通过 SHA-256 校验，请解压后拖入「应用程序」覆盖更新。`
          : `Flybots v${manifest.version} 已下载并通过 SHA-256 校验，请解压后运行 ./install.sh 完成更新。`
        return this.#set({
          ...this.#view,
          state: "downloaded",
          downloadedBytes: artifact.size,
          message: hint,
        })
      } catch (error) {
        this.#staged = null
        const reason = error instanceof Error ? error.message : "下载或校验失败。"
        return this.#set({
          ...this.#view,
          state: "error",
          downloadedBytes: 0,
          message: `更新失败：${reason}`,
        })
      } finally {
        if (!this.#staged) this.cleanup()
      }
    }
    this.#downloading = run().catch(() => this.#set({ ...this.#view, state: "error", message: "无法准备更新，请检查磁盘空间和写入权限后重试。" })).finally(() => { this.#downloading = null })
    return await this.#downloading
  }

  async #downloadVerified(artifact: ReleaseArtifact, destination: string): Promise<void> {
    const response = await this.#fetch(`${this.#origin}${artifact.url}`, {
      method: "GET",
      redirect: "error",
      headers: { "cache-control": "no-cache" },
      signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
    })
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel().catch(() => undefined)
      throw new Error("下载地址返回了重定向，已拒绝。")
    }
    if (!response.ok || response.body === null) throw new Error(`下载安装包失败（HTTP ${response.status}）。`)
    const declared = Number(response.headers.get("content-length"))
    if (response.headers.has("content-length") && declared !== artifact.size) {
      await response.body.cancel().catch(() => undefined)
      throw new Error("安装包大小与清单不一致，已中止下载。")
    }
    const fd = openSync(destination, "wx", 0o600)
    const hash = createHash("sha256")
    const reader = response.body.getReader()
    let downloaded = 0
    let lastEmit = 0
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        downloaded += value.byteLength
        if (downloaded > artifact.size) {
          await reader.cancel().catch(() => undefined)
          throw new Error("安装包大小超出清单声明，已中止下载。")
        }
        hash.update(value)
        for (let off = 0; off < value.byteLength;) off += writeSync(fd, value, off, value.byteLength - off)
        const now = this.#now()
        if (now - lastEmit >= PROGRESS_THROTTLE_MS || downloaded === artifact.size) {
          lastEmit = now
          this.#set({ ...this.#view, state: "downloading", downloadedBytes: downloaded, sizeBytes: artifact.size })
        }
      }
    } finally {
      closeSync(fd)
    }
    if (downloaded !== artifact.size) throw new Error("下载不完整，请重试。")
    if (hash.digest("hex") !== artifact.sha256) throw new Error("SHA-256 校验失败，已丢弃文件。")
  }

  #set(next: ReleaseUpdateView): ReleaseUpdateView {
    this.#view = next
    this.#deps.onChange?.({ ...next })
    return { ...next }
  }
}

async function readCappedText(response: Response, maxBytes: number): Promise<string> {
  if (response.body === null) return ""
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined)
      throw new Error("更新清单体积超出限制。")
    }
    chunks.push(value)
  }
  const merged = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) { merged.set(chunk, offset); offset += chunk.byteLength }
  return new TextDecoder("utf-8", { fatal: true }).decode(merged)
}

function copyToPath(source: string, target: string): void {
  copyFileSync(source, target, constants.COPYFILE_EXCL)
  chmodSync(target, 0o644)
}
