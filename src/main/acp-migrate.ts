// One-time safe migration of legacy standalone `acpBots` (saved by earlier builds) into homogeneous
// VoxLoom Agents configured with `model: acp:<preset>`.
//
// Invariants:
// - Never touches a legacy entry that specifies a custom non-PATH `command` path (kept removable in UI).
// - Runs only when the local VoxLoom engine is reachable, lists the matching `acp:<preset>` model, and
//   supports `create_agent` Changes.
// - Idempotent: checks existing owned Agents first and uses a deterministic idempotency key per legacy
//   record id, so concurrent or repeated runs can never create duplicate Agents.
// - Removes the legacy `acpBot` record ONLY after the VoxLoom Agent is confirmed present.
import type { AgentBackend } from "../../vendor/voxloom-agent-client/src/index.ts"
import { LOCAL_VOXLOOM_ID, type BackendRegistry } from "./backends.ts"
import type { BotsService } from "./a2a-bots.ts"
import type { SettingsStore } from "./settings.ts"
import { starterPersona } from "./starter-persona.ts"

export interface MigrateLegacyAcpDeps {
  store: SettingsStore
  registry: BackendRegistry
  bots: Pick<BotsService, "remove">
  log?: ((message: string, error: unknown) => void) | undefined
}

export interface MigrateLegacyAcpResult {
  migrated: string[]
  skipped: string[]
}

export async function migrateLegacyAcpBots(deps: MigrateLegacyAcpDeps): Promise<MigrateLegacyAcpResult> {
  const legacy = deps.store.read().acpBots
  if (legacy.length === 0) return { migrated: [], skipped: [] }

  const local = deps.registry.get(LOCAL_VOXLOOM_ID)
  if (local === undefined || local.kind !== "voxloom") {
    return { migrated: [], skipped: legacy.map((item) => item.id) }
  }

  let backend: AgentBackend
  try {
    backend = await local.backend()
  } catch {
    return { migrated: [], skipped: legacy.map((item) => item.id) }
  }

  if (backend.listModels === undefined || backend.createChange === undefined) {
    return { migrated: [], skipped: legacy.map((item) => item.id) }
  }

  let availableModels: Set<string>
  let existingAgents: Awaited<ReturnType<AgentBackend["agents"]>>
  try {
    const [modelsResult, agentsResult] = await Promise.all([backend.listModels(), backend.agents()])
    availableModels = new Set(modelsResult.map((item) => item.modelId))
    existingAgents = agentsResult
  } catch {
    return { migrated: [], skipped: legacy.map((item) => item.id) }
  }

  const migrated: string[] = []
  const skipped: string[] = []

  for (const record of legacy) {
    // Respect explicit custom binary paths: only auto-migrate standard PATH-resolved presets.
    if (record.command !== undefined && record.command.trim() !== "") {
      skipped.push(record.id)
      continue
    }
    const targetModelId = `acp:${record.preset}`
    if (!availableModels.has(targetModelId)) {
      skipped.push(record.id)
      continue
    }

    const alreadyExists = existingAgents.some(
      (agent) => agent.access === "owner" && agent.kind !== "a2a" && agent.name === record.name && agent.modelId === targetModelId,
    )

    try {
      if (!alreadyExists) {
        await backend.createChange({
          tool: "create_agent",
          args: {
            name: record.name,
            model: targetModelId,
            instructions: starterPersona(record.name, undefined),
            idempotencyKey: `flybots-migrate-acp:${record.id}`,
          },
        })
      }
      deps.bots.remove(record.id)
      migrated.push(record.name)
    } catch (error) {
      deps.log?.(`legacy ACP migration skipped for ${record.name}`, error)
      skipped.push(record.id)
    }
  }

  return { migrated, skipped }
}
