import { useEffect, useState } from "react"
import type { Result, UpgradeBackupsView } from "../../shared/model.ts"
import { formatMegabytes } from "./UpdateBanner.tsx"

const when = (at: number): string => new Date(at).toLocaleString("zh-CN", { dateStyle: "long", timeStyle: "short" })

/** What was copied before upgrades, and the way back to it. */
export function UpgradeBackups() {
  const [view, setView] = useState<UpgradeBackupsView | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [message, setMessage] = useState<{ tone: "ok" | "warn"; text: string } | null>(null)
  useEffect(() => {
    let live = true
    void window.flybots.upgradeBackups().then((result) => {
      if (!live) return
      if (result.ok) setView(result.value); else setMessage({ tone: "warn", text: result.error.message })
    })
    return () => { live = false }
  }, [])

  async function act(id: string, call: () => Promise<Result<UpgradeBackupsView>>, done: string) {
    setBusy(id)
    setMessage(null)
    const result = await call()
    setBusy(null)
    if (result.ok) { setView(result.value); setMessage({ tone: "ok", text: done }) }
    else if (result.error.code !== "not_granted") setMessage({ tone: "warn", text: result.error.message })
  }

  const skipped = view?.skipped
  return <section className="settings-row" aria-label="升级备份">
    <h3>升级备份</h3>
    <p className="muted">换成新版本后第一次启动时，会先自动备份这台电脑上的 Agent、对话、记忆、模型密钥和定时任务。Agent 做过的文件不在备份里，升级和恢复都不会改动它们。</p>
    {skipped !== undefined && <p className="note warn">{when(skipped.at)}升级时磁盘空间不够，没有备份（需要 {(skipped.neededBytes / 1e9).toFixed(1)} GB）。</p>}
    {view?.backups.length === 0 && <p>还没有备份。</p>}
    {view !== null && view.backups.length > 0 && <ul className="backup-list">{view.backups.map(({ id, at, reason, bytes }) => <li key={id}>
      <span><strong>{when(at)}</strong><small className="muted">{reason === "restore" ? "恢复之前自动保存" : "升级之前自动保存"} · {formatMegabytes(bytes)}</small></span>
      <button type="button" disabled={busy !== null} aria-label={`恢复${when(at)}的备份`} onClick={() => void act(id, () => window.flybots.restoreUpgradeBackup(id), `已经恢复到${when(at)}的样子。恢复之前的内容也存成了备份。`)}>{busy === id ? "请稍等…" : "恢复…"}</button>
      <button type="button" disabled={busy !== null} aria-label={`删除${when(at)}的备份`} onClick={() => void act(id, () => window.flybots.deleteUpgradeBackup(id), "备份已删除。")}>删除…</button>
    </li>)}</ul>}
    {message !== null && <p className={`settings-feedback ${message.tone}`} role={message.tone === "warn" ? "alert" : "status"}>{message.text}</p>}
  </section>
}
