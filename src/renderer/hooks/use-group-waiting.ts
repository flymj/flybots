// The effects of the turns waiting for the owner: read each waiting grant once (and again when its turn is decided), decide an approval or
// answer a question through the group-scoped calls. The state is in state/group-waiting.ts; the run id never reaches the page.
import { useCallback, useEffect, useReducer, useRef } from "react"
import type { ApprovalDecision } from "../../shared/model.ts"
import type { IpcError, Result } from "../../shared/model.ts"
import type { GroupWaitingView } from "../../shared/groups.ts"
import { dockRows, waitReducer, waitRef, type DockRow, type WaitEntries } from "../state/group-waiting.ts"
import type { WaitingTurn } from "../state/groups.ts"

export interface GroupWaitingApi {
  rows: DockRow[]
  /** Reads the wait again (the card appeared, or something changed). */
  load(wait: WaitingTurn): void
  /** `consoleOnly`: this VoxLoom refuses to take the approval from an app (`confirmation_required`). */
  decide(wait: WaitingTurn, approvalId: string, decision: ApprovalDecision): Promise<{ consoleOnly: boolean }>
  reply(wait: WaitingTurn, message: string): Promise<void>
}

export function useGroupWaiting(botId: string | null, groupId: string | null, waits: readonly WaitingTurn[]): GroupWaitingApi {
  const [entries, dispatch] = useReducer(waitReducer, {} as WaitEntries)
  const key = `${botId ?? ""}\0${groupId ?? ""}`
  const lastKey = useRef(key)
  const latest = useRef(entries)
  latest.current = entries
  const generation = useRef(0)

  const read = useCallback(async (wait: WaitingTurn): Promise<void> => {
    if (botId === null || groupId === null) return
    const mine = generation.current
    const result: Result<GroupWaitingView> = await window.flybots.getGroupWaiting(botId, groupId, waitRef(wait))
    if (mine !== generation.current) return
    if (result.ok) dispatch({ type: "view", grantSeq: wait.grantSeq, view: result.value })
    else dispatch({ type: "failed", grantSeq: wait.grantSeq, error: result.error })
  }, [botId, groupId])

  // Another group: forget everything (a grant number is only meaningful inside its group).
  useEffect(() => {
    if (lastKey.current !== key) { lastKey.current = key; generation.current += 1; dispatch({ type: "prune", grants: [] }) }
  }, [key])

  const grants = waits.map((wait) => wait.grantSeq).join(",")
  useEffect(() => {
    dispatch({ type: "prune", grants: waits.map((wait) => wait.grantSeq) })
    for (const wait of waits) if (latest.current[wait.grantSeq] === undefined) { dispatch({ type: "loading", grantSeq: wait.grantSeq }); void read(wait) }
  }, [grants, read])

  const decide = useCallback(async (wait: WaitingTurn, approvalId: string, decision: ApprovalDecision): Promise<{ consoleOnly: boolean }> => {
    const entry = latest.current[wait.grantSeq]
    const item = entry?.view?.approvals.find((candidate) => candidate.approvalId === approvalId)
    // The dock never offers "always allow" in a group; the call has no such decision either.
    if (botId === null || groupId === null || entry?.view === undefined || decision === "approve_always") return { consoleOnly: false }
    dispatch({ type: "busy", grantSeq: wait.grantSeq, busy: true })
    const result = await window.flybots.decideGroupWaiting(botId, groupId, waitRef(wait), { approvalId, expectedRevision: item?.revision ?? entry.view.revision, decision })
    if (result.ok) { dispatch({ type: "view", grantSeq: wait.grantSeq, view: result.value }); return { consoleOnly: false } }
    if (result.error.code === "confirmation_required") { dispatch({ type: "refused", grantSeq: wait.grantSeq, error: result.error }); return { consoleOnly: true } }
    // Out of date (another window decided, or the turn moved on): read what is true now, then say what the engine refused (a turn that is no longer waiting says so by itself).
    await read(wait)
    if (result.error.code !== "not_found") dispatch({ type: "refused", grantSeq: wait.grantSeq, error: result.error })
    return { consoleOnly: false }
  }, [botId, groupId, read])

  const reply = useCallback(async (wait: WaitingTurn, message: string): Promise<void> => {
    const entry = latest.current[wait.grantSeq]
    if (botId === null || groupId === null || entry?.view === undefined) return
    dispatch({ type: "busy", grantSeq: wait.grantSeq, busy: true })
    const result = await window.flybots.replyGroupWaiting(botId, groupId, waitRef(wait), { expectedRevision: entry.view.revision, message })
    if (result.ok) dispatch({ type: "view", grantSeq: wait.grantSeq, view: result.value })
    else { await read(wait); if (result.error.code !== "not_found") dispatch({ type: "refused", grantSeq: wait.grantSeq, error: result.error }) }
  }, [botId, groupId, read])

  return { rows: dockRows(waits, entries), load: (wait) => { void read(wait) }, decide, reply }
}

export type { IpcError }
