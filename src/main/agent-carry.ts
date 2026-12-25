// What a client does to bring an Agent and its turns from one of the person's engines to the other (SDK `transfer`): used when this computer's
// Agents go into the account (account-merge.ts) and when the account's are copied here (account-backup.ts).
import { AgentApiError, type AgentBackend, type AgentInfo, type AgentRef, type TransferRun, type TransferSource } from "../../vendor/voxloom-agent-client/src/index.ts"

/** Asks one engine; the caller decides how often it tries. */
export type Caller = <T>(fn: (backend: AgentBackend) => Promise<T>) => Promise<T>

/** The Agent `voxloom up` makes in an account that has none (voxloom src/personal/up.ts). */
const STARTER_NAME = "Assistant"

export async function bundleOf(from: Caller, agent: AgentRef): Promise<Uint8Array> {
  return (await from(backend => backend.exportBundle!(agent, { memory: "agent+person", knowledge: "describe" }).catch((error: unknown) => {
    if (error instanceof AgentApiError && error.toolCode === "memory_disabled") return backend.exportBundle!(agent, { memory: "none", knowledge: "describe" })
    throw error
  }))).bytes
}

export async function carryRun(from: Caller, to: Caller, source: TransferSource, run: TransferRun): Promise<void> {
  const upload = async (item: { name: string; mediaType: string; sizeBytes: number }, read: (backend: AgentBackend) => Promise<Uint8Array>): Promise<string> => {
    if (item.sizeBytes === 0) return ""
    const bytes = await from(read)
    return (await to(backend => backend.uploadFile!({ name: item.name, mediaType: item.mediaType, bytes }))).uploadId
  }
  const files: string[] = [], artifacts: string[] = []
  for (const [index, item] of run.files.entries()) files.push(await upload({ name: item.filename, mediaType: item.mime, sizeBytes: item.sizeBytes }, backend => backend.transferRunFile!(run.runId, index)))
  for (const item of run.artifacts) artifacts.push(await upload(item, async backend => (await backend.getRunArtifactContent!(run.runId, item.revisionId)).bytes))
  await to(backend => backend.transferRun!(source, run, { files, artifacts }))
}

/** The Agent that every new installation starts with, as long as nobody used it: nothing to bring anywhere. */
export async function untouched(from: Caller, agent: AgentInfo): Promise<boolean> {
  return agent.name === STARTER_NAME && agent.revision === 1 && await from(async backend => {
    const { runs, next, skipped } = await backend.transferRuns!(agent.agentId)
    if (runs.length > 0 || next !== null || skipped.unfinished > 0 || skipped.silent > 0) return false
    // An engine that cannot say what it remembers: rather one Agent too many.
    const memory = await backend.listPersonalMemories?.(agent, { status: "all" }).catch(() => undefined)
    return memory !== undefined && memory.agent.length === 0 && memory.person.length === 0
  })
}
