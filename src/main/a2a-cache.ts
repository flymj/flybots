import { createHash, randomUUID } from "node:crypto"
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises"
import { join } from "node:path"

export function a2aArtifactCache(directory: string, botId: string) {
  const path = (runId: string, revisionId: string) => join(directory,
    createHash("sha256").update(JSON.stringify([botId, runId, revisionId])).digest("hex"))
  return {
    async get(runId: string, revisionId: string) {
      return await readFile(path(runId, revisionId)).catch(() => null)
    },
    async put(runId: string, revisionId: string, bytes: Uint8Array) {
      const target = path(runId, revisionId)
      const temp = `${target}.${randomUUID()}.part`
      try {
        await mkdir(directory, { recursive: true, mode: 0o700 })
        await writeFile(temp, bytes, { flag: "wx", mode: 0o600 })
        await rename(temp, target)
      } catch {
        // A full or read-only cache must not turn an accepted send into a retry.
        await unlink(temp).catch(() => undefined)
      }
    },
  }
}
