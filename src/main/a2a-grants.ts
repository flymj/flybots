// Grants of outside A2A callers. The page proposes; anything that opens more is confirmed in a native dialog, which names the caller and the
// tools from the engine's own records, so a page cannot open an Agent by itself.
import { AgentApiError, supportsA2aGrants, supportsA2aInvites, type A2aGrant, type AgentBackend } from "../../vendor/voxloom-agent-client/src/index.ts"
import { a2aGrantAdditions, type A2aGrantInputView, type A2aGrantSaveOutcome, type A2aGrantsOutcome, type A2aGrantView } from "../shared/a2a-grants.ts"
import type { AgentTarget } from "../shared/ipc.ts"
import type { BackendRegistry } from "./backends.ts"
import type { DesktopHooks } from "./desktop.ts"

const NEEDS_NEWER = "需要更新 VoxLoom 后才能设置外部调用权限。"
const MAX_NAMED_TOOLS = 20
const line = (value: unknown, max: number): string => typeof value === "string"
  ? value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ").replace(/\s+/gu, " ").trim().slice(0, max) : ""

const viewOf = (grant: A2aGrant): A2aGrantView => ({
  caller: grant.caller, full: grant.full === true,
  servers: grant.servers.map((server) => ({ serverId: server.serverId, changed: server.changed === true,
    tools: server.tools.map((tool) => ({ name: tool.name, ...(tool.only === undefined ? {} : { only: tool.only }) })) })),
})

export class A2aGrants {
  constructor(private readonly o: { registry: BackendRegistry; confirm?: DesktopHooks["confirmA2aGrant"] }) {}

  async #call<T>(botId: string, fn: (backend: AgentBackend) => Promise<T>): Promise<T> {
    if (this.o.registry.get(botId)?.kind !== "voxloom") throw new AgentApiError("unsupported", NEEDS_NEWER, 0)
    return await this.o.registry.call(botId, async (backend) => {
      if (!supportsA2aGrants(await backend.meta()) || backend.listA2aGrants === undefined || backend.setA2aGrant === undefined) {
        throw new AgentApiError("unsupported", NEEDS_NEWER, 0)
      }
      return await fn(backend)
    })
  }

  async list(botId: string, agent: AgentTarget): Promise<A2aGrantsOutcome> {
    try {
      return { status: "ok", grants: (await this.#call(botId, (backend) => backend.listA2aGrants!(agent))).map(viewOf) }
    } catch (error) {
      if (error instanceof AgentApiError && error.code === "unsupported") return { status: "unsupported", reason: error.message }
      throw error
    }
  }

  async set(botId: string, agent: AgentTarget, caller: string, grant: A2aGrantInputView): Promise<A2aGrantSaveOutcome> {
    const found = await this.#call(botId, async (backend) => {
      const current = (await backend.listA2aGrants!(agent)).map(viewOf).find((item) => item.caller === caller)
      const added = a2aGrantAdditions(current, grant)
      if (!added.full && added.servers.length === 0) return { added: null }
      return { added, caller: await this.#callerName(backend, caller), agent: await this.#agentName(backend, agent) }
    })
    if (found.added !== null) {
      const { added } = found
      if (this.o.confirm === undefined) throw new AgentApiError("unsupported", "这台电脑无法显示确认窗口，未保存。", 0)
      const tools = added.servers.flatMap((server) => server.tools.map((tool) => {
        const only = Object.entries(tool.only ?? {}).map(([name, values]) => `${line(name, 64)} 只能是 ${line(values.join("、"), 160)}`).join("；")
        return `• ${server.serverId} / ${line(tool.name, 80)}${only === "" ? "" : `（${only}）`}`
      }))
      const detail = [
        ...(added.full ? ["完整授权：对方能让这个 Agent 做你自己私聊时能做的事，包括在电脑上运行命令、读写文件（含记忆和聊天记录所在的文件），以及使用你的账号。只给你完全信任的人。"] : []),
        ...(tools.length === 0 ? [] : [`以下工具会直接执行，不再问你：\n${tools.slice(0, MAX_NAMED_TOOLS).join("\n")}${tools.length > MAX_NAMED_TOOLS ? `\n…以及另外 ${tools.length - MAX_NAMED_TOOLS} 个` : ""}`]),
        "随时可以收回，正在运行的任务也会立即失去权限。",
      ].join("\n\n")
      if (!(await this.o.confirm({ full: added.full, message: `允许${found.caller}通过「${found.agent}」${added.full ? "获得完整授权" : "使用这些工具"}？`, detail }))) return { saved: false }
    }
    return { saved: true, grants: (await this.#call(botId, (backend) => backend.setA2aGrant!(agent, caller, grant))).map(viewOf) }
  }

  async #agentName(backend: AgentBackend, agent: AgentTarget): Promise<string> {
    const found = (await backend.agents()).find((item) => item.ownerAccountId === agent.ownerAccountId && item.agentId === agent.agentId)
    return line(found?.name, 80) || agent.agentId
  }

  async #callerName(backend: AgentBackend, caller: string): Promise<string> {
    if (caller.startsWith("contact:")) {
      const contact = (await backend.listContacts?.())?.find((item) => `contact:${item.contactId}` === caller)
      if (contact === undefined) throw new AgentApiError("not_found", "找不到这位好友，请刷新后重试。", 404)
      return `好友「${line(contact.peer?.displayName, 80) || "未命名"}」`
    }
    const invites = supportsA2aInvites(await backend.meta()) ? await backend.listA2aInvites?.() : undefined
    const invite = invites?.find((item) => item.tokenId === caller)
    if (invite === undefined) throw new AgentApiError("not_found", "找不到这条邀请，请刷新后重试。", 404)
    return `「${line(invite.label, 64) || `未命名调用方（${caller.slice(0, 8)}）`}」`
  }
}
