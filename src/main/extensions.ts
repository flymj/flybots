// Main-process service for App-level Skills & MCP management over VoxLoom Agent API v1 and Changes.
// Enforces Flybots invariants:
//   - Secrets are never passed through normal IPC; tools with owner fields open SecureInput directly.
//   - Local skill folder selection uses a native OS directory dialog in the main process; the page never names a path.
//   - MCP server listings carry display hosts/paths only, never callable origins or credentials.
import {
  AgentApiError,
  supportsAgentSkills,
  supportsChangeFields,
  supportsChanges,
  supportsMcpManagement,
  supportsSkillInspect,
  supportsSkillSourceHosts,
  type AgentSkillsDetail,
  type ChangeInfo,
  type LibrarySkillDetail,
  type McpServerSummary,
} from "../../vendor/voxloom-agent-client/src/index.ts"
import type {
  AgentSkillsOutcome,
  LibrarySkillDetailView,
  McpAddInput,
  McpAddOutcome,
  McpListOutcome,
  McpMountResult,
  McpRotateCredentialsOutcome,
  McpServerView,
  McpTestOutcome,
  McpUpdateInput,
  McpUpdateOutcome,
  SkillInspectOutcome,
  SkillInstallInput,
  SkillInstallOutcome,
  SkillInstallTarget,
  SkillLevel,
  SkillPickLocalOutcome,
  SkillSourceHostsOutcome,
} from "../shared/extensions.ts"
import type { AgentTarget } from "../shared/ipc.ts"
import type { BackendRegistry } from "./backends.ts"
import { toChangeView } from "./project.ts"
import type { SecureInput } from "./secure-input.ts"

const NOT_VOXLOOM = "Skills and MCP management is only available for VoxLoom bots."
const NEEDS_NEWER = "This feature needs a newer VoxLoom engine. Update VoxLoom and try again."

const levelOf = (raw: unknown): SkillLevel => (raw === "write" || raw === "high" ? raw : "read")

function projectSkillDetail(skill: LibrarySkillDetail): LibrarySkillDetailView {
  return {
    name: String(skill.name),
    description: String(skill.description ?? ""),
    digest: String(skill.digest ?? ""),
    level: levelOf(skill.level),
    declaredLevel: skill.access?.declared === "read" || skill.access?.declared === "write" || skill.access?.declared === "high" ? skill.access.declared : null,
    detectedLevel: levelOf(skill.access?.detected?.level ?? skill.level),
    detectedReasons: Array.isArray(skill.access?.detected?.reasons) ? skill.access.detected.reasons.filter((r): r is string => typeof r === "string").slice(0, 32) : [],
    overrideLevel: skill.access?.override === "read" || skill.access?.override === "write" || skill.access?.override === "high" ? skill.access.override : null,
    files: Array.isArray(skill.files) ? skill.files.filter((f): f is string => typeof f === "string").slice(0, 128) : [],
    skillMarkdown: typeof skill.skillMarkdown === "string" ? skill.skillMarkdown : "",
    truncated: skill.truncated === true,
  }
}

function projectAgentSkills(detail: AgentSkillsDetail) {
  return {
    agentId: String(detail.agentId),
    ref: String(detail.ref),
    name: String(detail.name ?? detail.agentId),
    revision: typeof detail.revision === "number" ? detail.revision : 1,
    installed: (Array.isArray(detail.installed) ? detail.installed : []).map(item => ({
      name: String(item.name),
      description: String(item.description ?? ""),
      digest: String(item.digest ?? ""),
      level: levelOf(item.level),
      enabled: item.enabled === true,
      source: String(item.source ?? "installed"),
      shadowsLibrary: item.shadowsLibrary === true,
      libraryDigestDiffers: item.libraryDigestDiffers === true,
    })),
    library: (Array.isArray(detail.library) ? detail.library : []).map(item => ({
      name: String(item.name),
      description: String(item.description ?? ""),
      level: levelOf(item.level),
      active: item.active === true,
      shadowedByAgent: item.shadowedByAgent === true,
    })),
  }
}

function projectMcpServer(server: McpServerSummary): McpServerView {
  const authKind = server.authKind === "bearer" || server.authKind === "headers" || server.authKind === "oauth" ? server.authKind : "none"
  const transport = server.transport === "stdio" ? "stdio" : "streamable-http"
  return {
    serverId: String(server.serverId),
    label: String(server.label),
    transport,
    authKind,
    readOnly: server.readOnly !== false,
    trusted: server.trusted === true,
    timeoutMs: typeof server.timeoutMs === "number" ? server.timeoutMs : 30_000,
    credentialConfigured: server.credentialConfigured === true,
    hasCredentials: server.hasCredentials === true,
    mountedAgents: Array.isArray(server.mountedAgents) ? server.mountedAgents.filter((a): a is string => typeof a === "string") : [],
    createdAt: String(server.createdAt ?? ""),
    ...(server.allowPrivate === undefined ? {} : { allowPrivate: server.allowPrivate === true }),
    ...(typeof server.host === "string" && server.host !== "" ? { host: server.host } : {}),
    ...(typeof server.path === "string" && server.path !== "" ? { path: server.path } : {}),
    ...(Array.isArray(server.headerNames) ? { headerNames: server.headerNames.filter((h): h is string => typeof h === "string") } : {}),
    ...(Array.isArray(server.secretHeaderNames) ? { secretHeaderNames: server.secretHeaderNames.filter((h): h is string => typeof h === "string") } : {}),
    ...(typeof server.command === "string" ? { command: server.command } : {}),
    ...(Array.isArray(server.args) ? { args: server.args.filter((a): a is string => typeof a === "string") } : {}),
    ...(Array.isArray(server.envNames) ? { envNames: server.envNames.filter((e): e is string => typeof e === "string") } : {}),
    ...(Array.isArray(server.secretEnvNames) ? { secretEnvNames: server.secretEnvNames.filter((e): e is string => typeof e === "string") } : {}),
    ...(Array.isArray(server.secretFiles) ? {
      secretFiles: server.secretFiles.map(file => ({ name: String(file.name), env: String(file.env), configured: file.configured === true })),
    } : {}),
    ...(server.oauth === undefined ? {} : {
      oauth: {
        status: String(server.oauth.status),
        configured: server.oauth.configured === true,
        ...(typeof server.oauth.expiresAt === "number" ? { expiresAt: server.oauth.expiresAt } : {}),
        ...(typeof server.oauth.error === "string" ? { error: server.oauth.error } : {}),
      },
    }),
  }
}

function assertVoxloom(registry: BackendRegistry, botId: string): void {
  if (registry.get(botId)?.kind !== "voxloom") throw new AgentApiError("unsupported", NOT_VOXLOOM, 0)
}

export interface ExtensionsDeps {
  registry: BackendRegistry
  secure: SecureInput
  /** Native OS directory picker for installing local skills in personal host-env mode. */
  chooseSkillFolder?: (() => Promise<string | null>) | undefined
}

export class ExtensionsService {
  readonly #registry: BackendRegistry
  readonly #secure: SecureInput
  readonly #chooseSkillFolder: (() => Promise<string | null>) | undefined

  constructor(deps: ExtensionsDeps) {
    this.#registry = deps.registry
    this.#secure = deps.secure
    this.#chooseSkillFolder = deps.chooseSkillFolder
  }

  async inspectLibrarySkill(botId: string, name: string): Promise<SkillInspectOutcome> {
    if (this.#registry.get(botId)?.kind !== "voxloom") return { status: "unsupported", reason: NOT_VOXLOOM }
    return await this.#registry.call(botId, async (backend): Promise<SkillInspectOutcome> => {
      const meta = await backend.meta()
      if (!supportsSkillInspect(meta) || backend.inspectLibrarySkill === undefined) {
        return { status: "unsupported", reason: NEEDS_NEWER }
      }
      return { status: "ok", skill: projectSkillDetail(await backend.inspectLibrarySkill(name)) }
    })
  }

  async listAgentSkills(botId: string, agent: AgentTarget): Promise<AgentSkillsOutcome> {
    if (this.#registry.get(botId)?.kind !== "voxloom") return { status: "unsupported", reason: NOT_VOXLOOM }
    return await this.#registry.call(botId, async (backend): Promise<AgentSkillsOutcome> => {
      const meta = await backend.meta()
      if (!supportsAgentSkills(meta) || backend.listAgentSkills === undefined) {
        return { status: "unsupported", reason: NEEDS_NEWER }
      }
      return { status: "ok", detail: projectAgentSkills(await backend.listAgentSkills(agent)) }
    })
  }

  async installSkill(input: SkillInstallInput): Promise<SkillInstallOutcome> {
    assertVoxloom(this.#registry, input.botId)
    return await this.#registry.call(input.botId, async (backend): Promise<SkillInstallOutcome> => {
      const meta = await backend.meta()
      if (!supportsChanges(meta) || backend.createChange === undefined) {
        throw new AgentApiError("unsupported", NEEDS_NEWER, 0)
      }
      const isLibrary = input.target.scope === "library"
      const tool = isLibrary ? "install_library_skill" : "install_agent_skill"
      const args: Record<string, unknown> = {
        ...(input.force === true ? { force: true } : {}),
        ...(input.target.scope === "agent" ? { ref: input.target.agentRef, enable: input.target.enable !== false } : {}),
      }
      if (input.kind === "source") {
        args.source = input.source
        if (input.gitRef !== undefined && input.gitRef !== "") {
          if (isLibrary) args.ref = input.gitRef
          else args.gitRef = input.gitRef
        }
        if (input.subdirectory !== undefined && input.subdirectory !== "") args.subdirectory = input.subdirectory
      } else if (input.kind === "fromAgent") {
        args.fromAgent = { ref: input.fromAgent.ref, skill: input.fromAgent.skill }
      } else {
        if (isLibrary) throw new AgentApiError("invalid_request", "librarySkill is only valid when installing onto a specific Agent.", 0)
        args.librarySkill = input.librarySkill
      }
      const { change } = await backend.createChange({ tool, args })
      const view = toChangeView(change)
      return { status: change.state === "applied" ? "applied" : "pending", change: view }
    })
  }

  async pickLocalSkillFolder(botId: string, target: SkillInstallTarget, force = false): Promise<SkillPickLocalOutcome> {
    assertVoxloom(this.#registry, botId)
    if (this.#chooseSkillFolder === undefined) {
      throw new AgentApiError("unavailable", "Choosing a local skill folder is unavailable in this environment.", 0)
    }
    const folder = await this.#chooseSkillFolder()
    if (folder === null || folder.trim() === "") return { status: "cancelled" }
    return await this.#registry.call(botId, async (backend): Promise<SkillPickLocalOutcome> => {
      const meta = await backend.meta()
      if (!supportsChanges(meta) || backend.createChange === undefined) {
        throw new AgentApiError("unsupported", NEEDS_NEWER, 0)
      }
      const isLibrary = target.scope === "library"
      const tool = isLibrary ? "install_library_skill" : "install_agent_skill"
      const args: Record<string, unknown> = {
        localPath: folder,
        ...(force ? { force: true } : {}),
        ...(target.scope === "agent" ? { ref: target.agentRef, enable: target.enable !== false } : {}),
      }
      const { change } = await backend.createChange({ tool, args })
      return { status: change.state === "applied" ? "applied" : "pending", change: toChangeView(change) }
    })
  }

  async updateLibrarySkill(botId: string, name: string): Promise<SkillInstallOutcome> {
    assertVoxloom(this.#registry, botId)
    return await this.#registry.call(botId, async (backend): Promise<SkillInstallOutcome> => {
      const meta = await backend.meta()
      if (!supportsChanges(meta) || backend.createChange === undefined) {
        throw new AgentApiError("unsupported", NEEDS_NEWER, 0)
      }
      const { change } = await backend.createChange({ tool: "update_library_skill", args: { name } })
      return { status: change.state === "applied" ? "applied" : "pending", change: toChangeView(change) }
    })
  }

  async removeLibrarySkill(botId: string, name: string): Promise<void> {
    assertVoxloom(this.#registry, botId)
    await this.#registry.call(botId, async (backend) => {
      const meta = await backend.meta()
      if (!supportsChanges(meta) || backend.createChange === undefined || backend.decideChange === undefined) {
        throw new AgentApiError("unsupported", NEEDS_NEWER, 0)
      }
      const { change } = await backend.createChange({ tool: "remove_library_skill", args: { name } })
      await this.#approveExactChange(backend, change, "remove_library_skill", item => item.key === `library-:${name}`)
    })
  }

  async detachAgentSkills(botId: string, ref: string, skills: string[]): Promise<void> {
    assertVoxloom(this.#registry, botId)
    await this.#registry.call(botId, async (backend) => {
      const meta = await backend.meta()
      if (!supportsChanges(meta) || backend.createChange === undefined) {
        throw new AgentApiError("unsupported", NEEDS_NEWER, 0)
      }
      const agent = (await backend.agents()).find(row => row.ref === ref)
      if (agent === undefined) throw new AgentApiError("not_found", "VoxLoom no longer lists this Agent.", 404)
      const { change } = await backend.createChange({
        tool: "detach_agent_skills",
        args: { ref, expectedRevision: agent.revision, skills },
      })
      if (change.state !== "applied") {
        throw new AgentApiError(change.failure?.code ?? "not_applied", `Could not detach skills (state: ${change.state}).`, 0)
      }
    })
  }

  async removeAgentSkill(botId: string, ref: string, name: string): Promise<void> {
    assertVoxloom(this.#registry, botId)
    await this.#registry.call(botId, async (backend) => {
      const meta = await backend.meta()
      if (!supportsChanges(meta) || backend.createChange === undefined || backend.decideChange === undefined) {
        throw new AgentApiError("unsupported", NEEDS_NEWER, 0)
      }
      const { change } = await backend.createChange({ tool: "remove_agent_skill", args: { ref, name } })
      await this.#approveExactChange(backend, change, "remove_agent_skill", item => item.key === `agent-skill-:${name}`)
    })
  }

  async listSkillSourceHosts(botId: string): Promise<SkillSourceHostsOutcome> {
    if (this.#registry.get(botId)?.kind !== "voxloom") return { status: "unsupported", reason: NOT_VOXLOOM }
    return await this.#registry.call(botId, async (backend): Promise<SkillSourceHostsOutcome> => {
      const meta = await backend.meta()
      if (!supportsSkillSourceHosts(meta) || backend.listSkillSourceHosts === undefined) {
        return { status: "unsupported", reason: NEEDS_NEWER }
      }
      const result = await backend.listSkillSourceHosts()
      return {
        status: "ok",
        hosts: Array.isArray(result.hosts) ? result.hosts.filter((h): h is string => typeof h === "string") : [],
        canManage: result.canManage === true,
      }
    })
  }

  async setSkillSourceHosts(botId: string, hosts: string[]): Promise<SkillSourceHostsOutcome> {
    assertVoxloom(this.#registry, botId)
    return await this.#registry.call(botId, async (backend): Promise<SkillSourceHostsOutcome> => {
      const meta = await backend.meta()
      if (!supportsChanges(meta) || !supportsSkillSourceHosts(meta) || backend.createChange === undefined || backend.decideChange === undefined || backend.listSkillSourceHosts === undefined) {
        return { status: "unsupported", reason: NEEDS_NEWER }
      }
      const { change } = await backend.createChange({ tool: "set_skill_source_hosts", args: { hosts } })
      await this.#approveExactChange(backend, change, "set_skill_source_hosts", item => item.key === "skillSourceHosts")
      const next = await backend.listSkillSourceHosts()
      return { status: "ok", hosts: next.hosts, canManage: next.canManage === true }
    })
  }

  async listMcpServers(botId: string): Promise<McpListOutcome> {
    if (this.#registry.get(botId)?.kind !== "voxloom") return { status: "unsupported", reason: NOT_VOXLOOM }
    return await this.#registry.call(botId, async (backend): Promise<McpListOutcome> => {
      const meta = await backend.meta()
      if (!supportsMcpManagement(meta) || backend.listMcpServers === undefined) {
        return { status: "unsupported", reason: NEEDS_NEWER }
      }
      const listed = await backend.listMcpServers()
      return {
        status: "ok",
        allowStdio: listed.allowStdio === true,
        servers: (Array.isArray(listed.servers) ? listed.servers : []).map(projectMcpServer),
      }
    })
  }

  async testMcpServer(botId: string, serverId: string): Promise<McpTestOutcome> {
    assertVoxloom(this.#registry, botId)
    return await this.#registry.call(botId, async (backend): Promise<McpTestOutcome> => {
      const meta = await backend.meta()
      if (!supportsMcpManagement(meta) || backend.testMcpServer === undefined) {
        throw new AgentApiError("unsupported", NEEDS_NEWER, 0)
      }
      const result = await backend.testMcpServer(serverId)
      return {
        serverId: String(result.serverId),
        label: String(result.label),
        readOnly: result.readOnly !== false,
        tools: (Array.isArray(result.tools) ? result.tools : []).map(tool => ({
          name: String(tool.name),
          level: String(tool.level),
          levelSource: String(tool.levelSource),
          description: String(tool.description ?? ""),
          ...(Array.isArray(tool.textArguments) ? { textArguments: tool.textArguments.map(String) } : {}),
        })),
      }
    })
  }

  async addMcpServer(input: McpAddInput): Promise<McpAddOutcome> {
    assertVoxloom(this.#registry, input.botId)
    const change = await this.#registry.call(input.botId, async (backend): Promise<ChangeInfo> => {
      const meta = await backend.meta()
      if (!supportsChanges(meta) || !supportsChangeFields(meta) || backend.createChange === undefined) {
        throw new AgentApiError("unsupported", NEEDS_NEWER, 0)
      }
      let tool: string
      let args: Record<string, unknown>
      if (input.transport === "stdio") {
        tool = "add_stdio_mcp_server"
        args = {
          serverId: input.serverId,
          label: input.label,
          command: input.command,
          ...(input.args && input.args.length > 0 ? { args: input.args } : {}),
          ...(input.cwd !== undefined && input.cwd !== "" ? { cwd: input.cwd } : {}),
          ...(input.env && Object.keys(input.env).length > 0 ? { env: input.env } : {}),
          ...(input.secretEnvNames && input.secretEnvNames.length > 0 ? { secretEnvNames: input.secretEnvNames } : {}),
          ...(input.secretFiles && input.secretFiles.length > 0 ? { secretFiles: input.secretFiles } : {}),
          readOnly: input.readOnly,
          ...(input.timeoutMs === undefined ? {} : { timeoutMs: input.timeoutMs }),
        }
      } else if (input.authKind === "none") {
        tool = "add_mcp_server"
        args = {
          serverId: input.serverId,
          label: input.label,
          url: input.url,
          readOnly: input.readOnly,
          ...(input.allowPrivate === undefined ? {} : { allowPrivate: input.allowPrivate }),
        }
      } else if (input.authKind === "bearer") {
        tool = "add_mcp_server_with_token"
        args = {
          serverId: input.serverId,
          label: input.label,
          url: input.url,
          readOnly: input.readOnly,
          ...(input.allowPrivate === undefined ? {} : { allowPrivate: input.allowPrivate }),
        }
      } else if (input.authKind === "headers") {
        tool = "add_mcp_server_with_headers"
        args = {
          serverId: input.serverId,
          label: input.label,
          url: input.url,
          ...(input.headers && Object.keys(input.headers).length > 0 ? { headers: input.headers } : {}),
          secretHeaderNames: input.secretHeaderNames,
          readOnly: input.readOnly,
          ...(input.allowPrivate === undefined ? {} : { allowPrivate: input.allowPrivate }),
          ...(input.timeoutMs === undefined ? {} : { timeoutMs: input.timeoutMs }),
        }
      } else if (input.authKind === "oauth") {
        tool = "add_oauth_mcp_server"
        args = {
          serverId: input.serverId,
          label: input.label,
          url: input.url,
          ...(input.clientId !== undefined && input.clientId !== "" ? { clientId: input.clientId } : {}),
          ...(input.scopes && input.scopes.length > 0 ? { scopes: input.scopes } : {}),
          ...(input.resource !== undefined && input.resource !== "" ? { resource: input.resource } : {}),
          ...(input.authorizationServer !== undefined && input.authorizationServer !== "" ? { authorizationServer: input.authorizationServer } : {}),
          readOnly: input.readOnly,
          ...(input.allowPrivate === undefined ? {} : { allowPrivate: input.allowPrivate }),
          ...(input.timeoutMs === undefined ? {} : { timeoutMs: input.timeoutMs }),
        }
      } else {
        throw new AgentApiError("invalid_request", "Unsupported MCP authentication kind.", 0)
      }
      return (await backend.createChange({ tool, args })).change
    })
    const view = toChangeView(change)
    if (change.state === "applied") return { status: "applied", change: view }
    if (Array.isArray(change.fields) && change.fields.length > 0) {
      const secure = this.#secure.open(input.botId, change, "other")
      return { status: "needs_secret", change: view, secure }
    }
    return { status: "pending", change: view }
  }

  async updateMcpServer(input: McpUpdateInput): Promise<McpUpdateOutcome> {
    assertVoxloom(this.#registry, input.botId)
    return await this.#registry.call(input.botId, async (backend): Promise<McpUpdateOutcome> => {
      const meta = await backend.meta()
      if (!supportsChanges(meta) || backend.createChange === undefined) {
        throw new AgentApiError("unsupported", NEEDS_NEWER, 0)
      }
      const args: Record<string, unknown> = {
        serverId: input.serverId,
        ...(input.label === undefined ? {} : { label: input.label }),
        ...(input.readOnly === undefined ? {} : { readOnly: input.readOnly }),
        ...(input.trusted === undefined ? {} : { trusted: input.trusted }),
        ...(input.allowPrivate === undefined ? {} : { allowPrivate: input.allowPrivate }),
        ...(input.timeoutMs === undefined ? {} : { timeoutMs: input.timeoutMs }),
      }
      const { change } = await backend.createChange({ tool: "update_mcp_server", args })
      return { status: change.state === "applied" ? "applied" : "pending", change: toChangeView(change) }
    })
  }

  async rotateMcpCredentials(botId: string, serverId: string): Promise<McpRotateCredentialsOutcome> {
    assertVoxloom(this.#registry, botId)
    const change = await this.#registry.call(botId, async (backend) => {
      const meta = await backend.meta()
      if (!supportsChanges(meta) || !supportsChangeFields(meta) || backend.createChange === undefined) {
        throw new AgentApiError("unsupported", NEEDS_NEWER, 0)
      }
      return (await backend.createChange({ tool: "rotate_mcp_server_credentials", args: { serverId } })).change
    })
    const opened = this.#secure.open(botId, change, "other")
    if (opened.status === "busy") return { status: "busy", changeId: change.changeId, message: opened.message }
    return { status: "opened", changeId: change.changeId }
  }

  async removeMcpServer(botId: string, serverId: string): Promise<void> {
    assertVoxloom(this.#registry, botId)
    await this.#registry.call(botId, async (backend) => {
      const meta = await backend.meta()
      if (!supportsChanges(meta) || backend.createChange === undefined || backend.decideChange === undefined) {
        throw new AgentApiError("unsupported", NEEDS_NEWER, 0)
      }
      const { change } = await backend.createChange({ tool: "remove_mcp_server", args: { serverId } })
      await this.#approveExactChange(backend, change, "remove_mcp_server", item => item.key === "mcpServer")
    })
  }

  async setMcpAgentMounts(botId: string, serverId: string, agentRefs: string[]): Promise<McpMountResult> {
    assertVoxloom(this.#registry, botId)
    const desired = new Set(agentRefs)
    return await this.#registry.call(botId, async (backend): Promise<McpMountResult> => {
      const meta = await backend.meta()
      if (!supportsChanges(meta) || backend.createChange === undefined || backend.decideChange === undefined) {
        throw new AgentApiError("unsupported", NEEDS_NEWER, 0)
      }
      const agents = await backend.agents()
      const ownedLocal = agents.filter(agent => agent.kind === "local" && agent.callable.update === true && Array.isArray(agent.mcpServers))
      const updated: string[] = []
      const failed: Array<{ ref: string; message: string }> = []
      for (const agent of ownedLocal) {
        const current = agent.mcpServers ?? []
        const has = current.includes(serverId)
        const want = desired.has(agent.ref)
        if (has === want) continue
        const next = want ? [...current, serverId] : current.filter(id => id !== serverId)
        try {
          const { change } = await backend.createChange({
            tool: "update_agent",
            args: { ref: agent.ref, expectedRevision: agent.revision, mcpServers: next },
          })
          if (change.state === "pending") {
            await this.#approveExactChange(backend, change, "update_agent", item => item.field === "mcpServers")
          } else if (change.state !== "applied") {
            throw new AgentApiError(change.failure?.code ?? "not_applied", `VoxLoom did not update ${agent.name} (state: ${change.state}).`, 0)
          }
          updated.push(agent.ref)
        } catch (error) {
          failed.push({ ref: agent.ref, message: error instanceof Error ? error.message : "Could not update Agent MCP mounts." })
        }
      }
      return { updated, failed }
    })
  }

  async #approveExactChange(
    backend: { decideChange?: (id: string, input: { decision: "approve" | "reject"; digest: string }) => Promise<ChangeInfo> },
    change: ChangeInfo,
    expectedTool: string,
    itemOk: (item: ChangeInfo["items"][number]) => boolean,
  ): Promise<void> {
    if (change.state === "applied" && change.tool === expectedTool) return
    if (change.state !== "pending" || change.tool !== expectedTool) {
      throw new AgentApiError(change.failure?.code ?? "not_applied", `VoxLoom did not apply ${expectedTool} (state: ${change.state}).`, 0)
    }
    const noFields = !Array.isArray(change.fields) || change.fields.length === 0
    const validItems = change.items.length > 0 && change.items.every(itemOk)
    if (!noFields || !validItems || backend.decideChange === undefined) {
      await backend.decideChange?.(change.changeId, { decision: "reject", digest: change.digest }).catch(() => undefined)
      throw new AgentApiError("proposal_changed", "VoxLoom proposed something other than the requested change, so nothing was applied.", 0)
    }
    const decided = await backend.decideChange(change.changeId, { decision: "approve", digest: change.digest })
    if (decided.state !== "applied") {
      const why = decided.outcome !== null && decided.outcome !== "" ? ` VoxLoom says: ${decided.outcome}` : ""
      throw new AgentApiError(decided.failure?.code ?? "not_applied", `VoxLoom did not apply the change (state: ${decided.state}).${why}`, 0)
    }
  }
}
