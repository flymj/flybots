// Personal memory as the page sees it: this Agent's own memories, the owner's cross-Agent person memories,
// and (collapsed) recent host tool-outcome records. Free of Node and DOM APIs (bundled into preload and renderer).
import type { AgentTarget } from "./ipc.ts"

export const PERSONAL_MEMORY_LIMITS = {
  text: 4_000,
  entries: 200,
} as const

export type PersonalMemoryScopeChoice = "agent" | "person"
export const PERSONAL_MEMORY_SCOPES: readonly PersonalMemoryScopeChoice[] = ["agent", "person"]
export type PersonalMemoryUse = "profile" | "retrieval"
export const PERSONAL_MEMORY_USES: readonly PersonalMemoryUse[] = ["profile", "retrieval"]

export interface PersonalMemoryItemView {
  candidateId: string
  shortCode: string
  title: string
  content: string
  kind: string
  tier: "confirmed" | "observation" | "legacy_auto" | null
  use: PersonalMemoryUse
  status: "active" | "pending" | "retired"
  origin: string
  createdAt: number
  expiresAt: number | null
  revision: number
  expired: boolean
}

export interface PersonalMemoryListView {
  supported: boolean
  agent: PersonalMemoryItemView[]
  person: PersonalMemoryItemView[]
  /** Pending entries (e.g. imported `.vxagent` observations or candidates awaiting owner confirmation). */
  pending?: PersonalMemoryItemView[]
  outcomes: PersonalMemoryItemView[]
}

export type PersonalMemoryDreamView =
  | { state: "started"; day: string; used: number; limit: number }
  | { state: "already_running" }
  | { state: "limit_reached"; used: number; limit: number }

export type PersonalMemoryRememberedView =
  | { kind: "entry"; candidateId: string; shortCode: string }
  | { kind: "setting"; key: "reply_language"; value: "zh" | "en" }

export interface PersonalMemoryMutationView {
  list: PersonalMemoryListView
  remembered?: PersonalMemoryRememberedView
}

export interface PersonalMemoryTarget {
  botId: string
  agent: AgentTarget
}

export const NO_PERSONAL_MEMORY = "This engine does not offer personal memory management yet. Update VoxLoom (voxloom update), then reopen."
export const NOT_VOXLOOM_PERSONAL_MEMORY = "Personal memory is only available with a VoxLoom engine."

export const EMPTY_PERSONAL_MEMORY: PersonalMemoryListView = { supported: false, agent: [], person: [], pending: [], outcomes: [] }

export function memoryTierLabel(item: Pick<PersonalMemoryItemView, "tier" | "status">): string {
  if (item.status === "pending") return "待确认"
  if (item.tier === "confirmed") return "已确认"
  if (item.tier === "observation" || item.tier === "legacy_auto") return "未确认观察"
  return "已记录"
}

export function memoryKindLabel(kind: string): string {
  switch (kind) {
    case "preference": return "偏好"
    case "decision": return "决定"
    case "convention": return "约定"
    case "solution": return "事实"
    case "suggestion": return "建议"
    case "issue": return "问题"
    case "outcome": return "工具结果"
    default: return kind
  }
}

export function canConfirmMemory(item: Pick<PersonalMemoryItemView, "status" | "tier" | "kind">): boolean {
  if (item.kind === "outcome") return false
  return item.status === "pending" || (item.status === "active" && (item.tier === "observation" || item.tier === "legacy_auto"))
}
