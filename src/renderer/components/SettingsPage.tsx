import { useEffect, useState, type ReactNode } from "react"
import type { AppStatus, BotView, ReleaseUpdateView, Result, SettingsView, StandingApprovalView, StandingListOutcome } from "../../shared/model.ts"
import { THEME_LABELS } from "../../shared/theme.ts"
import { AppearanceSection } from "./AppearanceSection.tsx"
import { formatMegabytes } from "./UpdateBanner.tsx"
import { SettingsGroup, SettingsRow, SettingsSwitch } from "./SettingsKit.tsx"
import { EngineSettings } from "./EngineSettings.tsx"
import { InputSettings } from "./InputSettings.tsx"
import type { SettingsTab } from "../state/navigation.ts"
import { shortcutNote } from "../state/status-text.ts"

/** Saves a part of the settings and says `done`; false when it was refused (the page says why). */
export type SaveSettings = (patch: Parameters<typeof window.flybots.updateSettings>[0], done: string) => Promise<boolean>

const titles: Record<SettingsTab, string> = { general: "通用", input: "输入与快捷键", engine: "引擎与备份" }

/** The right column for the settings Flybots itself owns; `tab` comes from the menu on the left. Every page stays mounted, so a half-typed field survives a look at another one. */
export function SettingsPage({ status, tab, bot = null, update = null }: { status: AppStatus | null; tab: SettingsTab; bot?: BotView | null; update?: ReleaseUpdateView | null }) {
  const [view, setView] = useState<SettingsView | null>(null)
  const [message, setMessage] = useState<{ tone: "ok" | "warn"; text: string } | null>(null)
  const [busy, setBusy] = useState(false)

  async function load() {
    setMessage(null)
    try {
      const result = await window.flybots.getSettings()
      if (!result.ok) { setMessage({ tone: "warn", text: result.error.message }); return }
      setView(result.value)
    } catch { setMessage({ tone: "warn", text: "设置没有读取成功，请重试。" }) }
  }
  useEffect(() => { void load() }, [])

  const save: SaveSettings = async (patch, done) => {
    setBusy(true)
    setMessage(null)
    try {
      const result = await window.flybots.updateSettings(patch)
      if (!result.ok) { setMessage({ tone: "warn", text: result.error.message }); return false }
      setView(result.value)
      setMessage({ tone: "ok", text: done })
      return true
    } catch { setMessage({ tone: "warn", text: "设置没有保存成功，请重试。" }); return false }
    finally { setBusy(false) }
  }

  // What one page reported says nothing about the next.
  useEffect(() => { setMessage((current) => view === null ? current : null) }, [tab])

  if (view === null) return <div className="settings-loading">
    {message ? <><p role="alert">{message.text}</p><button type="button" onClick={() => void load()}>重试</button></> : <p role="status">正在读取设置…</p>}
  </div>

  const note = shortcutNote(status)
  const updateBusy = update?.state === "checking" || update?.state === "downloading" || update?.state === "installing"
  const updatePct = update !== null && update.sizeBytes !== null && update.sizeBytes > 0
    ? Math.min(100, Math.round((update.downloadedBytes / update.sizeBytes) * 100))
    : null
  const sections: Record<SettingsTab, ReactNode> = {
    general: <>
      <AppearanceSection theme={view.theme} busy={busy} onChoose={theme => {
        void save({ theme }, theme === "system" ? "外观跟随系统。" : `已换成${THEME_LABELS[theme]}外观。`)
      }} />
      <SettingsGroup title="启动与更新">
        <SettingsSwitch title="登录电脑后自动启动 Flybots" checked={view.launchAtLogin.enabled} disabled={busy || !view.launchAtLogin.supported}
          {...(view.launchAtLogin.supported ? {} : { detail: view.launchAtLogin.reason })}
          onChange={enabled => void save({ launchAtLogin: enabled }, enabled ? "登录后 Flybots 会在托盘里启动。" : "已关闭开机启动。")}>
          {view.launchAtLogin.supported && view.launchAtLogin.note && <p className="note warn">{view.launchAtLogin.note}</p>}
        </SettingsSwitch>
        <section aria-label="应用更新">
          <SettingsRow title="应用更新" detail={`当前版本：${update ? `v${update.currentVersion}` : "—"}${update?.currentCommit ? `（${update.currentCommit.slice(0, 7)}）` : ""}${update?.state === "current" ? "，已是最新" : ""}`} control={<>
          <button type="button" disabled={busy || updateBusy} onClick={async () => {
            setMessage(null)
            try {
              const result = await window.flybots.checkReleaseUpdate()
              if (!result.ok) setMessage({ tone: "warn", text: result.error.message })
            } catch { setMessage({ tone: "warn", text: "检查更新失败，请稍后重试。" }) }
          }}>{update?.state === "checking" ? "检查中…" : "检查更新"}</button>
          {(update?.state === "available" || (update?.state === "downloaded" && update.canInstallInPlace) || (update?.state === "error" && update.latestVersion !== null)) && (
            <button type="button" className="primary" disabled={busy || updateBusy} onClick={async () => {
              setMessage(null)
              try {
                const result = await window.flybots.downloadReleaseUpdate()
                if (!result.ok) setMessage({ tone: "warn", text: result.error.message })
              } catch { setMessage({ tone: "warn", text: "下载更新失败，请稍后重试。" }) }
            }}>{update.state === "downloaded" ? "重启更新" : update.state === "error" ? "重试" : "下载更新"}</button>
          )}
          <button type="button" disabled={busy} onClick={async () => {
            setMessage(null)
            try {
              const result = await window.flybots.openReleasePage()
              if (!result.ok) setMessage({ tone: "warn", text: result.error.message })
            } catch { setMessage({ tone: "warn", text: "无法打开发布页。" }) }
          }}>打开发布页</button>
          </>}>
            {update?.state === "available" && (
              <p className="settings-note">
                <strong>发现新版本 v{update.latestVersion}</strong>
                {update.message && ` · ${update.message}`}
                {update.sizeBytes !== null ? ` (${formatMegabytes(update.sizeBytes)})` : ""}
                {update.notes ? ` · ${update.notes}` : ""}
              </p>
            )}
            {update?.state === "checking" && <p className="settings-note">正在检查发布页更新…</p>}
            {update?.state === "downloading" && (
              <p className="settings-note">
                正在下载 v{update.latestVersion}
                {updatePct !== null ? ` ${updatePct}%` : ""}
                {update.sizeBytes !== null ? ` · ${formatMegabytes(update.downloadedBytes)} / ${formatMegabytes(update.sizeBytes)}` : ""}
              </p>
            )}
            {update?.state === "installing" && <p className="settings-note">{update.message ?? `正在校验并安装 v${update.latestVersion}…`}</p>}
            {update?.state === "downloaded" && <p className="settings-note">{update.message ?? `v${update.latestVersion} 已下载完成。`}</p>}
            {update?.state === "error" && update.message && <p className="note warn">{update.message}</p>}
          </SettingsRow>
        </section>
      </SettingsGroup>
      <SettingsGroup title="隐私">
        <SettingsSwitch title="发图片前去掉位置和相机信息" detail="对发给 Agent 和群聊的 JPEG、PNG 图片生效。" checked={view.stripImageMetadata} disabled={busy}
          onChange={strip => void save({ stripImageMetadata: strip }, strip ? "发图片前会去掉位置和相机信息。" : "图片会带着原有的位置和相机信息发送。")} />
        <SettingsSwitch title="在群聊里显示为离线" detail="离线期间，在群里 @ 你的 Agent 不会得到回答。" checked={view.appearOffline} disabled={busy}
          onChange={offline => void save({ appearOffline: offline }, offline ? "你在群聊里现在显示为离线。" : "群聊里的状态会跟随你的活动。")} />
        <SettingsRow title="密钥保存" detail={view.keyStorage === "available" ? "连接 Agent 用的密钥由系统加密保存。" : "系统的安全存储不可用，这次运行中没法保存密钥。"} />
      </SettingsGroup>
      {bot?.kind === "voxloom" && <StandingApprovals key={bot.id} botId={bot.id} />}
    </>,
    input: <InputSettings view={view} busy={busy} save={save} />,
    engine: <EngineSettings status={status} bot={bot} view={view} busy={busy} save={save} />,
  }

  return <div className="app-settings">
    {(Object.keys(titles) as SettingsTab[]).map(name => <section key={name} aria-label={titles[name]} className="app-settings-panel" hidden={tab !== name}>
      <h1>{titles[name]}</h1>
      {note && name === "input" && <p className="settings-banner warn" role="alert">{note}</p>}
      {tab === name && message && <p className={`settings-banner ${message.tone}`} role={message.tone === "warn" ? "alert" : "status"}>{message.text}</p>}
      {sections[name]}
    </section>)}
  </div>
}

const TTL_CHOICES: Array<{ label: string; value: number | null }> = [
  { label: "一直有效，直到收回", value: null },
  { label: "1 天", value: 86_400 },
  { label: "7 天", value: 604_800 },
  { label: "30 天", value: 2_592_000 },
  { label: "1 年", value: 31_536_000 },
]

const day = (at: number): string => new Date(at).toLocaleString("zh-CN", { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })

/** Standing approvals (design D5): what is approved automatically, for which Agent and tool class, and the way out. */
function StandingApprovals({ botId }: { botId: string }) {
  const [state, setState] = useState<{ status: "loading" } | { status: "ready"; approvals: StandingApprovalView[] } | { status: "unsupported"; reason: string } | { status: "failed"; message: string }>({ status: "loading" })
  const [busyId, setBusyId] = useState<string | null>(null)
  const [message, setMessage] = useState<{ tone: "ok" | "warn"; text: string } | null>(null)

  const apply = (r: Result<StandingListOutcome>): void => {
    if (!r.ok) { setState({ status: "failed", message: r.error.message }); return }
    setState(r.value.status === "unsupported" ? { status: "unsupported", reason: r.value.reason } : { status: "ready", approvals: r.value.approvals })
  }
  useEffect(() => { void window.flybots.listStandingApprovals(botId).then(apply) }, [botId])

  const act = async (approvalId: string, work: () => Promise<Result<StandingListOutcome>>, done: string): Promise<void> => {
    setBusyId(approvalId); setMessage(null)
    const r = await work()
    setBusyId(null)
    apply(r)
    if (!r.ok) setMessage({ tone: "warn", text: r.error.message })
    else if (r.value.status === "ok") setMessage({ tone: "ok", text: done })
  }

  return (
    <SettingsGroup title="自动批准" hint="这些操作 Agent 可以直接做，不再问你。收回后，下次会重新问。">
      {message !== null && <p className={`settings-note note${message.tone === "warn" ? " warn" : ""}`} role={message.tone === "warn" ? "alert" : "status"}>{message.text}</p>}
      {state.status === "loading" && <p className="settings-note">正在读取…</p>}
      {state.status === "unsupported" && <p className="settings-note">{state.reason}</p>}
      {state.status === "failed" && <p className="settings-note note warn" role="alert">{state.message} <button className="quiet" onClick={() => { setState({ status: "loading" }); void window.flybots.listStandingApprovals(botId).then(apply) }}>重试</button></p>}
      {state.status === "ready" && state.approvals.length === 0 && <p className="settings-note">还没有。批准低风险操作时，如果选了“以后同类自动批准”，就会列在这里。</p>}
      {state.status === "ready" && state.approvals.map((row) => {
        const agent = row.agentName ?? row.agentId
        const revoked = row.revokedAt !== null
        return <SettingsRow key={row.approvalId} title={row.label}
          detail={`${agent} · ${day(row.createdAt)} 批准 · ${row.revokedAt !== null ? `${day(row.revokedAt)} 已收回` : row.expiresAt === null ? "一直有效" : `有效到 ${day(row.expiresAt)}`}`}
          control={revoked ? undefined : <>
            <select aria-label={`${agent} 的 ${row.toolClass} 有效期`} value="" disabled={busyId !== null}
              onChange={(event) => { const choice = TTL_CHOICES.find((c) => String(c.value) === event.target.value); if (choice !== undefined) void act(row.approvalId, () => window.flybots.setStandingApprovalTtl(botId, row.approvalId, choice.value), "有效期已更新。") }}>
              <option value="" disabled>修改有效期…</option>
              {TTL_CHOICES.map((choice) => <option key={String(choice.value)} value={String(choice.value)}>{choice.label}</option>)}
            </select>
            <button type="button" disabled={busyId !== null} onClick={() => { void act(row.approvalId, () => window.flybots.revokeStandingApproval(botId, row.approvalId), "已收回。下次这类操作会重新问你。") }}>{busyId === row.approvalId ? "请稍等…" : "收回"}</button>
          </>} />
      })}
    </SettingsGroup>
  )
}
