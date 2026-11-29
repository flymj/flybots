import { lstat, mkdir, mkdtemp, readdir, readFile, rm } from "node:fs/promises"
import { join, posix } from "node:path"
import { materializePackage, type CatalogEntry, type CatalogSnapshot, type MarketplacePackage } from "../../vendor/vivarium-marketplace/marketplace.mjs"
import { AgentApiError } from "../../vendor/voxloom-agent-client/src/index.ts"

export interface QcaSkillFile {
  path: string
  bytes: Uint8Array
}

const maxFiles = 128
const maxBytes = 10 * 1024 * 1024
const safeSegment = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u
const skillName = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u

export function canImportQcaPackage(pkg: MarketplacePackage, entry: CatalogEntry): boolean {
  return pkg.kind === "standalone-skill" && pkg.entries.length === 1 && entry.kind === "skill"
    && pkg.components?.length === 1 && pkg.components[0] === "skills"
    && typeof entry.installPath === "string" && entry.installPath.endsWith("/SKILL.md")
    && entry.installPath.split("/").every(part => safeSegment.test(part))
}

const unsupported = () => new AgentApiError("unsupported",
  "Qoder import accepts a self-contained standalone Skill with regular files, up to 128 files and 10 MiB. Use Qoder Forward to import other packages.", 0)

export async function stageQcaSkill(snapshot: CatalogSnapshot, pkg: MarketplacePackage, entry: CatalogEntry): Promise<QcaSkillFile[]> {
  if (!canImportQcaPackage(pkg, entry)) throw unsupported()
  await mkdir(snapshot.cacheDir, { recursive: true, mode: 0o700 })
  const temporary = await mkdtemp(join(snapshot.cacheDir, "qca-import-"))
  try {
    const packageRoot = join(temporary, "package")
    await materializePackage(snapshot, pkg.packageId, packageRoot)
    let root = packageRoot
    for (const part of posix.dirname(entry.installPath).split("/")) {
      root = join(root, part)
      if (!(await lstat(root)).isDirectory()) throw unsupported()
    }
    const files: QcaSkillFile[] = []
    let totalBytes = 0
    async function walk(directory: string, prefix: string, depth: number) {
      if (depth > 8) throw unsupported()
      for (const name of (await readdir(directory)).sort()) {
        if (!safeSegment.test(name)) throw unsupported()
        const path = join(directory, name)
        const relative = prefix + name
        const stat = await lstat(path)
        if (stat.isDirectory()) {
          await walk(path, relative + "/", depth + 1)
        } else {
          totalBytes += stat.size
          if (!stat.isFile() || (stat.mode & 0o111) !== 0 || files.length >= maxFiles || totalBytes > maxBytes) throw unsupported()
          files.push({ path: relative, bytes: await readFile(path) })
        }
      }
    }
    await walk(root, "", 0)
    const manifest = files.find(file => file.path === "SKILL.md")
    if (!manifest) throw unsupported()
    let yaml: string | undefined
    try { yaml = /^---\r?\n([^]*?)\r?\n---(?:\r?\n|$)/u.exec(new TextDecoder("utf-8", { fatal: true }).decode(manifest.bytes))?.[1] }
    catch { throw unsupported() }
    const name = /^name:[ \t]*([a-z0-9-]+)[ \t]*\r?$/mu.exec(yaml ?? "")?.[1]
    if (!name || name !== entry.entryId || name.length > 64 || !skillName.test(name) || !/^description:[ \t]*\S/mu.test(yaml ?? "")) throw unsupported()
    if (posix.dirname(entry.installPath).split("/").at(-1) !== name) throw unsupported()
    return files.map(file => ({ path: name + "/" + file.path, bytes: file.bytes }))
  } finally {
    await rm(temporary, { recursive: true, force: true })
  }
}
