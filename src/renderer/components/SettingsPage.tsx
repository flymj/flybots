import { useEffect, useId, useState, type KeyboardEvent, type ReactNode } from "react"
import type { AppStatus, BotView, ReleaseUpdateView, Result, SettingsView, StandingApprovalView, StandingListOutcome } from "../../shared/model.ts"
import { THEME_LABELS } from "../../shared/theme.ts"
import { AppearanceSection } from "./AppearanceSection.tsx"
import { formatMegabytes } from "./UpdateBanner.tsx"
import { UpgradeBackups } from "./UpgradeBackups.tsx"
import { describeHostEnvironment } from "../state/host-env-view.ts"
import { shortcutNote } from "../state/status-text.ts"
import { dataDirWarning, describeEngine } from "../state/engine-view.ts"
import {
  readBuiltinImePreference,
  resolveBuiltinImeEnabled,
  writeBuiltinImePreference,
  type BuiltinImePreference,
} from "../ime/enabled-storage.ts"

const tabs = ["General", "Input", "Engine", "Access"] as const
type SettingsTab = typeof tabs[number]

export function SettingsPage({ status, bot = null, update = null }: { status: AppStatus | null; bot?: BotView | null; update?: ReleaseUpdateView | null }) {
  const id = useId()
  const [tab, setTab] = useState<SettingsTab>("General")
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
    } catch { setMessage({ tone: "warn", text: "Could not load settings. Try again." }) }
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
    } catch { setMessage({ tone: "warn", text: "Could not save this setting. Try again." }) }
    finally { setBusy(false) }
  }

  function navigateTabs(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let next: number
    switch (event.key) {
      case "ArrowRight": next = (index + 1) % tabs.length; break
      case "ArrowLeft": next = (index + tabs.length - 1) % tabs.length; break
      case "Home": next = 0; break
      case "End": next = tabs.length - 1; break
      default: return
    }
    event.preventDefault()
    setTab(tabs[next]!)
    event.currentTarget.parentElement?.querySelectorAll("button")[next]?.focus()
  }

  if (view === null) return <div className="settings-loading">
    {message ? <><p role="alert">{message.text}</p><button type="button" onClick={() => void load()}>Retry</button></> : <p role="status">Loading settings…</p>}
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
    General: <>
      <section className="settings-row" aria-label="Flybots updates">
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
        void save({ theme }, theme === "system" ? "Following system appearance." : `${THEME_LABELS[theme]} theme applied.`)
      }} />
      <section className="settings-row" aria-label="Launch at login">
        <label className="settings-toggle">
          <span>Start Flybots when I log in</span>
          <input type="checkbox" checked={view.launchAtLogin.enabled} disabled={busy || !view.launchAtLogin.supported}
            onChange={e => void save({ launchAtLogin: e.target.checked }, e.target.checked ? "Flybots will start in the tray at login." : "Launch at login turned off.")} />
        </label>
        {!view.launchAtLogin.supported && <p className="muted">{view.launchAtLogin.reason}</p>}
        {view.launchAtLogin.supported && view.launchAtLogin.note && <p className="note warn">{view.launchAtLogin.note}</p>}
      </section>
      <section className="settings-row" aria-label="Presence in groups">
        <label className="settings-toggle">
          <span>Appear offline in groups</span>
          <input type="checkbox" checked={view.appearOffline} disabled={busy} onChange={e => void save({ appearOffline: e.target.checked }, e.target.checked ? "You now appear offline in groups." : "Group presence follows your activity.")} />
        </label>
        <p className="muted">While offline, your Agents won't answer group mentions.</p>
      </section>
    </>,
    Input: <>
      <form className="settings-row" aria-label="Quick-ask shortcut" onSubmit={e => {
        e.preventDefault()
        void save({ shortcut: shortcut.trim() }, shortcut.trim() ? "The shortcut is active." : "The global shortcut is off.")
      }}>
        <h3>Quick-ask shortcut</h3>
        <label className="settings-field"><span>Shortcut</span><input type="text" value={shortcut} disabled={busy} placeholder={view.defaultShortcut}
          autoComplete="off" spellCheck={false} onChange={e => setShortcut(e.target.value)} /></label>
        <p className="muted">{view.shortcut.state === "registered" ? `Active: ${view.shortcut.accelerator}. ` : "Currently off. "}Leave blank to turn it off.</p>
        <div className="choices"><button type="submit" className="primary" disabled={busy}>Save shortcut</button>
          <button type="button" disabled={busy} onClick={() => setShortcut(view.defaultShortcut)}>Use the default</button></div>
      </form>
      <section className="settings-row" aria-label="Input method">
        <h3>Built-in input method</h3>
        <div className="settings-radio-group" role="radiogroup" aria-label="Built-in input method">
          {(["auto", "on", "off"] as const).map(preference => <label key={preference}>
            <input type="radio" name="builtin-ime" checked={imePreference === preference} onChange={() => {
              writeBuiltinImePreference(preference); setImePreference(preference)
            }} />{preference === "auto" ? "Automatic" : preference === "on" ? "Always on" : "Off"}
          </label>)}
        </div>
        <p className="muted">Pinyin / Wubi is {resolveBuiltinImeEnabled() ? "on" : "off"}. Automatic uses your system input method on macOS.</p>
        <p className="muted">Pinyin dictionary: rime-ice (GPL-3.0), source at github.com/iDvel/rime-ice.</p>
        <details><summary>Keyboard controls</summary><p>Ctrl+] switches between Pinyin and Wubi. Shift switches between Chinese and English.</p></details>
      </section>
    </>,
    Engine: <>
      <section className="settings-row" aria-label="Engine">
        <h3>{engine.title}</h3>
        <p>{engine.summary}</p>
        {engine.warnings.map(line => <p className="note warn" key={line}>{line}</p>)}
        {(engine.lines.length > 0 || engine.features !== null) && <details><summary>Engine details</summary>
          {engine.lines.map(line => <p className="muted" key={line}>{line}</p>)}
          {engine.features !== null && <ul className="engine-features">{engine.features.map(feature =>
            <li key={feature.label} className={feature.available ? undefined : "engine-feature-missing"}>
              <span aria-hidden="true">{feature.available ? "✓" : "–"}</span> {feature.label}{feature.available ? "" : " (unavailable)"}
            </li>)}</ul>}
        </details>}
      </section>
      <UpgradeBackups />
      <details className="settings-row" aria-label="Host environment"><summary>{hostEnv.title}</summary>
        <p>{hostEnv.summary}</p>
        {hostEnv.detail && <p className="muted">{hostEnv.detail}</p>}
        {hostEnv.tools.length > 0 && <ul className="host-tools">{hostEnv.tools.map(tool =>
          <li key={`${tool.id}:${tool.binary}`}><strong>{tool.cli}</strong> <code>{tool.binary}</code></li>)}</ul>}
      </details>
      <details className="settings-row"><summary>VoxLoom paths</summary>
        <form aria-label="VoxLoom" onSubmit={e => {
          e.preventDefault()
          void save({ voxloomBin: bin.trim() || null, dataDir: dataDir.trim() || null, dwsBin: dwsBin.trim() || null }, "Saved. Restart Flybots to use these paths.")
        }}>
          {packaged && <p className="muted">Leave VoxLoom fields empty to use the bundled engine and its own data directory.</p>}
          <label className="settings-field"><span>voxloom binary</span><input type="text" value={bin} disabled={busy} placeholder={packaged ? "Packaged VoxLoom" : "voxloom on PATH"}
            autoComplete="off" spellCheck={false} onChange={e => setBin(e.target.value)} /></label>
          <label className="settings-field"><span>Data directory</span><input type="text" value={dataDir} disabled={busy} placeholder={packaged ? "Flybots' own data directory" : "VoxLoom's default"}
            autoComplete="off" spellCheck={false} onChange={e => setDataDir(e.target.value)} /></label>
          <label className="settings-field"><span>DWS binary</span><input type="text" value={dwsBin} disabled={busy} placeholder="Auto-detect dws on PATH (binary or executable script)"
            autoComplete="off" spellCheck={false} onChange={e => setDwsBin(e.target.value)} /></label>
          {packaged && bin.trim() !== "" && <p className="note warn">A custom binary can attach Flybots to an existing VoxLoom installation.</p>}
          {dirWarning && <p className="note warn">{dirWarning}</p>}
          <p className="muted">Use absolute paths for Data directory and DWS binary (a native binary or executable #! script). A binary change asks for confirmation and takes effect after restart. Empty fields also respect FLYBOTS_VOXLOOM_BIN, FLYBOTS_VOXLOOM_DATA_DIR, and FLYBOTS_DWS_BIN.</p>
          <button type="submit" className="primary" disabled={busy}>Save</button>
        </form>
      </details>
    </>,
    Access: <>
      <section className="settings-row" aria-label="Pictures">
        <label className="settings-toggle">
          <span>Remove location and camera data from images</span>
          <input type="checkbox" checked={view.stripImageMetadata} disabled={busy} onChange={e => void save({ stripImageMetadata: e.target.checked }, e.target.checked ? "Image metadata removal is on." : "Images will be sent with their original metadata.")} />
        </label>
        <p className="muted">Applies to JPEG and PNG files shared with Agents and groups.</p>
      </section>
      <section className="settings-row" aria-label="Key storage"><h3>Bot keys</h3>
        <p className="muted">{view.keyStorage === "available" ? "Encrypted by your system." : "Secure storage is unavailable. Keys cannot be saved in this session."}</p>
      </section>
      {bot?.kind === "voxloom" && <StandingApprovals key={bot.id} botId={bot.id} />}
    </>,
  }

  return <div className="app-settings">
    <div className="app-settings-tabs" role="tablist" aria-label="Settings categories">
      {tabs.map((name, index) => <button key={name} type="button" role="tab" id={`${id}-tab-${name}`} aria-controls={`${id}-panel-${name}`}
        aria-selected={tab === name} tabIndex={tab === name ? 0 : -1} onClick={() => setTab(name)} onKeyDown={e => navigateTabs(e, index)}>{name}</button>)}
    </div>
    {tabs.map(name => <section key={name} id={`${id}-panel-${name}`} role="tabpanel" aria-labelledby={`${id}-tab-${name}`}
      className="app-settings-panel" tabIndex={0} hidden={tab !== name}>
      {tab === name && note && <p className="note warn" role="alert">{note}</p>}
      {tab === name && message && <p className={`settings-feedback ${message.tone}`} role={message.tone === "warn" ? "alert" : "status"}>{message.text}</p>}
      {sections[name]}
    </section>)}
  </div>
}

const TTL_CHOICES: Array<{ label: string; value: number | null }> = [
  { label: "No expiry (until revoked)", value: null },
  { label: "1 day from now", value: 86_400 },
  { label: "7 days from now", value: 604_800 },
  { label: "30 days from now", value: 2_592_000 },
  { label: "1 year from now", value: 31_536_000 },
]

const day = (at: number): string => new Date(at).toLocaleString([], { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })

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
    <section className="settings-row" aria-label="Standing approvals">
      <h3>Standing approvals</h3>
      <p className="muted">Actions each Agent can take automatically. Revoke an approval to ask again next time.</p>
      {message !== null && <p className={`note ${message.tone === "warn" ? "warn" : ""}`} role={message.tone === "warn" ? "alert" : "status"}>{message.text}</p>}
      {state.status === "loading" && <p className="muted">Loading…</p>}
      {state.status === "unsupported" && <p className="muted">{state.reason}</p>}
      {state.status === "failed" && <p className="note warn" role="alert">{state.message} <button className="quiet" onClick={() => { setState({ status: "loading" }); void window.flybots.listStandingApprovals(botId).then(apply) }}>Retry</button></p>}
      {state.status === "ready" && (state.approvals.length === 0
        ? <p className="muted">None. When you approve a low-risk action, you can choose "Approve &amp; always allow this kind"; it then appears here.</p>
        : (
          <ul className="standing-list">
            {state.approvals.map((row) => (
              <li key={row.approvalId} className={row.revokedAt !== null ? "standing-revoked" : undefined}>
                <span className="standing-agent">{row.agentName ?? row.agentId}</span>
                <code>{row.toolClass}</code>
                <span className="standing-meta">{row.label}</span>
                <span className="standing-meta">granted {day(row.createdAt)}</span>
                <span className="standing-meta">{row.revokedAt !== null ? `revoked ${day(row.revokedAt)}` : row.expiresAt === null ? "no expiry" : `until ${day(row.expiresAt)}`}</span>
                <select aria-label={`Expiry for ${row.toolClass} of ${row.agentName ?? row.agentId}`} value="" disabled={busyId !== null || row.revokedAt !== null}
                  onChange={(event) => { const choice = TTL_CHOICES.find((c) => String(c.value) === event.target.value); if (choice !== undefined) void act(row.approvalId, () => window.flybots.setStandingApprovalTtl(botId, row.approvalId, choice.value), "Expiry updated.") }}>
                  <option value="" disabled>Change expiry…</option>
                  {TTL_CHOICES.map((choice) => <option key={String(choice.value)} value={String(choice.value)}>{choice.label}</option>)}
                </select>
                <button className="quiet" disabled={busyId !== null || row.revokedAt !== null} onClick={() => { void act(row.approvalId, () => window.flybots.revokeStandingApproval(botId, row.approvalId), "Revoked. The Agent will ask again for this kind.") }}>{busyId === row.approvalId ? "Working…" : row.revokedAt !== null ? "Revoked" : "Revoke"}</button>
              </li>
            ))}
          </ul>
        ))}
    </section>
  )
}
