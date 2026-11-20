import { useEffect, useState } from "react"
import { enginesKey, statusFor, type AppStatus, type BotTestResult, type BotView, type IpcError, type ProxyMode, type ProxySettings, type SettingsView } from "../../shared/model.ts"
import { checkA2aHost, checkA2aPort, checkProxySettings, DEFAULT_A2A_PORT, MAX_A2A_PORT, MIN_A2A_PORT } from "../../shared/network-settings.ts"
import { parseRemoteHost, REMOTE_HOST_HINT } from "../../shared/remote-host.ts"
import { checkBotForm, describeCapabilities, describeTest } from "../state/bot-form.ts"
import { describeStatus } from "../state/status-text.ts"

const CUSTOM_HOST = "__custom__"

interface Props {
  status: AppStatus | null
  onChanged(bots: BotView[]): void
}

/** Network configuration: VoxLoom HTTP/HTTPS proxy, remote SSH servers, LAN A2A sharing, and external A2A Agents. */
export function NetworkPage({ status, onChanged }: Props) {
  const [bots, setBots] = useState<BotView[]>([])
  const [settings, setSettings] = useState<SettingsView | null>(null)
  const [keyStorage, setKeyStorage] = useState<SettingsView["keyStorage"] | null>(null)
  const [listError, setListError] = useState<IpcError | null>(null)

  // Proxy form
  const [proxyMode, setProxyMode] = useState<ProxyMode>("system")
  const [httpProxy, setHttpProxy] = useState("")
  const [httpsProxy, setHttpsProxy] = useState("")
  const [noProxy, setNoProxy] = useState("")
  const [proxyMessage, setProxyMessage] = useState<{ tone: "ok" | "warn"; text: string } | null>(null)
  const [restartNeeded, setRestartNeeded] = useState(false)

  // Remote SSH servers
  const [serverHost, setServerHost] = useState("")
  const [serverMessage, setServerMessage] = useState<{ tone: "ok" | "warn"; text: string } | null>(null)

  // A2A LAN sharing
  const [a2aEnabled, setA2aEnabled] = useState(false)
  const [a2aHostChoice, setA2aHostChoice] = useState<string>("")
  const [a2aCustomHost, setA2aCustomHost] = useState("")
  const [a2aPort, setA2aPort] = useState("")
  const [a2aMessage, setA2aMessage] = useState<{ tone: "ok" | "warn"; text: string } | null>(null)

  // External A2A bot connection form (advanced / legacy until S3)
  const [form, setForm] = useState({ name: "", agentUrl: "", key: "" })
  const [formError, setFormError] = useState<string | null>(null)
  const [formTest, setFormTest] = useState<BotTestResult | null>(null)
  const [tests, setTests] = useState<Record<string, BotTestResult | "running">>({})
  const [confirming, setConfirming] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [restarting, setRestarting] = useState(false)

  const syncSettings = (view: SettingsView): void => {
    setSettings(view)
    setKeyStorage(view.keyStorage)
    setProxyMode(view.proxy.mode)
    setHttpProxy(view.proxy.httpProxy ?? "")
    setHttpsProxy(view.proxy.httpsProxy ?? "")
    setNoProxy(view.proxy.noProxy ?? "")

    const a2a = view.a2aSharing
    setA2aEnabled(a2a.enabled)
    if (a2a.host === null) {
      setA2aHostChoice("")
      setA2aCustomHost("")
    } else if (a2a.interfaces.some((iface) => iface.address === a2a.host)) {
      setA2aHostChoice(a2a.host)
      setA2aCustomHost("")
    } else {
      setA2aHostChoice(CUSTOM_HOST)
      setA2aCustomHost(a2a.host)
    }
    setA2aPort(a2a.port === null ? "" : String(a2a.port))
  }

  const refreshBots = async (): Promise<void> => {
    const r = await window.flybots.bots()
    if (r.ok) { setBots(r.value); setListError(null); onChanged(r.value) }
    else setListError(r.error)
  }

  const refreshSettings = async (): Promise<void> => {
    const r = await window.flybots.getSettings()
    if (r.ok) syncSettings(r.value)
    else setProxyMessage({ tone: "warn", text: r.error.message })
  }

  useEffect(() => {
    void refreshBots()
    void refreshSettings()
  }, [])

  const engines = enginesKey(status)
  useEffect(() => { void refreshBots() }, [engines])

  const restartEngine = async (target: "proxy" | "a2a"): Promise<void> => {
    setRestarting(true)
    const r = await window.flybots.restartSidecar()
    setRestarting(false)
    if (!r.ok) {
      const msg = { tone: "warn" as const, text: r.error.message }
      if (target === "proxy") setProxyMessage(msg)
      else setA2aMessage(msg)
      return
    }
    setRestartNeeded(false)
    await refreshSettings()
    const okMsg = { tone: "ok" as const, text: "VoxLoom restarted with the updated network settings." }
    if (target === "proxy") setProxyMessage(okMsg)
    else setA2aMessage(okMsg)
  }

  const saveProxy = async (): Promise<void> => {
    const candidate: ProxySettings = {
      mode: proxyMode,
      ...(proxyMode === "manual" ? {
        ...(httpProxy.trim() === "" ? {} : { httpProxy: httpProxy.trim() }),
        ...(httpsProxy.trim() === "" ? {} : { httpsProxy: httpsProxy.trim() }),
        ...(noProxy.trim() === "" ? {} : { noProxy: noProxy.trim() }),
      } : {}),
    }
    const checked = checkProxySettings(candidate)
    if (!checked.ok) { setProxyMessage({ tone: "warn", text: checked.message }); return }
    setBusy(true); setProxyMessage(null)
    const r = await window.flybots.updateSettings({ proxy: checked.value })
    setBusy(false)
    if (r.ok) {
      syncSettings(r.value)
      setRestartNeeded(true)
      setProxyMessage({ tone: "ok", text: "Proxy saved. Restart VoxLoom so the engine picks it up." })
    } else {
      setProxyMessage({ tone: "warn", text: r.error.message })
    }
  }

  const saveA2a = async (): Promise<void> => {
    const rawHost = a2aHostChoice === CUSTOM_HOST ? a2aCustomHost.trim() : a2aHostChoice
    let nextHost: string | null = null
    if (rawHost !== "") {
      const checkedHost = checkA2aHost(rawHost)
      if (!checkedHost.ok) { setA2aMessage({ tone: "warn", text: checkedHost.message }); return }
      nextHost = checkedHost.value ?? null
    }
    let nextPort: number | null = null
    const rawPort = a2aPort.trim()
    if (rawPort !== "") {
      if (!/^\d+$/u.test(rawPort)) {
        setA2aMessage({ tone: "warn", text: `A2A port must be an integer between ${MIN_A2A_PORT} and ${MAX_A2A_PORT}` })
        return
      }
      const checkedPort = checkA2aPort(Number(rawPort))
      if (!checkedPort.ok) { setA2aMessage({ tone: "warn", text: checkedPort.message }); return }
      nextPort = checkedPort.value ?? null
    }
    setBusy(true); setA2aMessage(null)
    const r = await window.flybots.updateSettings({
      a2aSharing: { enabled: a2aEnabled, host: nextHost, port: nextPort },
    })
    setBusy(false)
    if (r.ok) {
      syncSettings(r.value)
      setRestartNeeded(true)
      setA2aMessage({ tone: "ok", text: "A2A sharing saved. Restart VoxLoom to apply the new endpoint." })
    } else {
      setA2aMessage({ tone: "warn", text: r.error.message })
    }
  }

  const addServer = async (): Promise<void> => {
    const host = parseRemoteHost(serverHost)
    if (host === null) { setServerMessage({ tone: "warn", text: REMOTE_HOST_HINT }); return }
    setBusy(true); setServerMessage(null)
    const r = await window.flybots.addServer({ host })
    setBusy(false)
    if (r.ok) {
      setServerHost("")
      setServerMessage({ tone: "ok", text: `${host} was added. Flybots is connecting to it; it appears in the left panel, where its + creates an Agent there.` })
      await refreshBots()
    } else {
      setServerMessage({ tone: "warn", text: r.error.message })
    }
  }

  const keyDisabled = keyStorage !== "available"
  const keyOrNothing = (): { key?: string } => (form.key.trim() === "" || keyDisabled ? {} : { key: form.key })

  const addExternalBot = async (): Promise<void> => {
    const checked = checkBotForm(form)
    if (!checked.ok) { setFormError(checked.message); return }
    setBusy(true); setFormError(null)
    const r = await window.flybots.addBot({ name: checked.name, agentUrl: checked.agentUrl, ...keyOrNothing() })
    setBusy(false)
    setForm((current) => ({ ...current, key: "", ...(r.ok ? { name: "", agentUrl: "" } : {}) }))
    if (r.ok) { setFormTest(null); await refreshBots() } else setFormError(r.error.message)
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

  const remove = async (id: string): Promise<void> => {
    setConfirming(null)
    const r = await window.flybots.removeBot(id)
    if (!r.ok) setListError(r.error)
    await refreshBots()
  }

  const remoteServers = bots.filter((bot) => bot.server !== undefined)
  const externalBots = bots.filter((bot) => bot.kind === "a2a")
  const interfaces = settings?.a2aSharing.interfaces ?? []

  return (
    <div className="page">
      <h1>Network</h1>
      <p className="muted">Configure outbound HTTP proxies for VoxLoom, connect remote machines over SSH, and manage A2A LAN sharing.</p>

      <form className="card form" onSubmit={(event) => { event.preventDefault(); void saveProxy() }} aria-label="Proxy settings">
        <p className="card-title">Proxy</p>
        <p className="muted">Controls the proxy environment passed to the local VoxLoom engine when accessing model providers and external tools.</p>
        <label>Mode
          <select value={proxyMode} disabled={busy || restarting} onChange={(event) => setProxyMode(event.target.value as ProxyMode)}>
            <option value="system">System environment</option>
            <option value="direct">Direct (bypass proxies)</option>
            <option value="manual">Manual</option>
          </select>
        </label>
        {proxyMode === "manual" && (
          <>
            <label>HTTP proxy<input type="text" value={httpProxy} placeholder="http://127.0.0.1:7890" autoComplete="off" spellCheck={false} onChange={(event) => setHttpProxy(event.target.value)} /></label>
            <label>HTTPS proxy<input type="text" value={httpsProxy} placeholder="http://127.0.0.1:7890" autoComplete="off" spellCheck={false} onChange={(event) => setHttpsProxy(event.target.value)} /></label>
            <label>Bypass list (NO_PROXY)<input type="text" value={noProxy} placeholder="localhost,127.0.0.1,.internal" autoComplete="off" spellCheck={false} onChange={(event) => setNoProxy(event.target.value)} /></label>
          </>
        )}
        {proxyMessage !== null && <p className={`note ${proxyMessage.tone === "warn" ? "warn" : ""}`} role={proxyMessage.tone === "warn" ? "alert" : "status"}>{proxyMessage.text}</p>}
        <div className="choices">
          <button type="submit" className="primary" disabled={busy || restarting || settings === null}>Save proxy</button>
          <button type="button" className={restartNeeded ? "primary" : ""} disabled={busy || restarting} onClick={() => { void restartEngine("proxy") }}>
            {restarting ? "Restarting…" : "Restart VoxLoom"}
          </button>
        </div>
      </form>

      <form className="card form" onSubmit={(event) => { event.preventDefault(); void addServer() }} aria-label="Run bots on another machine">
        <p className="card-title">Remote SSH servers</p>
        <p className="muted">When your code and files live on a server you reach with ssh, add it here and create Agents there: they work in that machine's files with your rights on it. The server must accept your ssh login without asking for a password.</p>
        <label>Server<input type="text" value={serverHost} placeholder="devbox or me@devbox.example.com" autoComplete="off" spellCheck={false} onChange={(event) => setServerHost(event.target.value)} /></label>
        {serverMessage !== null && <p className={`note ${serverMessage.tone === "warn" ? "warn" : ""}`} role={serverMessage.tone === "warn" ? "alert" : "status"}>{serverMessage.text}</p>}
        <div className="choices"><button type="submit" className="primary" disabled={busy || serverHost.trim() === ""}>Add server…</button></div>
        <p className="muted">You confirm the server in a system dialog. Each server keeps its own Agents and its own models.</p>
      </form>

      {listError !== null && <p className="note warn" role="alert">{listError.message}</p>}
      {remoteServers.length > 0 && (
        <ul className="bot-list" aria-label="Connected SSH servers">
          {remoteServers.map((bot) => (
            <li className="card" key={bot.id}>
              <p className="card-title">{bot.name} <span className="chip">On {bot.server}</span></p>
              {describeCapabilities(bot) !== "" && <p className="muted">{describeCapabilities(bot)}</p>}
              {bot.problem !== undefined && <p className="note warn">{bot.problem}</p>}
              <p className="muted">{describeStatus(statusFor(status, bot.id)).text}</p>
              {bot.removable && (
                <div className="choices">
                  <button onClick={() => { void window.flybots.retrySidecar(bot.id) }}>Reconnect</button>
                  {confirming === bot.id
                    ? <><span className="muted">Disconnect from {bot.name}? Its Agents stay on the server and come back if you add it again.</span><button className="danger" onClick={() => void remove(bot.id)}>Yes, remove</button><button onClick={() => setConfirming(null)}>Cancel</button></>
                    : <button onClick={() => setConfirming(bot.id)}>Remove</button>}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      <form className="card form" onSubmit={(event) => { event.preventDefault(); void saveA2a() }} aria-label="A2A sharing">
        <p className="card-title">A2A sharing</p>
        <p className="muted">Advertise a local HTTPS endpoint so other machines or teammates can invoke your shared Agents over A2A.</p>
        <label className="toggle">
          <input type="checkbox" checked={a2aEnabled} disabled={busy || restarting || settings === null} onChange={(event) => setA2aEnabled(event.target.checked)} />
          <span>Enable A2A LAN sharing</span>
        </label>
        <label>Listen / advertise host
          <select value={a2aHostChoice} disabled={busy || restarting || settings === null} onChange={(event) => setA2aHostChoice(event.target.value)}>
            <option value="">Auto (first active LAN interface)</option>
            {interfaces.map((iface) => (
              <option key={iface.address} value={iface.address}>{iface.name} — {iface.address}</option>
            ))}
            <option value={CUSTOM_HOST}>Custom host / domain…</option>
          </select>
        </label>
        {a2aHostChoice === CUSTOM_HOST && (
          <label>Custom host or IPv4<input type="text" value={a2aCustomHost} placeholder="10.0.0.12 or my-mac.ts.net" autoComplete="off" spellCheck={false} onChange={(event) => setA2aCustomHost(event.target.value)} /></label>
        )}
        <label>Port<input type="number" min={MIN_A2A_PORT} max={MAX_A2A_PORT} value={a2aPort} placeholder={String(DEFAULT_A2A_PORT)} onChange={(event) => setA2aPort(event.target.value)} /></label>
        {settings !== null && (
          <p className="muted">
            Current endpoint: {settings.a2aSharing.activeOrigin ?? (settings.a2aSharing.enabled ? "Inactive until VoxLoom restarts with A2A TLS." : "Off.")}
          </p>
        )}
        {a2aMessage !== null && <p className={`note ${a2aMessage.tone === "warn" ? "warn" : ""}`} role={a2aMessage.tone === "warn" ? "alert" : "status"}>{a2aMessage.text}</p>}
        <div className="choices">
          <button type="submit" className="primary" disabled={busy || restarting || settings === null}>Save A2A sharing</button>
          <button type="button" disabled={busy || restarting} onClick={() => { void restartEngine("a2a") }}>
            {restarting ? "Restarting…" : "Restart VoxLoom"}
          </button>
        </div>
      </form>

      {externalBots.length > 0 && (
        <ul className="bot-list" aria-label="Connected external A2A Agents">
          {externalBots.map((bot) => {
            const test = tests[bot.id]
            const shown = test === undefined || test === "running" ? null : describeTest(test)
            return (
              <li className="card" key={bot.id}>
                <p className="card-title">{bot.name} <span className="chip">Connected A2A</span></p>
                {bot.host !== undefined && <p className="muted">{bot.host} · {bot.hasKey ? "a key is stored (encrypted)" : "no key"}</p>}
                {describeCapabilities(bot) !== "" && <p className="muted">{describeCapabilities(bot)}</p>}
                {bot.problem !== undefined && <p className="note warn">{bot.problem}</p>}
                {shown !== null && <p className={`note ${shown.tone === "bad" ? "warn" : ""}`} role="status">{shown.text}</p>}
                {bot.removable && (
                  <div className="choices">
                    <button disabled={test === "running"} onClick={() => void testBot(bot.id)}>{test === "running" ? "Testing…" : "Test"}</button>
                    {confirming === bot.id
                      ? <><span className="muted">Remove {bot.name}{bot.hasKey ? " and its key" : ""}?</span><button className="danger" onClick={() => void remove(bot.id)}>Yes, remove</button><button onClick={() => setConfirming(null)}>Cancel</button></>
                      : <button onClick={() => setConfirming(bot.id)}>Remove</button>}
                  </div>
                )}
              </li>
            )
          })}
        </ul>
      )}

      <details className="card advanced">
        <summary>Connect an external A2A Agent (advanced)</summary>
        <button type="button" disabled={busy || keyDisabled} onClick={async () => {
          setBusy(true)
          setFormError(null)
          const result = await window.flybots.importA2a()
          setBusy(false)
          if (result.ok) await refreshBots()
          else setFormError(result.error.message)
        }}>Paste Flybots connection</button>
        <p className="muted">For an Agent someone else hosts, or one on another machine. It must speak A2A; you need the address its owner gave you.</p>
        <form className="form" onSubmit={(event) => { event.preventDefault(); void addExternalBot() }} aria-label="Add an A2A Agent">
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
