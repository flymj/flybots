import { useState } from "react"
import { awayNotice } from "../../shared/account-away.ts"
import type { AppStatus, Result } from "../../shared/model.ts"
import { SettingsGroup, SettingsRow, SettingsSwitch } from "./SettingsKit.tsx"

const time = (at: number): string => new Date(at).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })

interface BannerProps {
  status: AppStatus | null
  selected: { botId: string | null; agentId: string | null }
  /** Opens an Agent of this computer or of the account, by its id there. */
  onOpen(where: "here" | "account", agentId: string): void
  onChanged(): Promise<void>
}

/** Over the chat: the account's server cannot be reached and what goes on here meanwhile, or it is back and what was said here can go there. */
export function AccountAwayBanner({ status, selected, onOpen, onChanged }: BannerProps) {
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const notice = awayNotice(status, selected)
  if (notice === null) return null
  const bringBack = async (): Promise<void> => {
    setBusy(true); setProblem(null)
    // Where the reader is in the end: the same Agent, in the account.
    const twin = selected.botId === "voxloom" ? status?.accountBackup?.copies.find((copy) => copy.here === selected.agentId)?.there : undefined
    const result = await window.flybots.bringBackFromAway()
    setBusy(false)
    if (!result.ok) setProblem(result.error.message)
    await onChanged()
    if (result.ok && twin !== undefined) onOpen("account", twin)
  }
  return (
    <div role="status" className="update-banner" data-account-away={notice.kind}>
      <div className="update-banner-body">
        {notice.kind === "lost" && <>
          <strong>{notice.signedOut ? `${notice.server} 上的登录已失效` : `连不上 ${notice.server}`}</strong>
          <span>{notice.signedOut ? "，请在“设置 → 我的电脑”里重新登录。" : "，正在自动重试。"}{notice.here !== undefined
            ? `这台电脑上有这个 Agent 的备份${notice.at === undefined ? "" : `（${time(notice.at)}）`}，可以先用它接着聊。`
            : notice.any ? "左侧标着“本机备份”或“已并入账号”的 Agent 现在可以用。" : "账号的 Agent 还没有备份到这台电脑，现在只能用本机自己的 Agent。"}</span>
        </>}
        {notice.kind === "standing-in" && <><strong>连不上 {notice.server}</strong><span>，现在用的是这台电脑上的备份。连上后可以把这里的对话带回账号。</span></>}
        {notice.kind === "back" && <><strong>{notice.server} 又连上了</strong><span>。断线期间你在这台电脑上和 {notice.count} 个 Agent 聊过，这些对话还没有进账号。</span></>}
        {notice.kind === "return" && <><strong>{notice.server} 已连上</strong><span>。这里是本机备份，请回到账号里接着聊。</span></>}
        {problem !== null && <p role="alert">{problem}</p>}
      </div>
      <div className="update-banner-actions">
        {notice.kind === "lost" && notice.here !== undefined && <button type="button" className="primary" onClick={() => onOpen("here", notice.here!)}>用本机继续</button>}
        {notice.kind === "back" && <button type="button" className="primary" disabled={busy} onClick={() => void bringBack()}>{busy ? "正在带回…" : "带回账号"}</button>}
        {notice.kind === "return" && <button type="button" className="primary" onClick={() => onOpen("account", notice.there)}>回到账号</button>}
      </div>
    </div>
  )
}

interface SectionProps { status: AppStatus; busy: boolean; act(call: () => Promise<Result<unknown>>): Promise<boolean> }

/** Whether the account's Agents are kept on this computer too, and how fresh they are. */
export function AccountBackupSection({ status, busy, act }: SectionProps) {
  const backup = status.accountBackup
  if (backup === undefined) return null
  const count = backup.copies.length
  return (
    <SettingsGroup title="离线备份">
      <SettingsSwitch title="在这台电脑上保留账号的备份" detail="账号里的 Agent 会连同技能、记忆和对话自动备份到这台电脑。服务器连不上时，可以先用备份接着聊，连上后再把新的对话带回账号。能打开这台电脑的人也能看到这些内容。"
        checked={backup.on} disabled={busy} onChange={(on) => void act(() => window.flybots.setAccountBackup(on))} />
      {backup.on
        ? <SettingsRow title={<span role="status">{backup.running ? "正在备份…" : backup.at !== undefined ? `已备份 ${count} 个 Agent` : "还没有备份过"}</span>} detail={backup.running ? undefined : backup.at !== undefined ? `最近一次：${time(backup.at)}` : "连上账号后会自动开始。"}
          control={<button type="button" disabled={busy || backup.running} onClick={() => void act(() => window.flybots.backUpAccount())}>立即备份</button>} />
        : count > 0 && <p className="settings-note" role="status">之前备份的 {count} 个 Agent 还留在这台电脑上，不再更新。不需要时可以在会话列表里删除。</p>}
      {backup.problem !== undefined && <p className="settings-note note warn" role="alert">{backup.problem}</p>}
      {backup.on && <p className="settings-note">不会备份的：模型密钥、工具的登录、知识库内容、工作目录里的文件、定时任务和群聊。在账号里删掉的记忆，备份里可能还在。</p>}
    </SettingsGroup>
  )
}
