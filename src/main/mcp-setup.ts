// MCP server management in the main process: adds streamable-HTTP MCP servers (with or without a bearer token via
// the secure-input window) and removes configured MCP servers by id.
import { AgentApiError } from "../../vendor/voxloom-agent-client/src/index.ts"
import type { McpAddOutcome, McpRemoveOutcome } from "../shared/model.ts"
import type { BackendRegistry } from "./backends.ts"
import { toChangeView } from "./project.ts"
import type { SecureInput } from "./secure-input.ts"

const ADD_MCP_TOOL = "add_mcp_server"
const ADD_MCP_WITH_TOKEN_TOOL = "add_mcp_server_with_token"
const REMOVE_MCP_TOOL = "remove_mcp_server"
const NEEDS_NEWER_MCP = "Managing MCP servers from Flybots needs a newer VoxLoom (voxloom update). You can manage them in the VoxLoom Console."
const NEEDS_NEWER_FIELDS = "Adding an MCP server with a token from Flybots needs a newer VoxLoom (Agent API 1.4.3). Update it with: voxloom update, or use the VoxLoom Console."

export async function addMcpServer(
  registry: BackendRegistry,
  secure: SecureInput,
  input: { botId: string; serverId: string; label: string; url: string; readOnly?: boolean; allowPrivate?: boolean; withToken?: boolean },
): Promise<McpAddOutcome> {
  if (registry.get(input.botId)?.kind === "a2a") throw new AgentApiError("unsupported", "This bot does not configure MCP servers.", 0)
  const features = await registry.features(input.botId, { fresh: true })
  if (!features.changes) throw new AgentApiError("unsupported", NEEDS_NEWER_MCP, 0)
  if (input.withToken === true && !features.changeFields) throw new AgentApiError("unsupported", NEEDS_NEWER_FIELDS, 0)
  const tool = input.withToken === true ? ADD_MCP_WITH_TOKEN_TOOL : ADD_MCP_TOOL
  const change = await registry.call(input.botId, async (backend) => {
    if (backend.createChange === undefined) throw new AgentApiError("unsupported", NEEDS_NEWER_MCP, 0)
    const args: Record<string, unknown> = {
      serverId: input.serverId,
      label: input.label,
      url: input.url,
      ...(input.readOnly === undefined ? {} : { readOnly: input.readOnly }),
      ...(input.allowPrivate === undefined ? {} : { allowPrivate: input.allowPrivate }),
    }
    return (await backend.createChange({ tool, args })).change
  })
  if (input.withToken === true) {
    if (change.state !== "pending" || !Array.isArray(change.fields) || change.fields.length === 0) {
      throw new AgentApiError("internal_error", `VoxLoom did not hold this change for your token (state: ${change.state}). Look at Changes in the sidebar, or use the VoxLoom Console.`, 0)
    }
    const opened = secure.open(input.botId, change, "other", { legacyLabels: false })
    return opened.status === "opened"
      ? { status: "awaiting_token", changeId: change.changeId }
      : { status: "busy", changeId: change.changeId, message: opened.message }
  }
  if (change.state === "applied" && change.tool === ADD_MCP_TOOL) return { status: "applied" }
  if (change.state !== "pending") {
    const why = change.outcome !== null && change.outcome !== "" ? ` VoxLoom says: ${change.outcome}` : ""
    throw new AgentApiError(change.failure?.code ?? "not_applied", `VoxLoom did not add the MCP server (state: ${change.state}).${why}`, 0)
  }
  return { status: "pending", change: toChangeView(change, { legacyLabels: !features.changeFields }) }
}

export async function removeMcpServer(
  registry: BackendRegistry,
  input: { botId: string; serverId: string },
): Promise<McpRemoveOutcome> {
  if (registry.get(input.botId)?.kind === "a2a") throw new AgentApiError("unsupported", "This bot does not configure MCP servers.", 0)
  const features = await registry.features(input.botId, { fresh: true })
  if (!features.changes) throw new AgentApiError("unsupported", NEEDS_NEWER_MCP, 0)
  return await registry.call(input.botId, async (backend): Promise<McpRemoveOutcome> => {
    if (backend.createChange === undefined || backend.decideChange === undefined) throw new AgentApiError("unsupported", NEEDS_NEWER_MCP, 0)
    const { change } = await backend.createChange({ tool: REMOVE_MCP_TOOL, args: { serverId: input.serverId } })
    if (change.state === "applied" && change.tool === REMOVE_MCP_TOOL) return { status: "done" }
    const matches = change.tool === REMOVE_MCP_TOOL && change.state === "pending" && (!Array.isArray(change.fields) || change.fields.length === 0)
    if (!matches) {
      if (change.state === "pending") await backend.decideChange(change.changeId, { decision: "reject", digest: change.digest }).catch(() => undefined)
      throw new AgentApiError("proposal_changed", "VoxLoom proposed something other than removing that MCP server, so nothing was approved.", 0)
    }
    const decided = await backend.decideChange(change.changeId, { decision: "approve", digest: change.digest })
    if (decided.state === "applied") return { status: "done" }
    const why = decided.outcome !== null && decided.outcome !== "" ? ` VoxLoom says: ${decided.outcome}` : ""
    throw new AgentApiError(decided.failure?.code ?? "not_applied", `VoxLoom did not remove the MCP server (state: ${decided.state}).${why}`, 0)
  })
}
