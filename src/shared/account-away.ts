// When the account's server cannot be reached: what the person sees, and which of this computer's Agents stand in for the account's. Pure.
import { statusFor, engineReady, type AppStatus } from "./model.ts"

/** The bot id of this computer's own VoxLoom. */
const THIS_COMPUTER = "voxloom"

/** Why the account cannot be used now; null while it can, and while a first connection is on its way. */
export function accountLost(status: AppStatus | null): { reason?: string; signedOut?: true } | null {
  const account = status?.account
  if (account === undefined) return null
  const link = statusFor(status, account.botId)?.sidecar
  if (status!.servers?.[account.botId]?.login === "not_logged_in") return { signedOut: true }
  return link?.state === "failed" || link?.state === "stopped" || (link?.state === "starting" && link.reason !== undefined) ? { ...(link.reason === undefined ? {} : { reason: link.reason }) } : null
}

/** Copies of the account's Agents that need not be shown: the account answers, and nothing was said to them that it does not know. */
export function hiddenCopies(status: AppStatus | null): ReadonlySet<string> {
  const backup = status?.accountBackup
  if (backup === undefined || !backup.on || !engineReady(status, status!.account?.botId ?? null)) return new Set()
  return new Set(backup.copies.filter((copy) => copy.copy && !backup.away.includes(copy.here)).map((copy) => copy.here))
}

/** Lists of Agents by bot without the hidden copies; the selected one stays, so that a chat does not vanish under its reader. */
export function withoutCopies<T extends { agents: { agentId: string; ref: string }[] }>(groups: Record<string, T>, hidden: ReadonlySet<string>, selectedRef: string | null = null): Record<string, T> {
  const own = groups[THIS_COMPUTER]
  if (own === undefined || !own.agents.some((agent) => hidden.has(agent.agentId) && agent.ref !== selectedRef)) return groups
  return { ...groups, [THIS_COMPUTER]: { ...own, agents: own.agents.filter((agent) => !hidden.has(agent.agentId) || agent.ref === selectedRef) } }
}

/** Unread Agents by bot, by ref: a copy of the account's Agent has no news of its own, because what arrives in it was said in the account. */
export function newsWithoutCopies(unread: Record<string, string[]>, status: AppStatus | null): Record<string, string[]> {
  const own = unread[THIS_COMPUTER], copies = status?.accountBackup?.copies.filter((copy) => copy.copy) ?? []
  return own === undefined || copies.length === 0 ? unread : { ...unread, [THIS_COMPUTER]: own.filter((ref) => !copies.some((copy) => ref.endsWith(`/${copy.here}`))) }
}

export type AwayNotice =
  /** `here`: the Agent on this computer that goes on for the selected one. `any`: some Agent has a copy. */
  | { kind: "lost"; server: string; signedOut: boolean; reason?: string; here?: string; any: boolean; at?: number }
  | { kind: "standing-in"; server: string }
  | { kind: "back"; server: string; count: number }
  | { kind: "return"; server: string; there: string }

export function awayNotice(status: AppStatus | null, selected: { botId: string | null; agentId: string | null }): AwayNotice | null {
  const account = status?.account
  if (account === undefined) return null
  const backup = status!.accountBackup, server = account.serverName, lost = accountLost(status)
  const copies = backup?.copies ?? [], local = selected.botId === THIS_COMPUTER ? copies.find((copy) => copy.here === selected.agentId) : undefined
  if (lost !== null) {
    if (local !== undefined) return { kind: "standing-in", server }
    if (selected.botId === THIS_COMPUTER && selected.agentId !== null) return null
    const here = selected.botId === account.botId ? copies.find((copy) => copy.there === selected.agentId)?.here : undefined
    return { kind: "lost", server, signedOut: lost.signedOut === true, ...(lost.reason === undefined ? {} : { reason: lost.reason }), ...(here === undefined ? {} : { here }), any: copies.length > 0, ...(backup?.at === undefined ? {} : { at: backup.at }) }
  }
  if (!engineReady(status, account.botId)) return null
  if (backup !== undefined && backup.away.length > 0) return { kind: "back", server, count: backup.away.length }
  return local?.copy === true && backup?.on === true ? { kind: "return", server, there: local.there } : null
}
