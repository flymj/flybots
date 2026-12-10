import { useEffect, useId, useMemo, useState } from "react"
import { builtinAgentIcon } from "../../shared/agent-icons.ts"
import { enginesKey, statusFor, type A2aInvitesOutcome, type A2aMigrateOutcome, type AgentView, type AppStatus, type BotTestResult, type BotView, type IpcError, type ProxyMode, type ProxySettings, type Result, type SettingsView } from "../../shared/model.ts"
import { checkA2aHost, checkA2aPort, checkProxySettings, DEFAULT_A2A_PORT, MAX_A2A_PORT, MIN_A2A_PORT } from "../../shared/network-settings.ts"
import { parseRemoteHost, REMOTE_HOST_HINT } from "../../shared/remote-host.ts"
import { checkBotForm, describeCapabilities, describeTest } from "../state/bot-form.ts"
import { buildNetworkAgents, defaultNetworkSelection, inviteStatus, type NetworkSelection } from "../state/network-agents.ts"
import { describeStatus } from "../state/status-text.ts"
import { AgentAvatar } from "./AgentAvatar.tsx"
import { ContactsPanel } from "./ContactsPanel.tsx"
import { PeerConnections } from "./PeerConnections.tsx"

const CUSTOM_HOST = "__custom__"

interface Props {
  status: AppStatus | null
  bots: readonly BotView[]
  agents?: readonly AgentView[] | undefined
  invitesRefreshKey?: number | undefined
  readBots(): Promise<Result<BotView[]>>
  onAgentsChanged?: (() => void) | undefined
  onShareAgent?: ((agent: AgentView) => void) | undefined
}

/**
 * Compact one-screen Network workspace:
 *   - Top strip: global A2A LAN sharing + global outbound proxy + single Restart VoxLoom action.
 *   - Bottom split: left rail (local Agents + Contacts / SSH / External A2A) and right detail pane,
 *     each independently scrollable so the page stays bounded to one viewport height.
 */
export function NetworkPage({ status, bots, agents = [], invitesRefreshKey = 0, readBots, onAgentsChanged, onShareAgent }: Props) {
  const [settings, setSettings] = useState<SettingsView | null>(null)
  const [keyStorage, setKeyStorage] = useState<SettingsView["keyStorage"] | null>(null)
  const [listError, setListError] = useState<IpcError | null>(null)

  // Global proxy form
  const [proxyMode, setProxyMode] = useState<ProxyMode>("system")
  const [httpProxy, setHttpProxy] = useState("")
  const [httpsProxy, setHttpsProxy] = useState("")
  const [noProxy, setNoProxy] = useState("")
  const [proxyMessage, setProxyMessage] = useState<{ tone: "ok" | "warn"; text: string } | null>(null)
  const [restartNeeded, setRestartNeeded] = useState(false)

  // Global A2A LAN sharing & per-agent invites
  const [a2aEnabled, setA2aEnabled] = useState(false)
  const [a2aHostChoice, setA2aHostChoice] = useState<string>("")
  const [a2aCustomHost, setA2aCustomHost] = useState("")
  const [a2aPort, setA2aPort] = useState("")
  const [a2aMessage, setA2aMessage] = useState<{ tone: "ok" | "warn"; text: string } | null>(null)
  const [invites, setInvites] = useState<A2aInvitesOutcome | null>(null)
  const [invitesError, setInvitesError] = useState<string | null>(null)
  const [revokingId, setRevokingId] = useState<string | null>(null)
  const [updatingInviteId, setUpdatingInviteId] = useState<string | null>(null)
  const [inviteLabelDrafts, setInviteLabelDrafts] = useState<Record<string, string>>({})
  const [onlyActiveInvites, setOnlyActiveInvites] = useState(true)

  // Master-detail selection (null until auto-picked from first active Agent)
  const [selection, setSelection] = useState<NetworkSelection | null>(null)

  // Remote SSH servers
  const [serverHost, setServerHost] = useState("")
  const [serverMessage, setServerMessage] = useState<{ tone: "ok" | "warn"; text: string } | null>(null)

  // Legacy external A2A bots & migration
  const [migrating, setMigrating] = useState(false)
  const [migrateError, setMigrateError] = useState<string | null>(null)
  const [migrateResult, setMigrateResult] = useState<A2aMigrateOutcome | null>(null)
  const [form, setForm] = useState({ name: "", agentUrl: "", key: "" })
  const [showKey, setShowKey] = useState(false)
  const keyInputId = useId()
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
    const r = await readBots()
    setListError(r.ok ? null : r.error)
  }

  const refreshSettings = async (): Promise<void> => {
    const r = await window.flybots.getSettings()
    if (r.ok) syncSettings(r.value)
    else setProxyMessage({ tone: "warn", text: r.error.message })
  }

  const refreshInvites = async (): Promise<void> => {
    const r = await window.flybots.listA2aInvites("voxloom")
    if (r.ok) {
      setInvites(r.value)
      setInvitesError(null)
      if (r.value.status === "ok") {
        const list = r.value.invites
        setInviteLabelDrafts((current) => {
          const next = { ...current }
          for (const inv of list) {
            if (!(inv.tokenId in next)) next[inv.tokenId] = inv.label ?? ""
          }
          return next
        })
      }
    } else setInvitesError(r.error.message)
  }

  useEffect(() => {
    void refreshBots()
    void refreshSettings()
    void refreshInvites()
  }, [])

  const engines = enginesKey(status)
  useEffect(() => {
    void refreshBots()
    void refreshInvites()
  }, [engines, invitesRefreshKey])

  const restartEngine = async (): Promise<void> => {
    setRestarting(true)
    const r = await window.flybots.restartSidecar()
    setRestarting(false)
    if (!r.ok) {
      setA2aMessage({ tone: "warn", text: r.error.message })
      return
    }
    setRestartNeeded(false)
    await refreshSettings()
    void refreshInvites()
    setProxyMessage(null)
    setA2aMessage({ tone: "ok", text: "VoxLoom restarted with the updated network settings." })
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
      setProxyMessage({ tone: "ok", text: "已保存代理，点击右上角「重启 VoxLoom」生效。" })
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
      setA2aMessage({ tone: "ok", text: "已保存 A2A 监听配置，点击右上角「重启 VoxLoom」生效。" })
    } else {
      setA2aMessage({ tone: "warn", text: r.error.message })
    }
  }

  const addServer = async (destination = serverHost): Promise<void> => {
    const host = parseRemoteHost(destination)
    if (host === null) { setServerMessage({ tone: "warn", text: REMOTE_HOST_HINT }); return }
    setBusy(true); setServerMessage(null)
    const r = await window.flybots.addServer({ host })
    setBusy(false)
    if (r.ok) {
      setServerHost("")
      setServerMessage({ tone: "ok", text: `Flybots is connecting to ${host} and will sync Agent Cards in both directions.` })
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
    setShowKey(false)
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

  const revokeCollab = async (id: string): Promise<void> => {
    const r = await window.flybots.revokeCollabGrant(id)
    if (!r.ok) setListError(r.error)
    await refreshBots()
  }

  const updateInvite = async (tokenId: string, patch: { label?: string | null; wakeOnInbound?: boolean }): Promise<void> => {
    setUpdatingInviteId(tokenId); setInvitesError(null)
    const r = await window.flybots.updateA2aInvite("voxloom", tokenId, patch)
    setUpdatingInviteId(null)
    if (!r.ok) { setInvitesError(r.error.message); return }
    setInviteLabelDrafts((current) => ({ ...current, [tokenId]: r.value.label ?? "" }))
    setInvites((current) => current?.status !== "ok"
      ? current
      : { status: "ok", invites: current.invites.map((row) => (row.tokenId === tokenId ? r.value : row)) })
  }

  const revokeInvite = async (tokenId: string): Promise<void> => {
    setRevokingId(tokenId); setInvitesError(null)
    const r = await window.flybots.revokeA2aInvite("voxloom", tokenId)
    setRevokingId(null)
    if (!r.ok) { setInvitesError(r.error.message); return }
    await refreshInvites()
  }

  const migrateLegacy = async (): Promise<void> => {
    setMigrating(true); setMigrateError(null); setMigrateResult(null)
    const r = await window.flybots.migrateLegacyA2a("voxloom")
    setMigrating(false)
    if (!r.ok) { setMigrateError(r.error.message); return }
    setMigrateResult(r.value)
    await refreshBots()
    onAgentsChanged?.()
  }

  const remoteServers = bots.filter((bot) => bot.server !== undefined)
  const externalBots = bots.filter((bot) => bot.kind === "a2a")
  const acpBots = bots.filter((bot) => bot.kind === "acp")
  const canFirstClassImport = bots.find((bot) => bot.id === "voxloom")?.capabilities?.a2aImport === true
  const interfaces = settings?.a2aSharing.interfaces ?? []

  const inviteRows = invites?.status === "ok" ? invites.invites : []
  const agentEntries = useMemo(() => buildNetworkAgents(agents, inviteRows), [agents, inviteRows])

  const activeSelection: NetworkSelection = useMemo(() => {
    if (selection !== null) {
      if (selection.kind !== "agent") return selection
      if (agentEntries.some((entry) => entry.agentRef === selection.agentRef)) return selection
    }
    return defaultNetworkSelection(agentEntries)
  }, [selection, agentEntries])

  const selectedAgent = activeSelection.kind === "agent"
    ? agentEntries.find((entry) => entry.agentRef === activeSelection.agentRef) ?? null
    : null

  const now = Date.now()
  const visibleInvites = selectedAgent === null
    ? []
    : (onlyActiveInvites ? selectedAgent.invites.filter((inv) => inviteStatus(inv, now) === "active") : selectedAgent.invites)
  const hiddenInviteCount = selectedAgent === null ? 0 : selectedAgent.invites.length - visibleInvites.length

  const legacyCount = externalBots.length + acpBots.length
  const activeEndpointText = settings?.a2aSharing.activeOrigin
    ?? (settings?.a2aSharing.enabled ? "待重启生效" : "未开启")

  return (
    <div className="network-page">
      <header className="network-header">
        <div className="network-header-title">
          <h1>Network</h1>
          <span className="muted">全局监听与代理配置，以及各 Agent 的外部 A2A 访问和自动唤醒。</span>
        </div>
        <div className="network-header-actions">
          {restartNeeded && <span className="chip network-chip-warn">需重启生效</span>}
          <button type="button" className={restartNeeded ? "primary" : ""} disabled={busy || restarting} onClick={() => { void restartEngine() }}>
            {restarting ? "Restarting…" : "Restart VoxLoom"}
          </button>
        </div>
      </header>

      <section className="network-global" aria-label="Global network settings">
        <form className="card network-global-card" onSubmit={(event) => { event.preventDefault(); void saveA2a() }} aria-label="A2A sharing">
          <div className="network-global-head">
            <strong>A2A LAN 共享</strong>
            <span className="chip" title="Current A2A endpoint">{activeEndpointText}</span>
          </div>
          <div className="network-inline-row">
            <label className="network-inline-toggle">
              <input type="checkbox" checked={a2aEnabled} disabled={busy || restarting || settings === null} onChange={(event) => setA2aEnabled(event.target.checked)} />
              <span>Enable A2A LAN sharing</span>
            </label>
            <select aria-label="Listen / advertise host" value={a2aHostChoice} disabled={busy || restarting || settings === null} onChange={(event) => setA2aHostChoice(event.target.value)}>
              <option value="">Auto (LAN)</option>
              {interfaces.map((iface) => (
                <option key={iface.address} value={iface.address}>{iface.name} — {iface.address}</option>
              ))}
              <option value={CUSTOM_HOST}>Custom…</option>
            </select>
            {a2aHostChoice === CUSTOM_HOST && (
              <input type="text" aria-label="Custom host or IPv4" className="network-host-input" value={a2aCustomHost} placeholder="10.0.0.12" autoComplete="off" spellCheck={false} onChange={(event) => setA2aCustomHost(event.target.value)} />
            )}
            <input type="number" aria-label="Port" className="network-port-input" min={MIN_A2A_PORT} max={MAX_A2A_PORT} value={a2aPort} placeholder={String(DEFAULT_A2A_PORT)} onChange={(event) => setA2aPort(event.target.value)} />
            <button type="submit" className="primary" disabled={busy || restarting || settings === null}>Save A2A sharing</button>
          </div>
          {a2aMessage !== null && <p className={`network-inline-note ${a2aMessage.tone === "warn" ? "warn" : ""}`} role={a2aMessage.tone === "warn" ? "alert" : "status"}>{a2aMessage.text}</p>}
        </form>

        <form className="card network-global-card" onSubmit={(event) => { event.preventDefault(); void saveProxy() }} aria-label="Proxy settings">
          <div className="network-global-head">
            <strong>出站代理（Proxy）</strong>
            <span className="chip">{proxyMode === "system" ? "System" : proxyMode === "direct" ? "Direct" : "Manual"}</span>
          </div>
          <div className="network-inline-row">
            <select aria-label="Proxy mode" value={proxyMode} disabled={busy || restarting} onChange={(event) => setProxyMode(event.target.value as ProxyMode)}>
              <option value="system">System environment</option>
              <option value="direct">Direct (bypass proxies)</option>
              <option value="manual">Manual</option>
            </select>
            <button type="submit" className="primary" disabled={busy || restarting || settings === null}>Save proxy</button>
          </div>
          {proxyMode === "manual" && (
            <div className="network-proxy-manual">
              <input type="text" aria-label="HTTP proxy" value={httpProxy} placeholder="HTTP: http://127.0.0.1:7890" autoComplete="off" spellCheck={false} onChange={(event) => setHttpProxy(event.target.value)} />
              <input type="text" aria-label="HTTPS proxy" value={httpsProxy} placeholder="HTTPS: http://127.0.0.1:7890" autoComplete="off" spellCheck={false} onChange={(event) => setHttpsProxy(event.target.value)} />
              <input type="text" aria-label="Bypass list (NO_PROXY)" value={noProxy} placeholder="NO_PROXY: localhost,127.0.0.1" autoComplete="off" spellCheck={false} onChange={(event) => setNoProxy(event.target.value)} />
            </div>
          )}
          {proxyMessage !== null && <p className={`network-inline-note ${proxyMessage.tone === "warn" ? "warn" : ""}`} role={proxyMessage.tone === "warn" ? "alert" : "status"}>{proxyMessage.text}</p>}
        </form>
      </section>

      <div className="network-split">
        <nav className="network-rail" aria-label="Network targets">
          <div className="network-rail-scroll">
            <div className="network-rail-heading">
              <span>本地 Agents</span>
              <span className="muted">{agentEntries.length}</span>
            </div>
            {agentEntries.length === 0 ? (
              <p className="muted network-rail-empty">暂无可配置的本地 Agent</p>
            ) : (
              <ul className="network-rail-list" role="list">
                {agentEntries.map((entry) => {
                  const selected = activeSelection.kind === "agent" && activeSelection.agentRef === entry.agentRef
                  return (
                    <li key={entry.agentRef}>
                      <button
                        type="button"
                        className={`network-rail-item${selected ? " is-selected" : ""}`}
                        aria-current={selected ? "true" : undefined}
                        onClick={() => setSelection({ kind: "agent", agentRef: entry.agentRef })}
                      >
                        <span className="network-rail-avatar"><AgentAvatar icon={builtinAgentIcon(entry.icon, entry.agentRef)} /></span>
                        <span className="network-rail-name">{entry.name}</span>
                        <span className="network-rail-badges">
                          {entry.wakeCount > 0 && <span className="chip network-chip-wake" title={`${entry.wakeCount} 条邀请已开启自动唤醒`}>唤醒</span>}
                          <span className="network-rail-count" title={`${entry.activeCount} 条活跃 A2A 邀请`}>{entry.activeCount}</span>
                        </span>
                      </button>
                    </li>
                  )
                })}
              </ul>
            )}

            <div className="network-rail-divider" />
            <div className="network-rail-heading">
              <span>连接与节点</span>
            </div>
            <ul className="network-rail-list" role="list">
              <li>
                <button
                  type="button"
                  className={`network-rail-item${activeSelection.kind === "contacts" ? " is-selected" : ""}`}
                  aria-current={activeSelection.kind === "contacts" ? "true" : undefined}
                  onClick={() => setSelection({ kind: "contacts" })}
                >
                  <span className="network-rail-name">联系人（Contacts）</span>
                </button>
              </li>
              <li>
                <button
                  type="button"
                  className={`network-rail-item${activeSelection.kind === "servers" ? " is-selected" : ""}`}
                  aria-current={activeSelection.kind === "servers" ? "true" : undefined}
                  onClick={() => setSelection({ kind: "servers" })}
                >
                  <span className="network-rail-name">远端机器（SSH &amp; Peers）</span>
                  {remoteServers.length > 0 && <span className="network-rail-count">{remoteServers.length}</span>}
                </button>
              </li>
              <li>
                <button
                  type="button"
                  className={`network-rail-item${activeSelection.kind === "external" ? " is-selected" : ""}`}
                  aria-current={activeSelection.kind === "external" ? "true" : undefined}
                  onClick={() => setSelection({ kind: "external" })}
                >
                  <span className="network-rail-name">外部 A2A / 迁移</span>
                  {legacyCount > 0 && <span className="network-rail-count">{legacyCount}</span>}
                </button>
              </li>
            </ul>
          </div>
        </nav>

        <section className="network-detail" aria-label="Network target configuration">
          {activeSelection.kind === "agent" && selectedAgent !== null && (
            <div className="network-detail-stack">
              <div className="network-detail-head">
                <div className="network-detail-identity">
                  <span className="network-detail-avatar"><AgentAvatar icon={builtinAgentIcon(selectedAgent.icon, selectedAgent.agentRef)} /></span>
                  <div>
                    <div className="network-detail-title-row">
                      <h2>{selectedAgent.name}</h2>
                      <span className="chip">活跃邀请 {selectedAgent.activeCount}</span>
                      {selectedAgent.wakeCount > 0 && <span className="chip network-chip-wake">自动唤醒 {selectedAgent.wakeCount}</span>}
                    </div>
                    <p className="muted network-detail-sub">{selectedAgent.agentRef}</p>
                  </div>
                </div>
                <div className="choices">
                  {selectedAgent.agent !== undefined && selectedAgent.agent.enabled && onShareAgent !== undefined && (
                    <button type="button" className="primary" onClick={() => onShareAgent(selectedAgent.agent!)}>分享 A2A…</button>
                  )}
                  <button type="button" disabled={busy || restarting || revokingId !== null} onClick={() => { void refreshInvites() }}>刷新</button>
                </div>
              </div>

              <div className="network-detail-toolbar">
                <label className="network-inline-toggle">
                  <input type="checkbox" checked={onlyActiveInvites} onChange={(event) => setOnlyActiveInvites(event.target.checked)} />
                  <span>仅显示活跃邀请{hiddenInviteCount > 0 ? `（已隐藏 ${hiddenInviteCount} 条历史记录）` : ""}</span>
                </label>
                <span className="muted">按最近使用时间排序 · 勾选「自动唤醒」后，外部调用完成会自动在主对话中汇总</span>
              </div>

              {invitesError !== null && <p className="note warn" role="alert">{invitesError}</p>}
              {invites === null && invitesError === null && <p className="muted">正在读取 A2A 邀请…</p>}
              {invites?.status === "unsupported" && <p className="muted">{invites.reason}</p>}

              {invites?.status === "ok" && visibleInvites.length === 0 && (
                <div className="network-empty-box">
                  <p className="muted">
                    {selectedAgent.invites.length === 0
                      ? `「${selectedAgent.name}」还没有对外签发过 A2A 邀请。`
                      : `「${selectedAgent.name}」目前没有活跃邀请（可取消勾选「仅显示活跃邀请」查看历史记录）。`}
                  </p>
                  {selectedAgent.agent !== undefined && selectedAgent.agent.enabled && onShareAgent !== undefined && (
                    <button type="button" className="primary" onClick={() => onShareAgent(selectedAgent.agent!)}>生成 A2A 分享连接…</button>
                  )}
                </div>
              )}

              {invites?.status === "ok" && visibleInvites.length > 0 && (
                <ul className="network-invite-list" aria-label={`A2A invites for ${selectedAgent.name}`}>
                  {visibleInvites.map((invite) => {
                    const statusName = inviteStatus(invite, now)
                    const stateLabel = statusName === "revoked" ? "已撤销" : statusName === "expired" ? "已过期" : "活跃"
                    const labelDraft = inviteLabelDrafts[invite.tokenId] ?? invite.label ?? ""
                    const labelDirty = labelDraft.trim() !== (invite.label ?? "")
                    const inviteBusy = updatingInviteId === invite.tokenId || revokingId === invite.tokenId || busy || restarting
                    return (
                      <li className={`network-invite-row${statusName !== "active" ? " is-inactive" : ""}`} key={invite.tokenId}>
                        <div className="network-invite-main">
                          <span className={`chip${statusName === "active" ? " network-chip-active" : ""}`}>{stateLabel}</span>
                          <code className="network-token-id" title={invite.tokenId}>#{invite.tokenId.slice(0, 8)}</code>
                          {invite.revokedAt === null ? (
                            <>
                              <input
                                type="text"
                                className="network-label-input"
                                aria-label={`Caller label for ${selectedAgent.name} #${invite.tokenId.slice(0, 8)}`}
                                maxLength={64}
                                placeholder="调用方名称（如 QwenWork）"
                                value={labelDraft}
                                disabled={inviteBusy}
                                onChange={(event) => {
                                  const val = event.target.value
                                  setInviteLabelDrafts((current) => ({ ...current, [invite.tokenId]: val }))
                                }}
                                onKeyDown={(event) => {
                                  if (event.key === "Enter" && labelDirty && !inviteBusy) {
                                    event.preventDefault()
                                    void updateInvite(invite.tokenId, { label: labelDraft.trim() === "" ? null : labelDraft.trim() })
                                  }
                                }}
                              />
                              <button
                                type="button"
                                className="network-row-btn"
                                disabled={inviteBusy || !labelDirty}
                                onClick={() => { void updateInvite(invite.tokenId, { label: labelDraft.trim() === "" ? null : labelDraft.trim() }) }}
                              >
                                {updatingInviteId === invite.tokenId ? "保存中…" : "保存"}
                              </button>
                              <label
                                className="network-wake-toggle"
                                title="开启后，该调用方每次 A2A 调用结束时会自动在主对话里唤醒本 Agent 汇报与消化（默认关闭）。"
                              >
                                <input
                                  type="checkbox"
                                  checked={invite.wakeOnInbound}
                                  disabled={inviteBusy}
                                  onChange={(event) => { void updateInvite(invite.tokenId, { wakeOnInbound: event.target.checked }) }}
                                />
                                <span>自动唤醒</span>
                              </label>
                              <button
                                type="button"
                                className="network-row-btn network-revoke-btn"
                                disabled={revokingId !== null || updatingInviteId !== null || busy || restarting}
                                onClick={() => { void revokeInvite(invite.tokenId) }}
                              >
                                {revokingId === invite.tokenId ? "撤销中…" : "撤销"}
                              </button>
                            </>
                          ) : (
                            <span className="muted">{invite.label ?? "未命名调用方"}</span>
                          )}
                        </div>
                        <div className="network-invite-meta muted">
                          <span>{invite.lastUsedAt !== null ? `最近使用 ${new Date(invite.lastUsedAt).toLocaleString()}` : "尚未使用"}</span>
                          <span>· 到期 {new Date(invite.expiresAt).toLocaleString()}</span>
                          {invite.revokedAt !== null && <span>· 撤销于 {new Date(invite.revokedAt).toLocaleString()}</span>}
                        </div>
                      </li>
                    )
                  })}
                </ul>
              )}
            </div>
          )}

          {activeSelection.kind === "contacts" && (
            <div className="network-detail-stack">
              <ContactsPanel />
            </div>
          )}

          {activeSelection.kind === "servers" && (
            <div className="network-detail-stack">
              <form className="card form" onSubmit={(event) => { event.preventDefault(); void addServer() }} aria-label="Run bots on another machine">
                <p className="card-title">Remote SSH servers</p>
                <p className="muted">When your code and files live on a server you reach with ssh, add it here and create Agents there: they work in that machine's files with your rights on it. The server must accept your ssh login without asking for a password.</p>
                <label>Server<input type="text" value={serverHost} placeholder="devbox or me@devbox.example.com" autoComplete="off" spellCheck={false} onChange={(event) => setServerHost(event.target.value)} /></label>
                {serverMessage !== null && <p className={`note ${serverMessage.tone === "warn" ? "warn" : ""}`} role={serverMessage.tone === "warn" ? "alert" : "status"}>{serverMessage.text}</p>}
                <div className="choices"><button type="submit" className="primary" disabled={busy || serverHost.trim() === ""}>Add server…</button></div>
                <p className="muted">After confirmation, Flybots syncs Agent Cards in both directions over SSH. Ask an Agent to delegate a task to its peer to use MCP services on the other machine.</p>
              </form>

              {remoteServers.length > 0 && <PeerConnections bots={bots} />}
              {listError !== null && <p className="note warn" role="alert">{listError.message}</p>}
              {remoteServers.length > 0 && (
                <ul className="bot-list" aria-label="Connected SSH servers">
                  {remoteServers.map((bot) => (
                    <li className="card" key={bot.id}>
                      <p className="card-title">{bot.name} <span className="chip">On {bot.server}</span></p>
                      {describeCapabilities(bot) !== "" && <p className="muted">{describeCapabilities(bot)}</p>}
                      {bot.problem !== undefined && <p className="note warn">{bot.problem}</p>}
                      <p className="muted">{describeStatus(statusFor(status, bot.id)).text}</p>
                      {status?.servers?.[bot.id]?.collaborationProblem && <p className="note warn">{status.servers[bot.id]?.collaborationProblem}</p>}
                      {bot.removable && (
                        <div className="choices">
                          <button onClick={() => { void window.flybots.retrySidecar(bot.id) }}>Reconnect</button>
                          {status?.servers?.[bot.id]?.collaboration === false && <button disabled={busy} onClick={() => { if (bot.server) void addServer(bot.server) }}>Enable Agent collaboration</button>}
                          {confirming === bot.id
                            ? <><span className="muted">Disconnect from {bot.name}? Its Agents stay on the server and come back if you add it again.</span><button className="danger" onClick={() => void remove(bot.id)}>Yes, remove</button><button onClick={() => setConfirming(null)}>Cancel</button></>
                            : <button onClick={() => setConfirming(bot.id)}>Remove</button>}
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {activeSelection.kind === "external" && (
            <div className="network-detail-stack">
              {((externalBots.length > 0 && canFirstClassImport) || migrateResult !== null || migrateError !== null) && (
                <section className="card" aria-label="Migrate legacy external A2A bots">
                  <p className="card-title">Move external A2A bots into VoxLoom</p>
                  {externalBots.length > 0 && (
                    <p className="muted">
                      Flybots found {externalBots.length} legacy external A2A {externalBots.length === 1 ? "bot" : "bots"}. Migrate {externalBots.length === 1 ? "it" : "them"} into VoxLoom so remote Agents appear alongside your other Agents with keys stored on the engine.
                    </p>
                  )}
                  {migrateError !== null && <p className="note warn" role="alert">{migrateError}</p>}
                  {migrateResult !== null && (
                    <>
                      <p className="note" role="status">
                        Migrated {migrateResult.migrated} {migrateResult.migrated === 1 ? "Agent" : "Agents"}.
                        {migrateResult.failed.length > 0 ? ` ${migrateResult.failed.length} failed and remain below.` : ""}
                      </p>
                      {migrateResult.failed.length > 0 && (
                        <ul className="bot-list">
                          {migrateResult.failed.map((item) => (
                            <li className="note warn" key={item.botId}>{item.name}: {item.reason}</li>
                          ))}
                        </ul>
                      )}
                    </>
                  )}
                  {externalBots.length > 0 && canFirstClassImport && (
                    <div className="choices">
                      <button type="button" className="primary" disabled={migrating || busy || restarting} onClick={() => { void migrateLegacy() }}>
                        {migrating ? "Migrating…" : `Migrate ${externalBots.length} legacy A2A ${externalBots.length === 1 ? "bot" : "bots"}`}
                      </button>
                    </div>
                  )}
                </section>
              )}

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
                        {bot.collabGrant === true && (
                          <p className="note" role="status">All Qoder connections may exchange requests with Agents on this computer across restarts without per-message confirmation. <button onClick={() => void revokeCollab(bot.id)}>Revoke desktop authorization</button></p>
                        )}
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

              {acpBots.length > 0 && (
                <section className="card" aria-label="Legacy standalone ACP agents">
                  <p className="card-title">Legacy standalone ACP bots</p>
                  <p className="muted">本地 ACP CLI 已集成到 VoxLoom 推理层：可在任意 VoxLoom Agent 的「军机处」里随时切换 LLM 模型或 ACP CLI，同时保留记忆、群聊、定时任务与完整设置。下方为旧版独立 ACP 连接，建议移除后统一使用 VoxLoom Agent。</p>
                  <ul className="bot-list" aria-label="Connected ACP agents">
                    {acpBots.map((bot) => {
                      const test = tests[bot.id]
                      const shown = test === undefined || test === "running" ? null : describeTest(test)
                      return (
                        <li className="card" key={bot.id}>
                          <p className="card-title">{bot.name} <span className="chip">Legacy ACP</span></p>
                          {bot.host !== undefined && <p className="muted">{bot.host} · runs on this machine</p>}
                          {describeCapabilities(bot) !== "" && <p className="muted">{describeCapabilities(bot)}</p>}
                          {bot.problem !== undefined && <p className="note warn">{bot.problem}</p>}
                          {shown !== null && <p className={`note ${shown.tone === "bad" ? "warn" : ""}`} role="status">{shown.text}</p>}
                          <div className="choices">
                            <button disabled={test === "running"} onClick={() => void testBot(bot.id)}>{test === "running" ? "Testing…" : "Test"}</button>
                            {confirming === bot.id
                              ? <><span className="muted">Remove {bot.name}?</span><button className="danger" onClick={() => void remove(bot.id)}>Yes, remove</button><button onClick={() => setConfirming(null)}>Cancel</button></>
                              : <button onClick={() => setConfirming(bot.id)}>Remove</button>}
                          </div>
                        </li>
                      )
                    })}
                  </ul>
                </section>
              )}

              <section className="card" aria-label="Connect external A2A bot">
                <p className="card-title">{canFirstClassImport ? "Connect a standalone external A2A bot (legacy)" : "Connect an external A2A Agent (advanced)"}</p>
                {canFirstClassImport && (
                  <p className="muted">Use <strong>Import Agent…</strong> in the left sidebar to import remote A2A Agents into VoxLoom. Use this legacy section only for standalone A2A bots outside VoxLoom.</p>
                )}
                <div className="choices">
                  <button type="button" disabled={busy || keyDisabled} onClick={async () => {
                    setBusy(true)
                    setFormError(null)
                    const result = await window.flybots.importA2a()
                    setBusy(false)
                    if (result.ok) await refreshBots()
                    else setFormError(result.error.message)
                  }}>Paste Flybots connection</button>
                </div>
                {!canFirstClassImport && <p className="muted">For an Agent someone else hosts, or one on another machine. It must speak A2A; you need the address its owner gave you.</p>}
                <form className="form" onSubmit={(event) => { event.preventDefault(); void addExternalBot() }} aria-label="Add an A2A Agent">
                  <label>Name<input type="text" value={form.name} maxLength={80} autoComplete="off" onChange={(event) => setForm({ ...form, name: event.target.value })} /></label>
                  <label>Agent address<input type="text" value={form.agentUrl} placeholder="https://host/a2a/agents/ID" autoComplete="off" spellCheck={false} onChange={(event) => setForm({ ...form, agentUrl: event.target.value })} /></label>
                  <div className="field">
                    <label htmlFor={keyInputId}>Key (optional)</label>
                    <div className="secret-input-row">
                      <input id={keyInputId} type={showKey ? "text" : "password"} className={showKey ? "secret-text" : undefined} value={form.key} autoComplete="off" spellCheck={false} disabled={keyDisabled} onChange={(event) => setForm({ ...form, key: event.target.value })} />
                      <button type="button" className="quiet secret-toggle" disabled={keyDisabled} aria-pressed={showKey} aria-label={showKey ? "Hide key" : "Show key"} onClick={() => setShowKey((v) => !v)}>{showKey ? "Hide" : "Show"}</button>
                    </div>
                  </div>
                  {keyStorage === "unavailable" && <p className="note warn">This session has no secure storage for keys (on Linux a keyring such as GNOME Keyring or KWallet must be running), so a key cannot be saved here. You can still add a bot that needs no key.</p>}
                  <p className="muted">Only https addresses are accepted (http only for this machine). The key is sent to that address only, and is stored encrypted by the system.</p>
                  {formError !== null && <p className="note warn" role="alert">{formError}</p>}
                  {formTest !== null && <p className={`note ${formTest.ok ? "" : "warn"}`} role="status">{describeTest(formTest).text}</p>}
                  <div className="choices">
                    <button type="button" disabled={busy} onClick={() => void testForm()}>Test</button>
                    <button type="submit" className="primary" disabled={busy}>Add bot</button>
                  </div>
                </form>
              </section>
            </div>
          )}
        </section>
      </div>
    </div>
  )
}
