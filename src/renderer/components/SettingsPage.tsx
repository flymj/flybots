import { useEffect, useState, type ReactNode } from "react"
import type { AppStatus, BotView, ReleaseUpdateView, Result, SettingsView, StandingApprovalView, StandingListOutcome } from "../../shared/model.ts"
import { THEME_LABELS } from "../../shared/theme.ts"
import { AppearanceSection } from "./AppearanceSection.tsx"
import { formatMegabytes } from "./UpdateBanner.tsx"
import { UpgradeBackups } from "./UpgradeBackups.tsx"
import { describeHostEnvironment } from "../state/host-env-view.ts"
import type { SettingsTab } from "../state/navigation.ts"
import { shortcutNote } from "../state/status-text.ts"
import { dataDirWarning, describeEngine } from "../state/engine-view.ts"
import {
  readBuiltinImePreference,
  resolveBuiltinImeEnabled,
  writeBuiltinImePreference,
  type BuiltinImePreference,
} from "../ime/enabled-storage.ts"

const titles: Record<SettingsTab, string> = { general: "通用", input: "输入与快捷键", privacy: "隐私与授权", engine: "引擎与备份" }

/** The right column for the settings Flybots itself owns; `tab` comes from the menu on the left. Every page stays mounted, so a half-typed field survives a look at another one. */
export function SettingsPage({ status, tab, bot = null, update = null }: { status: AppStatus | null; tab: SettingsTab; bot?: BotView | null; update?: ReleaseUpdateView | null }) {
  const [view, setView] = useState<SettingsView | null>(null)
  const [shortcut, setShortcut] = useState("")
  const [bin, setBin] = useState("")
  const [dataDir, setDataDir] = useState("")
  const [dwsBin, setDwsBin] = useState("")
  const [message, setMessage] = useState<{ tone: "ok" | "warn"; text: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [imePreference, setImePreference] = useState<BuiltinImePreference>(() => readBuiltinImePreference())

  async function load() {
    setMessage(null)
    try {
      const result = await window.flybots.getSettings()
      if (!result.ok) { setMessage({ tone: "warn", text: result.error.message }); return }
      setView(result.value)
      setShortcut(result.value.shortcut.accelerator)
      setBin(result.value.voxloomBin ?? "")
      setDataDir(result.value.dataDir ?? "")
      setDwsBin(result.value.dwsBin ?? "")
    } catch { setMessage({ tone: "warn", text: "设置没有读取成功，请重试。" }) }
  }
  useEffect(() => { void load() }, [])

  async function save(patch: Parameters<typeof window.flybots.updateSettings>[0], done: string) {
    setBusy(true)
    setMessage(null)
    try {
      const result = await window.flybots.updateSettings(patch)
      if (!result.ok) { setMessage({ tone: "warn", text: result.error.message }); return }
      setView(result.value)
      if ("shortcut" in patch) setShortcut(result.value.shortcut.accelerator)
      if ("voxloomBin" in patch) setBin(result.value.voxloomBin ?? "")
      if ("dataDir" in patch) setDataDir(result.value.dataDir ?? "")
      if ("dwsBin" in patch) setDwsBin(result.value.dwsBin ?? "")
      setMessage({ tone: "ok", text: done })
    } catch { setMessage({ tone: "warn", text: "设置没有保存成功，请重试。" }) }
    finally { setBusy(false) }
  }

  // What one page reported says nothing about the next.
  useEffect(() => { setMessage((current) => view === null ? current : null) }, [tab])

  if (view === null) return <div className="settings-loading">
    {message ? <><p role="alert">{message.text}</p><button type="button" onClick={() => void load()}>重试</button></> : <p role="status">正在读取设置…</p>}
  </div>

  const note = shortcutNote(status)
  const hostEnv = describeHostEnvironment(bot)
  const engine = describeEngine(status, bot)
  const packaged = status?.sidecar.bundled !== undefined && status.sidecar.remote === undefined
  const dirWarning = dataDirWarning(dataDir, packaged)
  const updateBusy = update?.state === "checking" || update?.state === "downloading" || update?.state === "installing"
  const updatePct = update !== null && update.sizeBytes !== null && update.sizeBytes > 0
    ? Math.min(100, Math.round((update.downloadedBytes / update.sizeBytes) * 100))
    : null
  const sections: Record<SettingsTab, ReactNode> = {
    general: <>
      <section className="settings-row" aria-label="应用更新">
        <h3>应用更新</h3>
        <p className="muted">
          当前版本：{update ? `v${update.currentVersion}` : "—"}{update?.currentCommit ? ` (${update.currentCommit.slice(0, 7)})` : ""}
        </p>
        {update?.state === "available" && (
          <p>
            <strong>发现新版本 v{update.latestVersion}</strong>
            {update.message && ` · ${update.message}`}
            {update.sizeBytes !== null ? ` (${formatMegabytes(update.sizeBytes)})` : ""}
            {update.notes ? ` · ${update.notes}` : ""}
          </p>
        )}
        {update?.state === "current" && (
          <p className="muted">当前已是最新版本{update.latestVersion ? ` (v${update.latestVersion})` : ""}。</p>
        )}
        {update?.state === "checking" && <p className="muted">正在检查发布页更新…</p>}
        {update?.state === "downloading" && (
          <p>
            正在下载 v{update.latestVersion}
            {updatePct !== null ? ` ${updatePct}%` : ""}
            {update.sizeBytes !== null ? ` · ${formatMegabytes(update.downloadedBytes)} / ${formatMegabytes(update.sizeBytes)}` : ""}
          </p>
        )}
        {update?.state === "installing" && <p>{update.message ?? `正在校验并安装 v${update.latestVersion}…`}</p>}
        {update?.state === "downloaded" && <p>{update.message ?? `v${update.latestVersion} 已下载完成。`}</p>}
        {update?.state === "error" && update.message && <p className="note warn">{update.message}</p>}
        <div className="choices">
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
          <button type="button" className="quiet" disabled={busy} onClick={async () => {
            setMessage(null)
            try {
              const result = await window.flybots.openReleasePage()
              if (!result.ok) setMessage({ tone: "warn", text: result.error.message })
            } catch { setMessage({ tone: "warn", text: "无法打开发布页。" }) }
          }}>打开发布页</button>
        </div>
      </section>
      <AppearanceSection theme={view.theme} busy={busy} onChoose={theme => {
        void save({ theme }, theme === "system" ? "外观跟随系统。" : `已换成${THEME_LABELS[theme]}外观。`)
      }} />
      <section className="settings-row" aria-label="开机启动">
        <label className="settings-toggle">
          <span>登录电脑后自动启动 Flybots</span>
          <input type="checkbox" checked={view.launchAtLogin.enabled} disabled={busy || !view.launchAtLogin.supported}
            onChange={e => void save({ launchAtLogin: e.target.checked }, e.target.checked ? "登录后 Flybots 会在托盘里启动。" : "已关闭开机启动。")} />
        </label>
        {!view.launchAtLogin.supported && <p className="muted">{view.launchAtLogin.reason}</p>}
        {view.launchAtLogin.supported && view.launchAtLogin.note && <p className="note warn">{view.launchAtLogin.note}</p>}
      </section>
      <section className="settings-row" aria-label="群聊里的在线状态">
        <label className="settings-toggle">
          <span>在群聊里显示为离线</span>
          <input type="checkbox" checked={view.appearOffline} disabled={busy} onChange={e => void save({ appearOffline: e.target.checked }, e.target.checked ? "你在群聊里现在显示为离线。" : "群聊里的状态会跟随你的活动。")} />
        </label>
        <p className="muted">离线期间，在群里 @ 你的 Agent 不会得到回答。</p>
      </section>
    </>,
    input: <>
      <form className="settings-row" aria-label="快速提问快捷键" onSubmit={e => {
        e.preventDefault()
        void save({ shortcut: shortcut.trim() }, shortcut.trim() ? "快捷键已生效。" : "快捷键已关闭。")
      }}>
        <h3>快速提问快捷键</h3>
        <p className="muted">在任何应用里按下它，就能弹出一个小窗口向 Agent 提问。</p>
        <label className="settings-field"><span>快捷键</span><input type="text" value={shortcut} disabled={busy} placeholder={view.defaultShortcut}
          autoComplete="off" spellCheck={false} onChange={e => setShortcut(e.target.value)} /></label>
        <p className="muted">{view.shortcut.state === "registered" ? `正在使用 ${view.shortcut.accelerator}。` : "现在没有启用。"}留空并保存就是关闭。</p>
        <div className="choices"><button type="submit" className="primary" disabled={busy}>保存快捷键</button>
          <button type="button" disabled={busy} onClick={() => setShortcut(view.defaultShortcut)}>用默认的</button></div>
      </form>
      <section className="settings-row" aria-label="输入法">
        <h3>内置输入法</h3>
        <div className="settings-radio-group" role="radiogroup" aria-label="内置输入法">
          {(["auto", "on", "off"] as const).map(preference => <label key={preference}>
            <input type="radio" name="builtin-ime" checked={imePreference === preference} onChange={() => {
              writeBuiltinImePreference(preference); setImePreference(preference)
            }} />{preference === "auto" ? "自动" : preference === "on" ? "一直开启" : "关闭"}
          </label>)}
        </div>
        <p className="muted">拼音和五笔现在是{resolveBuiltinImeEnabled() ? "开启" : "关闭"}的。选“自动”时，在 macOS 上用系统输入法。</p>
        <p className="muted">拼音词库：rime-ice（GPL-3.0），来源 github.com/iDvel/rime-ice。</p>
        <details><summary>切换按键</summary><p>Ctrl+] 切换拼音和五笔，Shift 切换中文和英文。</p></details>
      </section>
    </>,
    engine: <>
      <section className="settings-row" aria-label="引擎">
        <h3>{engine.title}</h3>
        <p>{engine.summary}</p>
        {engine.warnings.map(line => <p className="note warn" key={line}>{line}</p>)}
        {(engine.lines.length > 0 || engine.features !== null) && <details><summary>引擎详情</summary>
          {engine.lines.map(line => <p className="muted" key={line}>{line}</p>)}
          {engine.features !== null && <ul className="engine-features">{engine.features.map(feature =>
            <li key={feature.label} className={feature.available ? undefined : "engine-feature-missing"}>
              <span aria-hidden="true">{feature.available ? "✓" : "–"}</span> {feature.label}{feature.available ? "" : "（不可用）"}
            </li>)}</ul>}
        </details>}
      </section>
      <UpgradeBackups />
      <details className="settings-row" aria-label="本机命令行工具"><summary>{hostEnv.title}</summary>
        <p>{hostEnv.summary}</p>
        {hostEnv.detail && <p className="muted">{hostEnv.detail}</p>}
        {hostEnv.tools.length > 0 && <ul className="host-tools">{hostEnv.tools.map(tool =>
          <li key={`${tool.id}:${tool.binary}`}><strong>{tool.cli}</strong> <code>{tool.binary}</code></li>)}</ul>}
      </details>
      <details className="settings-row"><summary>自定义路径</summary>
        <form aria-label="VoxLoom" onSubmit={e => {
          e.preventDefault()
          void save({ voxloomBin: bin.trim() || null, dataDir: dataDir.trim() || null, dwsBin: dwsBin.trim() || null }, "已保存。重启 Flybots 后生效。")
        }}>
          {packaged && <p className="muted">一般不用填。前两项留空时，用自带的引擎和它自己的数据目录。</p>}
          <label className="settings-field"><span>voxloom 程序</span><input type="text" value={bin} disabled={busy} placeholder={packaged ? "自带的 VoxLoom" : "PATH 里的 voxloom"}
            autoComplete="off" spellCheck={false} onChange={e => setBin(e.target.value)} /></label>
          <label className="settings-field"><span>数据目录</span><input type="text" value={dataDir} disabled={busy} placeholder={packaged ? "Flybots 自己的数据目录" : "VoxLoom 默认目录"}
            autoComplete="off" spellCheck={false} onChange={e => setDataDir(e.target.value)} /></label>
          <label className="settings-field"><span>dws 程序</span><input type="text" value={dwsBin} disabled={busy} placeholder="自动查找 PATH 里的 dws"
            autoComplete="off" spellCheck={false} onChange={e => setDwsBin(e.target.value)} /></label>
          {packaged && bin.trim() !== "" && <p className="note warn">换成别的程序后，Flybots 可能会连到电脑上已有的 VoxLoom。</p>}
          {dirWarning && <p className="note warn">{dirWarning}</p>}
          <p className="muted">数据目录和 dws 程序要填绝对路径，dws 可以是程序或带 #! 的可执行脚本。换程序时会再确认一次，重启后生效。留空时也会读取环境变量 FLYBOTS_VOXLOOM_BIN、FLYBOTS_VOXLOOM_DATA_DIR 和 FLYBOTS_DWS_BIN。</p>
          <button type="submit" className="primary" disabled={busy}>保存</button>
        </form>
      </details>
    </>,
    privacy: <>
      <section className="settings-row" aria-label="图片">
        <label className="settings-toggle">
          <span>发图片前去掉位置和相机信息</span>
          <input type="checkbox" checked={view.stripImageMetadata} disabled={busy} onChange={e => void save({ stripImageMetadata: e.target.checked }, e.target.checked ? "发图片前会去掉位置和相机信息。" : "图片会带着原有的位置和相机信息发送。")} />
        </label>
        <p className="muted">对发给 Agent 和群聊的 JPEG、PNG 图片生效。</p>
      </section>
      <section className="settings-row" aria-label="密钥保存"><h3>密钥保存</h3>
        <p className="muted">{view.keyStorage === "available" ? "连接 Agent 用的密钥由系统加密保存。" : "系统的安全存储不可用，这次运行中没法保存密钥。"}</p>
      </section>
      {bot?.kind === "voxloom" && <StandingApprovals key={bot.id} botId={bot.id} />}
    </>,
  }

  return <div className="app-settings">
    {(Object.keys(titles) as SettingsTab[]).map(name => <section key={name} aria-label={titles[name]} className="app-settings-panel" hidden={tab !== name}>
      <h1>{titles[name]}</h1>
      {note && name === "input" && <p className="note warn" role="alert">{note}</p>}
      {tab === name && message && <p className={`settings-feedback ${message.tone}`} role={message.tone === "warn" ? "alert" : "status"}>{message.text}</p>}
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
    <section className="settings-row" aria-label="自动批准">
      <h3>自动批准</h3>
      <p className="muted">这些操作 Agent 可以直接做，不再问你。收回后，下次会重新问。</p>
      {message !== null && <p className={`note ${message.tone === "warn" ? "warn" : ""}`} role={message.tone === "warn" ? "alert" : "status"}>{message.text}</p>}
      {state.status === "loading" && <p className="muted">正在读取…</p>}
      {state.status === "unsupported" && <p className="muted">{state.reason}</p>}
      {state.status === "failed" && <p className="note warn" role="alert">{state.message} <button className="quiet" onClick={() => { setState({ status: "loading" }); void window.flybots.listStandingApprovals(botId).then(apply) }}>重试</button></p>}
      {state.status === "ready" && (state.approvals.length === 0
        ? <p className="muted">还没有。批准低风险操作时，如果选了“以后同类自动批准”，就会列在这里。</p>
        : (
          <ul className="standing-list">
            {state.approvals.map((row) => (
              <li key={row.approvalId} className={row.revokedAt !== null ? "standing-revoked" : undefined}>
                <span className="standing-agent">{row.agentName ?? row.agentId}</span>
                <code>{row.toolClass}</code>
                <span className="standing-meta">{row.label}</span>
                <span className="standing-meta">{day(row.createdAt)} 批准</span>
                <span className="standing-meta">{row.revokedAt !== null ? `${day(row.revokedAt)} 已收回` : row.expiresAt === null ? "一直有效" : `有效到 ${day(row.expiresAt)}`}</span>
                <select aria-label={`${row.agentName ?? row.agentId} 的 ${row.toolClass} 有效期`} value="" disabled={busyId !== null || row.revokedAt !== null}
                  onChange={(event) => { const choice = TTL_CHOICES.find((c) => String(c.value) === event.target.value); if (choice !== undefined) void act(row.approvalId, () => window.flybots.setStandingApprovalTtl(botId, row.approvalId, choice.value), "有效期已更新。") }}>
                  <option value="" disabled>修改有效期…</option>
                  {TTL_CHOICES.map((choice) => <option key={String(choice.value)} value={String(choice.value)}>{choice.label}</option>)}
                </select>
                <button className="quiet" disabled={busyId !== null || row.revokedAt !== null} onClick={() => { void act(row.approvalId, () => window.flybots.revokeStandingApproval(botId, row.approvalId), "已收回。下次这类操作会重新问你。") }}>{busyId === row.approvalId ? "请稍等…" : row.revokedAt !== null ? "已收回" : "收回"}</button>
              </li>
            ))}
          </ul>
        ))}
    </section>
  )
}
