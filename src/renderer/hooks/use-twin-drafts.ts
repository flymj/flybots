import { useCallback, useEffect, useRef, useState } from "react"
import type { AccountHint } from "../../shared/ipc.ts"
import type { TwinActiveRunViewModel, TwinDraftViewModel } from "../../shared/model.ts"

export interface TwinDraftFeedback {
  message: string
  error?: boolean
}

export interface TwinDraftsController {
  drafts: TwinDraftViewModel[]
  active: TwinActiveRunViewModel[]
  loading: boolean
  supported: boolean
  error: string | null
  busyIds: ReadonlySet<string>
  feedbackById: Readonly<Record<string, TwinDraftFeedback>>
  refresh(): Promise<void>
  decide(draft: TwinDraftViewModel, decision: "approve" | "reject", editedText?: string): Promise<void>
  onHint(hint: AccountHint): void
}

const POLL_MS = 30_000
const ACTIVE_POLL_MS = 4_000

export function isTwinDraftPending(draft: TwinDraftViewModel, now: number): boolean {
  return draft.status === "awaiting_approval" && draft.expiresAt > now
}

export function useTwinDrafts({ botId, enabled }: { botId: string | null; enabled: boolean }): TwinDraftsController {
  const [drafts, setDrafts] = useState<TwinDraftViewModel[]>([])
  const [active, setActive] = useState<TwinActiveRunViewModel[]>([])
  const [loading, setLoading] = useState(false)
  const [supported, setSupported] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [busyIds, setBusyIds] = useState<ReadonlySet<string>>(new Set())
  const [feedbackById, setFeedbackById] = useState<Readonly<Record<string, TwinDraftFeedback>>>({})
  const seqRef = useRef(0)

  const refresh = useCallback(async () => {
    const req = ++seqRef.current
    if (!enabled || botId === null) {
      setDrafts([])
      setActive([])
      setError(null)
      setLoading(false)
      return
    }
    setLoading(true)
    const r = await window.flybots.listTwinDrafts(botId)
    if (req !== seqRef.current) return
    setLoading(false)
    if (!r.ok) {
      setError(r.error.message)
      return
    }
    if (r.value.status === "unsupported") {
      setSupported(false)
      setDrafts([])
      setActive([])
      setError(null)
      return
    }
    setSupported(true)
    setError(null)
    setDrafts(r.value.drafts)
    setActive(r.value.active ?? [])
  }, [botId, enabled])

  useEffect(() => {
    setDrafts([])
    setActive([])
    setFeedbackById({})
    setError(null)
    setSupported(true)
    if (!enabled || botId === null) return
    void refresh()
  }, [botId, enabled, refresh])

  useEffect(() => {
    if (!enabled || botId === null || !supported) return
    const timer = setInterval(() => { void refresh() }, active.length > 0 ? ACTIVE_POLL_MS : POLL_MS)
    return () => { clearInterval(timer) }
  }, [botId, enabled, supported, active.length, refresh])

  const decide = useCallback(async (draft: TwinDraftViewModel, decision: "approve" | "reject", editedText?: string) => {
    if (botId === null) return
    const trimmedEdit = editedText !== undefined && editedText !== draft.text ? editedText : undefined
    setBusyIds((prev) => new Set([...prev, draft.id]))
    setFeedbackById((prev) => {
      const next = { ...prev }
      delete next[draft.id]
      return next
    })
    try {
      const r = await window.flybots.decideTwinDraft({
        botId,
        draftId: draft.id,
        revision: draft.revision,
        digest: draft.digest,
        decision,
        ...(trimmedEdit === undefined ? {} : { text: trimmedEdit }),
      })
      if (!r.ok) {
        setFeedbackById((prev) => ({ ...prev, [draft.id]: { message: r.error.message, error: true } }))
        void refresh()
        return
      }
      const updated = r.value
      setDrafts((prev) => prev.map((row) => row.id === updated.id ? updated : row))
      const message = decision === "reject"
        ? "已拒绝，未发送到钉钉群。"
        : updated.status === "sent" || updated.status === "accepted"
          ? trimmedEdit !== undefined ? "已修改并发送到钉钉群。" : "已批准并发送到钉钉群。"
          : updated.status === "expired"
            ? "草稿已过期，未发送。"
            : updated.status === "cancelled"
              ? "草稿已失效（可能你已在群里回复或配置已变更），未发送。"
              : updated.status === "failed"
                ? "发送失败，请检查本机 dws 登录状态后重试。"
                : "已提交发送请求。"
      setFeedbackById((prev) => ({
        ...prev,
        [draft.id]: { message, error: updated.status === "failed" || updated.status === "expired" || updated.status === "cancelled" },
      }))
      void refresh()
    } finally {
      setBusyIds((prev) => {
        const next = new Set(prev)
        next.delete(draft.id)
        return next
      })
    }
  }, [botId, refresh])

  const onHint = useCallback((hint: AccountHint) => {
    if (!enabled || botId === null || hint.botId !== botId) return
    if (hint.kind === "twin_drafts" || hint.kind === "reset") {
      void refresh()
    }
  }, [botId, enabled, refresh])

  return { drafts, active, loading, supported, error, busyIds, feedbackById, refresh, decide, onHint }
}
