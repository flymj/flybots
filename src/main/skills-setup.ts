// Library skills management in the main process: installs a skill into the owner's library (returning any pending
// confirm-tier Change so the page can show the inspected skills and access levels before approval) and removes one.
import { AgentApiError } from "../../vendor/voxloom-agent-client/src/index.ts"
import type { SkillInstallOutcome, SkillRemoveOutcome } from "../shared/model.ts"
import type { BackendRegistry } from "./backends.ts"
import { toChangeView } from "./project.ts"

const INSTALL_SKILL_TOOL = "install_library_skill"
const REMOVE_SKILL_TOOL = "remove_library_skill"
const NEEDS_NEWER_SKILLS = "Managing library skills from Flybots needs a newer VoxLoom (voxloom update). You can manage them in the VoxLoom Console."

export async function installLibrarySkill(
  registry: BackendRegistry,
  input: { botId: string; source: string; subdirectory?: string; ref?: string; force?: boolean },
): Promise<SkillInstallOutcome> {
  if (registry.get(input.botId)?.kind === "a2a") throw new AgentApiError("unsupported", "This bot does not keep a skill library.", 0)
  const features = await registry.features(input.botId, { fresh: true })
  if (!features.changes) throw new AgentApiError("unsupported", NEEDS_NEWER_SKILLS, 0)
  return await registry.call(input.botId, async (backend): Promise<SkillInstallOutcome> => {
    if (backend.createChange === undefined) throw new AgentApiError("unsupported", NEEDS_NEWER_SKILLS, 0)
    const args: Record<string, unknown> = { source: input.source }
    if (input.subdirectory !== undefined) args.subdirectory = input.subdirectory
    if (input.ref !== undefined) args.ref = input.ref
    if (input.force !== undefined) args.force = input.force
    const { change } = await backend.createChange({ tool: INSTALL_SKILL_TOOL, args })
    if (change.state === "applied" && change.tool === INSTALL_SKILL_TOOL) return { status: "applied" }
    if (change.state !== "pending") {
      const why = change.outcome !== null && change.outcome !== "" ? ` VoxLoom says: ${change.outcome}` : ""
      throw new AgentApiError(change.failure?.code ?? "not_applied", `VoxLoom did not install the skill (state: ${change.state}).${why}`, 0)
    }
    return { status: "pending", change: toChangeView(change, { legacyLabels: !features.changeFields }) }
  })
}

export async function removeLibrarySkill(
  registry: BackendRegistry,
  input: { botId: string; name: string },
): Promise<SkillRemoveOutcome> {
  if (registry.get(input.botId)?.kind === "a2a") throw new AgentApiError("unsupported", "This bot does not keep a skill library.", 0)
  const features = await registry.features(input.botId, { fresh: true })
  if (!features.changes) throw new AgentApiError("unsupported", NEEDS_NEWER_SKILLS, 0)
  return await registry.call(input.botId, async (backend): Promise<SkillRemoveOutcome> => {
    if (backend.createChange === undefined || backend.decideChange === undefined) throw new AgentApiError("unsupported", NEEDS_NEWER_SKILLS, 0)
    const { change } = await backend.createChange({ tool: REMOVE_SKILL_TOOL, args: { name: input.name } })
    if (change.state === "applied" && change.tool === REMOVE_SKILL_TOOL) return { status: "done" }
    const matches = change.tool === REMOVE_SKILL_TOOL && change.state === "pending" && (!Array.isArray(change.fields) || change.fields.length === 0)
    if (!matches) {
      if (change.state === "pending") await backend.decideChange(change.changeId, { decision: "reject", digest: change.digest }).catch(() => undefined)
      throw new AgentApiError("proposal_changed", "VoxLoom proposed something other than removing that skill, so nothing was approved.", 0)
    }
    const decided = await backend.decideChange(change.changeId, { decision: "approve", digest: change.digest })
    if (decided.state === "applied") return { status: "done" }
    const why = decided.outcome !== null && decided.outcome !== "" ? ` VoxLoom says: ${decided.outcome}` : ""
    throw new AgentApiError(decided.failure?.code ?? "not_applied", `VoxLoom did not remove the skill (state: ${decided.state}).${why}`, 0)
  })
}
