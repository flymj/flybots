import { useEffect, useState } from "react"
import type { AppStatus, BotView, SettingsView } from "../../shared/model.ts"
import { describeHostEnvironment } from "../state/host-env-view.ts"
import { shortcutNote } from "../state/status-text.ts"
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
  return (
    <div className="page">
      <h1>Settings</h1>
      {note !== null && <p className="note warn" role="alert">{note}</p>}
      {message !== null && <p className={`note ${message.tone === "warn" ? "warn" : ""}`} role={message.tone === "warn" ? "alert" : "status"}>{message.text}</p>}
      {view === null ? <p className="muted">Loading…</p> : (
        <>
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
            <p className="card-title">VoxLoom</p>
            <label>voxloom binary<input type="text" value={bin} placeholder="voxloom (looked up on PATH)" autoComplete="off" spellCheck={false} onChange={(event) => setBin(event.target.value)} /></label>
            <label>Data directory<input type="text" value={dataDir} placeholder="VoxLoom's default" autoComplete="off" spellCheck={false} onChange={(event) => setDataDir(event.target.value)} /></label>
            <p className="muted">A path or a command name; the data directory must be absolute. Changing the binary asks you to confirm in a system dialog. <strong>Applies after restart.</strong> The environment variables FLYBOTS_VOXLOOM_BIN and FLYBOTS_VOXLOOM_DATA_DIR are used when a field is empty.</p>
            <div className="choices">
              <button type="submit" className="primary" disabled={busy}>Save</button>
              {status?.consoleAvailable === true && <button type="button" className="quiet" onClick={() => { void window.flybots.openConsole(undefined, "operator") }}>Open Operator Console</button>}
            </div>
          </form>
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
        </>
      )}
    </div>
  )
}
