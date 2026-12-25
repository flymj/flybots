// What an outside A2A caller (an A2A key or a friend) may do with one of this person's Agents, beyond talking and looking things up.
import { CONTACT_ID } from "./contacts.ts"

/** The engine's own bounds (`A2A_TOOL_GRANT_LIMITS`). */
export const A2A_GRANT_LIMITS = { servers: 16, toolsPerServer: 64, argumentsPerTool: 8, valuesPerArgument: 64, valueChars: 256 } as const

/** `only` holds a text argument to fixed values: a call with another value is refused. */
export interface A2aGrantToolView { name: string; only?: Record<string, string[]> }
export interface A2aGrantInputView { full: boolean; servers: Array<{ serverId: string; tools: A2aGrantToolView[] }> }
export interface A2aGrantView extends A2aGrantInputView {
  caller: string
  /** `changed`: the server points elsewhere since it was granted, so its tools are refused until they are saved again. */
  servers: Array<{ serverId: string; changed: boolean; tools: A2aGrantToolView[] }>
}

export type A2aGrantsOutcome =
  | { status: "ok"; grants: A2aGrantView[] }
  | { status: "unsupported"; reason: string }
export type A2aGrantSaveOutcome = { saved: false } | { saved: true; grants: A2aGrantView[] }

const TOKEN_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u
/** An A2A key's id, or `contact:<contact id>`. */
export const isA2aCaller = (value: unknown): value is string => typeof value === "string" &&
  (value.startsWith("contact:") ? CONTACT_ID.test(value.slice("contact:".length)) : TOKEN_ID.test(value))

const sameOnly = (a: Record<string, string[]> = {}, b: Record<string, string[]> = {}): boolean => {
  const names = Object.keys(a)
  return names.length === Object.keys(b).length && names.every((name) => {
    const left = a[name]!, right = b[name]
    return right !== undefined && left.length === right.length && left.every((value) => right.includes(value))
  })
}

/** What `next` opens that `current` does not: only that needs the person's confirmation, taking back never does. */
export function a2aGrantAdditions(current: A2aGrantView | undefined, next: A2aGrantInputView): { full: boolean; servers: A2aGrantInputView["servers"] } {
  return {
    full: next.full && current?.full !== true,
    servers: next.servers.flatMap((server) => {
      const before = current?.servers.find((item) => item.serverId === server.serverId && !item.changed)
      const tools = server.tools.filter((tool) => {
        const had = before?.tools.find((item) => item.name === tool.name)
        return had === undefined || !sameOnly(had.only, tool.only)
      })
      return tools.length === 0 ? [] : [{ serverId: server.serverId, tools }]
    }),
  }
}
