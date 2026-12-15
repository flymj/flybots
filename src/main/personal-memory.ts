// Personal memory inspection and editing in the main process: calls VoxLoom only through `@voxloom/agent-client`
// and projects every response through a strict whitelist before crossing IPC. Electron-free and injectable.
import { AgentApiError, type AgentBackend, type PersonalMemoryDreamResult, type PersonalMemoryEntry, type PersonalMemoryRemembered } from "../../vendor/voxloom-agent-client/src/index.ts"
import type { AgentTarget } from "../shared/ipc.ts"
import {
  EMPTY_PERSONAL_MEMORY, NO_PERSONAL_MEMORY, NOT_VOXLOOM_PERSONAL_MEMORY, PERSONAL_MEMORY_LIMITS,
  type PersonalMemoryDreamView, type PersonalMemoryItemView, type PersonalMemoryListView, type PersonalMemoryMutationView, type PersonalMemoryRememberedView, type PersonalMemoryScopeChoice, type PersonalMemoryUse,
} from "../shared/personal-memory.ts"
import type { BackendRegistry } from "./backends.ts"

export interface PersonalMemoryOptions {
  registry: Pick<BackendRegistry, "call" | "get" | "features">
}

const cleanText = (value: unknown, max: number): string =>
  typeof value === "string" ? value.slice(0, max) : ""

function projectEntry(raw: PersonalMemoryEntry): PersonalMemoryItemView | null {
  if (typeof raw?.candidateId !== "string" || raw.candidateId === "" || typeof raw.shortCode !== "string") return null
  const tier = raw.tier === "confirmed" || raw.tier === "observation" || raw.tier === "legacy_auto" ? raw.tier : null
  const use: PersonalMemoryUse = raw.use === "profile" ? "profile" : "retrieval"
  const status = raw.status === "pending" || raw.status === "retired" ? raw.status : "active"
  const content = cleanText(raw.content || raw.excerpt, PERSONAL_MEMORY_LIMITS.text)
  if (content.trim() === "") return null
  return {
    candidateId: raw.candidateId.slice(0, 128),
    shortCode: raw.shortCode.slice(0, 32),
    title: cleanText(raw.title, 120),
    content,
    kind: cleanText(raw.kind, 64) || "fact",
    tier,
    use,
    status,
    origin: cleanText(raw.origin, 64),
    createdAt: typeof raw.createdAt === "number" && Number.isFinite(raw.createdAt) ? raw.createdAt : 0,
    expiresAt: typeof raw.expiresAt === "number" && Number.isFinite(raw.expiresAt) ? raw.expiresAt : null,
    revision: typeof raw.revision === "number" && Number.isSafeInteger(raw.revision) && raw.revision >= 1 ? raw.revision : 1,
    expired: raw.expired === true,
  }
}

function sortEntries(items: PersonalMemoryItemView[]): PersonalMemoryItemView[] {
  return [...items].sort((a, b) => {
    const rank = (item: PersonalMemoryItemView): number => (item.tier === "confirmed" ? 0 : item.status === "pending" ? 1 : 2)
    return rank(a) - rank(b) || b.createdAt - a.createdAt || a.candidateId.localeCompare(b.candidateId)
  })
}

function projectRemembered(raw: PersonalMemoryRemembered): PersonalMemoryRememberedView {
  if (raw.kind === "setting") return { kind: "setting", key: "reply_language", value: raw.value === "en" ? "en" : "zh" }
  return { kind: "entry", candidateId: raw.candidateId.slice(0, 128), shortCode: raw.shortCode.slice(0, 32) }
}

function projectDream(raw: PersonalMemoryDreamResult): PersonalMemoryDreamView {
  if (raw.state === "already_running") return { state: "already_running" }
  if (raw.state === "limit_reached") {
    return {
      state: "limit_reached",
      used: typeof raw.used === "number" && Number.isSafeInteger(raw.used) && raw.used >= 0 ? raw.used : 0,
      limit: typeof raw.limit === "number" && Number.isSafeInteger(raw.limit) && raw.limit >= 1 ? raw.limit : 2,
    }
  }
  return {
    state: "started",
    day: cleanText(raw.day, 32),
    used: typeof raw.used === "number" && Number.isSafeInteger(raw.used) && raw.used >= 0 ? raw.used : 1,
    limit: typeof raw.limit === "number" && Number.isSafeInteger(raw.limit) && raw.limit >= 1 ? raw.limit : 2,
  }
}

export class PersonalMemoryService {
  readonly #o: PersonalMemoryOptions
  constructor(options: PersonalMemoryOptions) { this.#o = options }

  async #call<T>(botId: string, fn: (backend: AgentBackend) => Promise<T>): Promise<T> {
    if (this.#o.registry.get(botId)?.kind !== "voxloom") throw new AgentApiError("unsupported", NOT_VOXLOOM_PERSONAL_MEMORY, 0)
    if (!(await this.#o.registry.features(botId, { fresh: true })).personalMemory) throw new AgentApiError("unsupported", NO_PERSONAL_MEMORY, 0)
    return await this.#o.registry.call(botId, fn)
  }

  async list(botId: string, agent: AgentTarget): Promise<PersonalMemoryListView> {
    if (this.#o.registry.get(botId)?.kind !== "voxloom") return EMPTY_PERSONAL_MEMORY
    if (!(await this.#o.registry.features(botId, { fresh: true })).personalMemory) return EMPTY_PERSONAL_MEMORY
    const [activeRaw, pendingRaw] = await this.#o.registry.call(botId, async (backend) => {
      if (backend.listPersonalMemories === undefined) throw new AgentApiError("unsupported", NO_PERSONAL_MEMORY, 0)
      return await Promise.all([
        backend.listPersonalMemories(agent, { status: "active", limit: PERSONAL_MEMORY_LIMITS.entries }),
        backend.listPersonalMemories(agent, { status: "pending", limit: PERSONAL_MEMORY_LIMITS.entries }),
      ])
    })
    const activeAgent = (Array.isArray(activeRaw.agent) ? activeRaw.agent : []).slice(0, PERSONAL_MEMORY_LIMITS.entries)
      .map(projectEntry).filter((item): item is PersonalMemoryItemView => item !== null && item.status === "active")
    const activePerson = (Array.isArray(activeRaw.person) ? activeRaw.person : []).slice(0, PERSONAL_MEMORY_LIMITS.entries)
      .map(projectEntry).filter((item): item is PersonalMemoryItemView => item !== null && item.status === "active")
    const pendingAgent = (Array.isArray(pendingRaw.agent) ? pendingRaw.agent : []).slice(0, PERSONAL_MEMORY_LIMITS.entries)
      .map(projectEntry).filter((item): item is PersonalMemoryItemView => item !== null && item.status === "pending" && item.kind !== "outcome")
    const pendingPerson = (Array.isArray(pendingRaw.person) ? pendingRaw.person : []).slice(0, PERSONAL_MEMORY_LIMITS.entries)
      .map(projectEntry).filter((item): item is PersonalMemoryItemView => item !== null && item.status === "pending" && item.kind !== "outcome")
    const pending = sortEntries([...pendingAgent, ...pendingPerson])
    const person = sortEntries(activePerson.filter((item) => item.kind !== "outcome"))
    return {
      supported: true,
      agent: sortEntries(activeAgent.filter((item) => item.kind !== "outcome")),
      person,
      pending,
      outcomes: activeAgent.filter((item) => item.kind === "outcome").sort((a, b) => b.createdAt - a.createdAt),
    }
  }

  async remember(botId: string, agent: AgentTarget, input: { text: string; scope: PersonalMemoryScopeChoice }): Promise<PersonalMemoryMutationView> {
    const raw = await this.#call(botId, (backend) => {
      if (backend.rememberPersonalMemory === undefined) throw new AgentApiError("unsupported", NO_PERSONAL_MEMORY, 0)
      return backend.rememberPersonalMemory(agent, { text: input.text, scope: input.scope })
    })
    return { list: await this.list(botId, agent), remembered: projectRemembered(raw) }
  }

  async edit(botId: string, agent: AgentTarget, input: { candidateId: string; content: string; expectedRevision: number }): Promise<PersonalMemoryMutationView> {
    await this.#call(botId, (backend) => {
      if (backend.editPersonalMemory === undefined) throw new AgentApiError("unsupported", NO_PERSONAL_MEMORY, 0)
      return backend.editPersonalMemory(agent, input.candidateId, { content: input.content, expectedRevision: input.expectedRevision })
    })
    return { list: await this.list(botId, agent) }
  }

  async confirm(botId: string, agent: AgentTarget, input: { candidateId: string; expectedRevision: number; use?: PersonalMemoryUse }): Promise<PersonalMemoryMutationView> {
    await this.#call(botId, (backend) => {
      if (backend.confirmPersonalMemory === undefined) throw new AgentApiError("unsupported", NO_PERSONAL_MEMORY, 0)
      return backend.confirmPersonalMemory(agent, input.candidateId, { expectedRevision: input.expectedRevision, ...(input.use === undefined ? {} : { use: input.use }) })
    })
    return { list: await this.list(botId, agent) }
  }

  async forget(botId: string, agent: AgentTarget, input: { candidateId: string; expectedRevision: number }): Promise<PersonalMemoryMutationView> {
    await this.#call(botId, (backend) => {
      if (backend.forgetPersonalMemory === undefined) throw new AgentApiError("unsupported", NO_PERSONAL_MEMORY, 0)
      return backend.forgetPersonalMemory(agent, input.candidateId, { expectedRevision: input.expectedRevision })
    })
    return { list: await this.list(botId, agent) }
  }

  async dream(botId: string, agent: AgentTarget): Promise<PersonalMemoryDreamView> {
    const raw = await this.#call(botId, (backend) => {
      if (backend.dreamPersonalMemory === undefined) throw new AgentApiError("unsupported", NO_PERSONAL_MEMORY, 0)
      return backend.dreamPersonalMemory(agent)
    })
    return projectDream(raw)
  }
}
