import { useEffect, useState } from "react"
import { engineReady, type AppStatus, type MergedAgentView, type Result } from "../../shared/model.ts"
import { SettingsGroup, SettingsRow } from "./SettingsKit.tsx"

type Plan = Result<{ agents: string[] }>
interface Props { status: AppStatus; busy: boolean; act(call: () => Promise<Result<unknown>>): Promise<boolean>; initial?: Plan | null }

const THIS_COMPUTER = "voxloom"

/** How it went for one Agent, in a line. */
export function mergedText(agent: MergedAgentView): string {
  const turns = agent.turns === 0 ? "没有新的对话要搬" : `搬了 ${agent.turns} 轮对话`
  return [`${agent.name}${agent.nameThere === undefined ? "" : `（在账号里叫“${agent.nameThere}”）`}：`, agent.problem ?? turns, agent.lost === undefined ? "" : `，${agent.lost} 轮没有搬成`].join("")
}

/** Brings this computer's own Agents into the account it is signed in to, with one button. */
export function AccountMergeSection({ status, busy, act, initial = null }: Props) {
  const [plan, setPlan] = useState<Plan | null>(initial)
  const merge = status.merge, running = merge?.state === "running"
  const ready = engineReady(status, THIS_COMPUTER) && engineReady(status, status.account?.botId ?? null)
  useEffect(() => {
    if (!ready || running) return
    let live = true
    void window.flybots.accountMergePlan().then((result) => { if (live) setPlan(result) })
    return () => { live = false }
  }, [ready, running, status.account?.botId])

  const names = plan?.ok === true ? plan.value.agents : []
  // The usual case on a new computer: there is nothing here to bring over, and nothing to say about it.
  if (merge === undefined && (plan === null || (plan.ok && names.length === 0))) return null
  const total = merge?.total ?? null, done = merge?.agents.length ?? 0
  const trouble = merge?.problem !== undefined || merge?.agents.some((agent) => agent.problem !== undefined || agent.lost !== undefined) === true
  const again = merge !== undefined || (status.mergedAgents?.length ?? 0) > 0
  return (
    <SettingsGroup title="把这台电脑的 Agent 并入账号" hint="会连同技能、记忆、对话和其中的文件一起搬到账号里。账号里已有的内容不会被改动，这台电脑上的原件也会保留。">
      <SettingsRow title={names.length === 0 ? "这台电脑上的 Agent" : `这台电脑上有 ${names.length} 个 Agent`}
        detail={[names.length === 0 ? "" : `${names.slice(0, 5).join("、")}${names.length > 5 ? " 等" : ""}`, again && !running && !trouble ? "之后又有新对话时，可以再点一次，只会搬新增的部分。" : ""].filter(Boolean).join("。")}
        control={<button type="button" className={again && !trouble ? "" : "primary"} disabled={busy || running || !ready || plan?.ok !== true || names.length === 0} onClick={() => void act(() => window.flybots.mergeIntoAccount())}>{running ? "正在合并…" : again ? "再合并一次" : "一键并入账号"}</button>} />
      {plan !== null && !plan.ok && !running && <p className="settings-note note warn" role="status">{plan.error.message}</p>}
      {running && <div role="status" className="merge-state">
        <progress aria-label="合并进度" {...(total === null ? {} : { value: done, max: Math.max(1, total) })} />
        <p>{total === null ? "正在准备…" : `正在搬第 ${Math.min(done + 1, total)} 个，共 ${total} 个${merge.current === undefined ? "" : `：${merge.current}`}。已搬 ${merge.turns} 轮对话。`}</p>
        <p className="muted">可以继续使用 Flybots。中途退出也没关系，之后再点一次会接着搬。</p>
      </div>}
      {merge?.state === "done" && <div role="status" className="merge-state">
        <p>{merge.problem ?? (trouble ? "有些内容没有搬完，再点一次会接着搬。" : merge.agents.length === 0 ? "这台电脑上没有需要并入的 Agent。" : `并好了：${merge.agents.length} 个 Agent，这次搬了 ${merge.turns} 轮对话。`)}</p>
        <ul>{merge.agents.map((agent, index) => <li key={index}>{mergedText(agent)}{agent.notes.length > 0 && <ul>{agent.notes.map((note) => <li key={note}>{note}</li>)}</ul>}</li>)}</ul>
      </div>}
      <p className="settings-note">不会搬的：模型密钥、工具的登录、知识库内容、工作目录里的文件、定时任务和群聊。</p>
    </SettingsGroup>
  )
}
