import { useEffect, useState } from "react"
import { enginesKey, statusFor, type AppStatus, type BotTestResult, type BotView, type IpcError, type SettingsView } from "../../shared/model.ts"
import { parseRemoteHost, REMOTE_HOST_HINT } from "../../shared/remote-host.ts"
import { checkBotForm, describeCapabilities, describeTest } from "../state/bot-form.ts"
import { describeStatus, shortcutNote } from "../state/status-text.ts"

/** Creating a bot in the user's own VoxLoom: `available` opens the dialog; otherwise `reason` says why it cannot be done now. */
export type CreateBot = { available: true; open(): void } | { available: false; reason: string }

interface Props { status: AppStatus | null; onChanged(bots: BotView[]): void; create: CreateBot }

export function BotsView({ status, onChanged, create }: Props) {
  const [bots, setBots] = useState<BotView[]>([])
  const [keyStorage, setKeyStorage] = useState<SettingsView["keyStorage"] | null>(null)
  const [form, setForm] = useState({ name: "", agentUrl: "", key: "" })
  const [formError, setFormError] = useState<string | null>(null)
  const [formTest, setFormTest] = useState<BotTestResult | null>(null)
  const [busy, setBusy] = useState(false)
  const [tests, setTests] = useState<Record<string, BotTestResult | "running">>({})
  const [confirming, setConfirming] = useState<string | null>(null)
  const [listError, setListError] = useState<IpcError | null>(null)
  const [serverHost, setServerHost] = useState("")
  const [serverMessage, setServerMessage] = useState<{ tone: "ok" | "warn"; text: string } | null>(null)

  const refresh = async (): Promise<void> => {
    const r = await window.flybots.bots()
    if (r.ok) { setBots(r.value); setListError(null); onChanged(r.value) } else setListError(r.error)
  }
  useEffect(() => {
    void refresh()
    void window.flybots.getSettings().then((r) => { if (r.ok) setKeyStorage(r.value.keyStorage) })
  }, [])

  // Until the main process has said whether secure storage works, the key field stays off: a key is never typed into a field that might not be able to keep it.
  const keyDisabled = keyStorage !== "available"
  const keyOrNothing = (): { key?: string } => (form.key.trim() === "" || keyDisabled ? {} : { key: form.key })

  const add = async (): Promise<void> => {
    const checked = checkBotForm(form)
    if (!checked.ok) { setFormError(checked.message); return }
    setBusy(true); setFormError(null)
    const r = await window.flybots.addBot({ name: checked.name, agentUrl: checked.agentUrl, ...keyOrNothing() })
    setBusy(false)
    // The key field is cleared on every submit, accepted or not: a key does not stay in the page.
    setForm((current) => ({ ...current, key: "", ...(r.ok ? { name: "", agentUrl: "" } : {}) }))
    if (r.ok) { setFormTest(null); await refresh() } else setFormError(`${r.error.message}`)
  }

  const testForm = async (): Promise<void> => {
    const checked = checkBotForm({ name: form.name || "x", agentUrl: form.agentUrl })
    if (!checked.ok) { setFormError(checked.message); return }
    setBusy(true); setFormError(null); setFormTest(null)
    const r = await window.flybots.testBot({ agentUrl: checked.agentUrl, ...keyOrNothing() })
    setBusy(false)
    if (r.ok) setFormTest(r.value); else setFormError(r.error.message)
  }

  const testBot = async (id: string): Promise<void> => {
    setTests((current) => ({ ...current, [id]: "running" }))
    const r = await window.flybots.testBot({ botId: id })
    setTests((current) => ({ ...current, [id]: r.ok ? r.value : { ok: false, code: r.error.code, message: r.error.message } }))
  }

  const addServer = async (): Promise<void> => {
    const host = parseRemoteHost(serverHost)
    if (host === null) { setServerMessage({ tone: "warn", text: REMOTE_HOST_HINT }); return }
    setBusy(true); setServerMessage(null)
    const r = await window.flybots.addServer({ host })
    setBusy(false)
    if (r.ok) { setServerHost(""); setServerMessage({ tone: "ok", text: `${host} was added. Flybots is connecting to it; it appears in the left panel, where its + creates a bot there.` }); await refresh() }
    else setServerMessage({ tone: "warn", text: r.error.message })
  }
  // A server's line changes as it connects: the list is read again whenever any engine's state does.
  const engines = enginesKey(status)
  useEffect(() => { void refresh() }, [engines])

  const remove = async (id: string): Promise<void> => {
    setConfirming(null)
    const r = await window.flybots.removeBot(id)
    if (!r.ok) setListError(r.error)
    await refresh()
  }

  const note = shortcutNote(status)
  return (
    <div className="page">
      <h1>Bots</h1>
      {note !== null && <p className="note warn" role="alert">{note}</p>}
      <p className="muted">Bots are the agents you talk to here. Create your own, or connect one that runs somewhere else.</p>
      <section className="card" aria-label="Create a bot">
        <p className="card-title">Create a bot</p>
        <p className="muted">Pick a name and an icon. Flybots creates it in your VoxLoom on this machine and opens a conversation with it, where you tell it what it is for; there is no address or key to enter. The + next to VoxLoom in the left panel does the same.</p>
        <div className="choices">
          <button className="primary" disabled={!create.available} onClick={() => { if (create.available) create.open() }}>Create a bot…</button>
        </div>
        {!create.available && <p className="note warn" role="status">A bot cannot be created right now: {create.reason}</p>}
      </section>
      <form className="card form" onSubmit={(event) => { event.preventDefault(); void addServer() }} aria-label="Add a server">
        <p className="card-title">Run bots on another machine</p>
        <p className="muted">When your code and files live on a server you reach with ssh, add it here and create bots there: they work in that machine's files with your rights on it, and you talk to them from this window. The server must accept your ssh login without asking for a password. Flybots sets everything up there itself; nothing has to be installed by hand.</p>
        <label>Server<input type="text" value={serverHost} placeholder="devbox or me@devbox.example.com" autoComplete="off" spellCheck={false} onChange={(event) => setServerHost(event.target.value)} /></label>
        {serverMessage !== null && <p className={`note ${serverMessage.tone === "warn" ? "warn" : ""}`} role={serverMessage.tone === "warn" ? "alert" : "status"}>{serverMessage.text}</p>}
        <div className="choices"><button type="submit" className="primary" disabled={busy || serverHost.trim() === ""}>Add server…</button></div>
        <p className="muted">You confirm the server in a system dialog. Each server keeps its own bots and its own models.</p>
      </form>
      {listError !== null && <p className="note warn" role="alert">{listError.message}</p>}
      <ul className="bot-list">
        {bots.map((bot) => {
          const test = tests[bot.id]
          const shown = test === undefined || test === "running" ? null : describeTest(test)
          return (
            <li className="card" key={bot.id}>
              <p className="card-title">{bot.name} <span className="chip">{bot.server !== undefined ? `On ${bot.server}` : bot.kind === "voxloom" ? "On this machine" : "Connected"}</span></p>
              {bot.host !== undefined && <p className="muted">{bot.host} · {bot.hasKey ? "a key is stored (encrypted)" : "no key"}</p>}
              {describeCapabilities(bot) !== "" && <p className="muted">{describeCapabilities(bot)}</p>}
              {bot.problem !== undefined && <p className="note warn">{bot.problem}</p>}
              {shown !== null && <p className={`note ${shown.tone === "bad" ? "warn" : ""}`} role="status">{shown.text}</p>}
              {bot.server !== undefined && <p className="muted">{describeStatus(statusFor(status, bot.id)).text}</p>}
              {bot.removable && (
                <div className="choices">
                  {bot.server === undefined
                    ? <button disabled={test === "running"} onClick={() => void testBot(bot.id)}>{test === "running" ? "Testing…" : "Test"}</button>
                    : <button onClick={() => { void window.flybots.retrySidecar(bot.id) }}>Reconnect</button>}
                  {confirming === bot.id
                    ? <><span className="muted">{bot.server !== undefined ? `Disconnect from ${bot.name}? Its bots stay on the server and come back if you add it again.` : `Remove ${bot.name}${bot.hasKey ? " and its key" : ""}?`}</span><button className="danger" onClick={() => void remove(bot.id)}>Yes, remove</button><button onClick={() => setConfirming(null)}>Cancel</button></>
                    : <button onClick={() => setConfirming(bot.id)}>Remove</button>}
                </div>
              )}
              {!bot.removable && <p className="muted">Your own bots live here. It is part of this app and cannot be removed.</p>}
            </li>
          )
        })}
      </ul>

      <details className="card advanced">
        <summary>Connect a bot that runs somewhere else (advanced)</summary>
        <button type="button" disabled={busy || keyDisabled} onClick={async () => {
          setBusy(true)
          setFormError(null)
          const result = await window.flybots.importA2a()
          setBusy(false)
          if (result.ok) await refresh()
          else setFormError(result.error.message)
        }}>Paste Flybots connection</button>
        <p className="muted">For an agent someone else hosts, or one on another machine. It must speak A2A; you need the address its owner gave you. Its answers arrive as whole messages.</p>
      <form className="form" onSubmit={(event) => { event.preventDefault(); void add() }} aria-label="Add a bot">
        <label>Name<input type="text" value={form.name} maxLength={80} autoComplete="off" onChange={(event) => setForm({ ...form, name: event.target.value })} /></label>
        <label>Agent address<input type="text" value={form.agentUrl} placeholder="https://host/a2a/agents/ID" autoComplete="off" spellCheck={false} onChange={(event) => setForm({ ...form, agentUrl: event.target.value })} /></label>
        <label>Key (optional)<input type="password" value={form.key} autoComplete="off" disabled={keyDisabled} onChange={(event) => setForm({ ...form, key: event.target.value })} /></label>
        {keyStorage === "unavailable" && <p className="note warn">This session has no secure storage for keys (on Linux a keyring such as GNOME Keyring or KWallet must be running), so a key cannot be saved here. You can still add a bot that needs no key.</p>}
        <p className="muted">Only https addresses are accepted (http only for this machine). The key is sent to that address only, and is stored encrypted by the system.</p>
        {formError !== null && <p className="note warn" role="alert">{formError}</p>}
        {formTest !== null && <p className={`note ${formTest.ok ? "" : "warn"}`} role="status">{describeTest(formTest).text}</p>}
        <div className="choices">
          <button type="button" disabled={busy} onClick={() => void testForm()}>Test</button>
          <button type="submit" className="primary" disabled={busy}>Add bot</button>
        </div>
      </form>
      </details>
    </div>
  )
}
