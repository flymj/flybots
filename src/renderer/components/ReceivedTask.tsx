import { useEffect, useState } from "react"
import { builtinAgentIcon } from "../../shared/agent-icons.ts"
import type { AgentExchangeView } from "../../shared/model.ts"
import { durationText } from "../../shared/process-summary.ts"
import { applyActivityPage, callSettled, noActivity, outcomeFacts, stepRows, type StepRow, type TurnActivity } from "../state/activity.ts"
import { AgentAvatar } from "./AgentAvatar.tsx"
import { Markdown } from "./Markdown.tsx"
import { Clamp, StepList } from "./Steps.tsx"

const POLL_MS = 2_000
const PAGES = 4

export const taskState = (state: string): { text: string; tone: "busy" | "ok" | "bad" | "wait" } =>
  state === "completed" ? { text: "已完成", tone: "ok" }
    : state === "failed" ? { text: "没做完", tone: "bad" }
    : state === "cancelled" ? { text: "已取消", tone: "bad" }
    : state === "input_required" ? { text: "在等对方回答", tone: "wait" }
    : { text: "正在做", tone: "busy" }

/** "3 步 · 改了 2 个文件 · 1 步出错 · 用时 40s": only what the steps really say. */
export function workSummary(rows: readonly StepRow[], durationMs: number | null): string {
  const work = rows.filter((row) => row.kind === "tool" || row.kind === "call").length
  const { asked, filesChanged, failed } = outcomeFacts(rows)
  return [
    work > 0 ? `${work} 步` : null,
    filesChanged > 0 ? `改了 ${filesChanged} 个文件` : null,
    asked.length > 0 ? `又找了 ${asked.slice(0, 3).join("、")}` : null,
    failed > 0 ? `${failed} 步出错` : null,
    durationMs !== null && durationMs >= 1000 ? `用时 ${durationText(durationMs)}` : null,
  ].filter((part) => part !== null).join(" · ")
}

/** Reads what the run did: once when it is over, and every two seconds while it works. */
function useSteps(botId: string | null, runId: string | null, settled: boolean): { activity: TurnActivity; failed: boolean } {
  const [activity, setActivity] = useState<TurnActivity>(noActivity)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (botId === null || runId === null) return
    let live = true, after = 0, timer: ReturnType<typeof setTimeout> | undefined
    setActivity(noActivity)
    const read = async (): Promise<void> => {
      let more = false
      try {
        for (let page = 0; page < PAGES; page += 1) {
          const r = await window.flybots.runActivity(botId, runId, after)
          if (!live) return
          if (!r.ok) { setFailed(true); return }
          after = r.value.nextAfter
          setActivity((known) => applyActivityPage(known, runId, r.value))
          more = r.value.hasMore
          if (!more) break
        }
      } catch { if (live) setFailed(true); return }
      if (!settled || more) timer = setTimeout(() => { void read() }, POLL_MS)
    }
    void read()
    return () => { live = false; clearTimeout(timer) }
  }, [botId, runId, settled])
  return { activity, failed }
}

/** A task another Agent gave this one: who asked for what, what this Agent did about it and what it answered. */
export function ReceivedTask({ task, botId }: { task: AgentExchangeView; botId: string | null }) {
  const [open, setOpen] = useState(false)
  const settled = callSettled(task.state)
  const { activity, failed } = useSteps(botId, task.childRunId, settled)
  const rows = task.childRunId === null ? [] : stepRows(activity, task.childRunId, { live: !settled })
  const state = taskState(task.state), from = task.peerName ?? "另一个 Agent"
  const summary = workSummary(rows, settled ? task.lastAt - task.firstAt : null)
  return (
    <section className="received-task" aria-label={`来自 ${from} 的任务：${state.text}`} data-call={task.id}>
      <p className="received-head"><AgentAvatar icon={builtinAgentIcon(undefined, task.peerRef)} /><b>{from}</b><span className="muted">交给我一个任务</span><span className={`received-state received-${state.tone}`}>{state.text}</span></p>
      <Clamp className="step-quote" text={task.request ?? ""} />
      {summary !== "" && rows.length === 0 && <p className="step-meta">{summary}</p>}
      {summary !== "" && rows.length > 0 && (
        <button type="button" className="steps-head" aria-expanded={open} onClick={() => setOpen(!open)}>
          <span className={`steps-caret ${open ? "open" : ""}`} aria-hidden="true">›</span><span className="steps-summary">过程：{summary}</span>
        </button>
      )}
      {open && <StepList rows={rows} />}
      {failed && summary === "" && <p className="step-meta">过程没有读出来。</p>}
      {task.question !== null && !settled && <><p className="step-meta">我反问了</p><Clamp className="step-quote" text={task.question} /></>}
      {task.result !== null && <><p className="step-meta">我的答复</p><div className="received-answer"><Markdown text={task.result} /></div></>}
      {settled && task.result === null && <p className="step-meta">{task.state === "completed" ? "做完了，没有留下文字答复。" : "没有给出答复。"}</p>}
    </section>
  )
}
