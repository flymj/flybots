import { useEffect, useState } from "react"
import type { AppStatus, BotView, Result, SettingsView, StandingApprovalView, StandingListOutcome } from "../../shared/model.ts"
import { THEME_LABELS } from "../../shared/theme.ts"
import { AppearanceSection } from "./AppearanceSection.tsx"
import { describeHostEnvironment } from "../state/host-env-view.ts"
import { shortcutNote } from "../state/status-text.ts"
import { dataDirWarning, describeEngine } from "../state/engine-view.ts"
import {
  readBuiltinImePreference,
  resolveBuiltinImeEnabled,
  writeBuiltinImePreference,
  type BuiltinImePreference,
} from "../ime/enabled-storage.ts"

export function SettingsPage({ status, bot = null }: { status: AppStatus | null; bot?: BotView | null }) {
  const [view, setView] = useState<SettingsView | null>(null)
  const [shortcut, setShortcut] = useState("")
  const [bin, setBin] = useState("")
  const [dataDir, setDataDir] = useState("")
  const [message, setMessage] = useState<{ tone: "ok" | "warn"; text: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [imePreference, setImePreference] = useState<BuiltinImePreference>(() => readBuiltinImePreference())

  const load = (value: SettingsView): void => { setView(value); setShortcut(value.shortcut.accelerator); setBin(value.voxloomBin ?? ""); setDataDir(value.dataDir ?? "") }
  useEffect(() => { void window.flybots.getSettings().then((r) => { if (r.ok) load(r.value); else setMessage({ tone: "warn", text: r.error.message }) }) }, [])

  const save = async (patch: Parameters<typeof window.flybots.updateSettings>[0], done: string): Promise<void> => {
    setBusy(true); setMessage(null)
    const r = await window.flybots.updateSettings(patch)
    setBusy(false)
    if (r.ok) { load(r.value); setMessage({ tone: "ok", text: done }) } else setMessage({ tone: "warn", text: r.error.message })
  }

  const note = shortcutNote(status)
  const hostEnv = describeHostEnvironment(bot)
  const engine = describeEngine(status, bot)
  const packaged = status?.sidecar.bundled !== undefined && status.sidecar.remote === undefined
  const dirWarning = dataDirWarning(dataDir, packaged)
  return (
    <div className="page">
      <h1>Settings</h1>
      {note !== null && <p className="note warn" role="alert">{note}</p>}
      {message !== null && <p className={`note ${message.tone === "warn" ? "warn" : ""}`} role={message.tone === "warn" ? "alert" : "status"}>{message.text}</p>}
      {view === null ? <p className="muted">Loading…</p> : (
        <>
          <section className="card form" aria-label="Engine">
            <p className="card-title">{engine.title}</p>
            <p className="muted">{engine.summary}</p>
            {engine.lines.map((line) => <p className="muted" key={line}>{line}</p>)}
            {engine.warnings.map((line) => <p className="note warn" key={line}>{line}</p>)}
            {engine.features !== null && (
              <ul className="engine-features">
                {engine.features.map((feature) => <li key={feature.label} className={feature.available ? undefined : "engine-feature-missing"}><span aria-hidden="true">{feature.available ? "✓" : "–"}</span> {feature.label}{feature.available ? "" : " (not available on this engine)"}</li>)}
              </ul>
            )}
          </section>
          <section className="card form" aria-label="Host environment">
            <p className="card-title">{hostEnv.title}</p>
            <p className="muted">{hostEnv.summary}</p>
            {hostEnv.detail !== undefined && <p className="muted">{hostEnv.detail}</p>}
            {hostEnv.tools.length > 0 && (
              <ul className="host-tools">
                {hostEnv.tools.map((tool) => (
                  <li key={`${tool.id}:${tool.binary}`}>
                    <strong>{tool.cli}</strong> <code>{tool.binary}</code>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <form className="card form" onSubmit={(event) => { event.preventDefault(); void save({ shortcut: shortcut.trim() }, shortcut.trim() === "" ? "The global shortcut is off." : "The shortcut is active.") }} aria-label="Quick-ask shortcut">
            <p className="card-title">Quick-ask shortcut</p>
            <label>Shortcut<input type="text" value={shortcut} placeholder={view.defaultShortcut} autoComplete="off" spellCheck={false} onChange={(event) => setShortcut(event.target.value)} /></label>
            <p className="muted">Modifiers and a key joined by +, for example {view.defaultShortcut}. Leave it empty to turn the global shortcut off. Applies immediately; if another application owns it, you are told here and in the status line.</p>
            <p className="muted">Now: {view.shortcut.state === "registered" ? `${view.shortcut.accelerator} is active.` : view.shortcut.state === "failed" ? `${view.shortcut.accelerator} is not active.` : "off."}</p>
            <div className="choices"><button type="submit" className="primary" disabled={busy}>Save shortcut</button><button type="button" disabled={busy} onClick={() => setShortcut(view.defaultShortcut)}>Use the default</button></div>
          </form>
          <form className="card form" onSubmit={(event) => { event.preventDefault(); void save({ voxloomBin: bin.trim() === "" ? null : bin.trim(), dataDir: dataDir.trim() === "" ? null : dataDir.trim() }, "Saved. This applies after you restart Flybots.") }} aria-label="VoxLoom">
            <p className="card-title">VoxLoom (advanced)</p>
            {packaged && <p className="muted">Leave both empty to run the VoxLoom packaged with Flybots on Flybots' own data directory: that is the tested combination. Another binary, or another VoxLoom's data directory, makes this app share state with that install.</p>}
            <label>voxloom binary<input type="text" value={bin} placeholder={packaged ? "The VoxLoom packaged with Flybots" : "voxloom (looked up on PATH)"} autoComplete="off" spellCheck={false} onChange={(event) => setBin(event.target.value)} /></label>
            <label>Data directory<input type="text" value={dataDir} placeholder={packaged ? "Flybots' own data directory" : "VoxLoom's default"} autoComplete="off" spellCheck={false} onChange={(event) => setDataDir(event.target.value)} /></label>
            {packaged && bin.trim() !== "" && <p className="note warn">With a binary set here, Flybots stops using its packaged VoxLoom and may attach to a VoxLoom that is already running.</p>}
            {dirWarning !== null && <p className="note warn">{dirWarning}</p>}
            <p className="muted">A path or a command name; the data directory must be absolute. Changing the binary asks you to confirm in a system dialog. <strong>Applies after restart.</strong> The environment variables FLYBOTS_VOXLOOM_BIN and FLYBOTS_VOXLOOM_DATA_DIR are used when a field is empty.</p>
            <div className="choices">
              <button type="submit" className="primary" disabled={busy}>Save</button>
            </div>
          </form>
          <AppearanceSection theme={view.theme} busy={busy} onChoose={(theme) => { void save({ theme }, theme === "system" ? "Flybots now follows your system's light or dark setting." : `Flybots now uses the ${THEME_LABELS[theme]} theme.`) }} />
          <section className="card form" aria-label="Launch at login">
            <p className="card-title">Launch at login</p>
            <label className="toggle">
              <input type="checkbox" checked={view.launchAtLogin.enabled} disabled={busy || !view.launchAtLogin.supported} onChange={(event) => { void save({ launchAtLogin: event.target.checked }, event.target.checked ? "Flybots will start in the tray when you log in." : "Flybots will not start at login.") }} />
              <span>Start Flybots when I log in</span>
            </label>
            {!view.launchAtLogin.supported && <p className="muted">{view.launchAtLogin.reason}</p>}
            {view.launchAtLogin.supported && view.launchAtLogin.note !== undefined && <p className="note warn">{view.launchAtLogin.note}</p>}
            {view.launchAtLogin.supported && <p className="muted">It starts hidden in the tray; the quick-ask shortcut works right away. This reflects the system's own setting, read just now.</p>}
          </section>
          <section className="card form" aria-label="Pictures">
            <p className="card-title">Pictures and files</p>
            <label className="toggle">
              <input type="checkbox" checked={view.stripImageMetadata} disabled={busy} onChange={(event) => { void save({ stripImageMetadata: event.target.checked }, event.target.checked ? "Location and camera data will be removed from pictures before they are sent." : "Pictures will be sent exactly as they are.") }} />
              <span>Remove location and camera data from images</span>
            </label>
            <p className="muted">Applies to JPEG and PNG pictures, sent in a group or to an Agent: where and with what a photo was taken (Exif, XMP, comments) is taken off, and the picture itself is not changed. GIF and WebP pictures, animated or not, and every other kind of file are sent as they are.</p>
          </section>
          <section className="card form" aria-label="Presence in groups">
            <p className="card-title">Groups with other people</p>
            <label className="toggle">
              <input type="checkbox" checked={view.appearOffline} disabled={busy} onChange={(event) => { void save({ appearOffline: event.target.checked }, event.target.checked ? "The people in your groups now see you as offline, and your Agents there do not answer." : "The people in your groups see you as online while you use Flybots.") }} />
              <span>Appear offline in groups</span>
            </label>
            <p className="muted">While Flybots runs, the people in your groups see you as online when you used it in the last five minutes, and as away otherwise; quit it and you show as offline within a minute and a half. With this on you always show as offline, and a mention of one of your Agents there ends at once with “owner is offline” instead of running on your model.</p>
          </section>
          <p className="muted">Keys of added bots: {view.keyStorage === "available" ? "stored encrypted by the system." : "this session has no secure storage, so keys cannot be saved."}</p>
          <section className="card form" aria-label="Input method">
            <p className="card-title">Input method</p>
            <p className="muted">Flybots ships Aerie's built-in pinyin/wubi input method, so Chinese can be typed where the system has no usable IME. It is on by default everywhere except macOS, which keeps its own system input method.</p>
            {(["auto", "on", "off"] as const).map((preference) => (
              <label key={preference} className="toggle">
                <input type="radio" name="builtin-ime" checked={imePreference === preference} onChange={() => { writeBuiltinImePreference(preference); setImePreference(preference) }} />
                <span>{preference === "auto" ? "Automatic (on everywhere except macOS)" : preference === "on" ? "Always on" : "Off"}</span>
              </label>
            ))}
            <p className="muted">Now: {resolveBuiltinImeEnabled() ? "on." : "off."} Ctrl+] switches the scheme (拼音/五笔), Shift switches 中/英. Applies immediately to both windows.</p>
          </section>
          {bot !== null && bot.kind === "voxloom" && <StandingApprovals botId={bot.id} />}
        </>
      )}
    </div>
  )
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
    <section className="card form" aria-label="Standing approvals">
      <p className="card-title">Standing approvals</p>
      <p className="muted">Kinds of action you chose to always allow, each for one Agent and one class of tool only. Revoke one here and the Agent asks again next time.</p>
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
