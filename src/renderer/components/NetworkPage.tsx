import { useEffect, useId, useMemo, useRef, useState } from "react"
import { builtinAgentIcon } from "../../shared/agent-icons.ts"
import { enginesKey, statusFor, type A2aInboundModeView, type A2aInboundPolicyOutcome, type A2aInboundPolicyPatchView, type A2aInvitesOutcome, type A2aMigrateOutcome, type AgentView, type AppStatus, type BotTestResult, type BotView, type IpcError, type ProxyMode, type ProxySettings, type Result, type SettingsView } from "../../shared/model.ts"
import { checkA2aHost, checkA2aPort, checkP2pRelayCertPin, checkP2pRelayUrl, checkProxySettings, DEFAULT_A2A_PORT, MAX_A2A_PORT, MIN_A2A_PORT } from "../../shared/network-settings.ts"
import { parseRemoteHost, REMOTE_HOST_HINT } from "../../shared/remote-host.ts"
import { checkBotForm, describeCapabilities, describeTest } from "../state/bot-form.ts"
import { A2A_INBOUND_MODE_OPTIONS, buildNetworkAgents, DEFAULT_A2A_INBOUND_POLICY, inviteStatus } from "../state/network-agents.ts"
import { describeStatus } from "../state/status-text.ts"
import { AgentAvatar } from "./AgentAvatar.tsx"
import { Icon } from "../../shared/Icon.tsx"
import { PeerConnections } from "./PeerConnections.tsx"

const CUSTOM_HOST = "__custom__"

interface Props {
  initialSection?: Section
  status: AppStatus | null
  bots: readonly BotView[]
  agents?: readonly AgentView[] | undefined
  invitesRefreshKey?: number | undefined
  readBots(): Promise<Result<BotView[]>>
  onAgentsChanged?: (() => void) | undefined
  onShareAgent?: ((agent: AgentView) => void) | undefined
  onOpenContacts?: (() => void) | undefined
  onOpenBot?: ((id: string, ref?: string) => void) | undefined
  onImport?: (() => void) | undefined
  onCreateAgent?: (() => void) | undefined
  sharingNotice?: { message: string; error: boolean } | null | undefined
}

const sections = [
  ["mine", "我的分享"], ["external", "已添加"], ["servers", "远程机器"], ["settings", "网络设置"],
] as const
type Section = typeof sections[number][0]

export function NetworkPage({ initialSection = "mine", status, bots, agents = [], invitesRefreshKey = 0, readBots, onAgentsChanged,
  onShareAgent, onOpenContacts, onOpenBot, onImport, onCreateAgent, sharingNotice }: Props) {
  const [section, setSection] = useState<Section>(initialSection)
  const [selectedRef, setSelectedRef] = useState<string | null>(null)
  const [query, setQuery] = useState("")
  const [pendingRevoke, setPendingRevoke] = useState<string | null>(null)
  const [settingsError, setSettingsError] = useState<string | null>(null)
  const [pasteNotice, setPasteNotice] = useState<{ error: boolean; message: string } | null>(null)
  const inviteRead = useRef(0)
  const policyRead = useRef(0)
  const settingsRead = useRef(0)
  const [settings, setSettings] = useState<SettingsView | null>(null)
  const keyStorage = settings?.keyStorage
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

  // Global C3 P2P E2E Relay
  const [relayEnabled, setRelayEnabled] = useState(false)
  const [relayUrl, setRelayUrl] = useState("")
  const [relayCertPin, setRelayCertPin] = useState("")
  const [relayMessage, setRelayMessage] = useState<{ tone: "ok" | "warn"; text: string } | null>(null)
  const [invites, setInvites] = useState<A2aInvitesOutcome | null>(null)
  const [invitesError, setInvitesError] = useState<string | null>(null)
  const [revokingId, setRevokingId] = useState<string | null>(null)
  const [updatingInviteId, setUpdatingInviteId] = useState<string | null>(null)
  const [inviteLabelDrafts, setInviteLabelDrafts] = useState<Record<string, string>>({})
  const [onlyActiveInvites, setOnlyActiveInvites] = useState(true)
  const [inboundPolicy, setInboundPolicy] = useState<A2aInboundPolicyOutcome | null>(null)
  const [policyBusy, setPolicyBusy] = useState(false)
  const [policyError, setPolicyError] = useState<string | null>(null)

  // 通过 SSH 添加远程机器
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

  // Saving one section must not reset the other forms, even across a restart.
  const syncSettings = (view: SettingsView, scope: "all" | "proxy" | "lan" | "relay" | "status" = "all"): void => {
    settingsRead.current++
    setSettings(view)
    setSettingsError(null)
    if (scope === "all" || scope === "proxy") {
      setProxyMode(view.proxy.mode)
      setHttpProxy(view.proxy.httpProxy ?? "")
      setHttpsProxy(view.proxy.httpsProxy ?? "")
      setNoProxy(view.proxy.noProxy ?? "")
    }
    if (scope === "all" || scope === "lan") {
      const a2a = view.a2aSharing
      const custom = a2a.host !== null && !a2a.interfaces.some(iface => iface.address === a2a.host)
      setA2aHostChoice(custom ? CUSTOM_HOST : a2a.host ?? "")
      setA2aCustomHost(custom ? a2a.host ?? "" : "")
      setA2aEnabled(a2a.enabled)
      setA2aPort(a2a.port === null ? "" : String(a2a.port))
    }
    if (scope === "all" || scope === "relay") {
      setRelayEnabled(view.p2pRelay?.enabled ?? false)
      setRelayUrl(view.p2pRelay?.url ?? "")
      setRelayCertPin(view.p2pRelay?.certPin ?? "")
    }
  }

  const refreshBots = async (): Promise<void> => {
    const r = await readBots()
    setListError(r.ok ? null : r.error)
  }

  const refreshSettings = async (): Promise<void> => {
    const read = ++settingsRead.current
    const r = await window.flybots.getSettings()
    if (read !== settingsRead.current) return
    if (r.ok) syncSettings(r.value, settings ? "status" : "all")
    else setSettingsError(r.error.message)
  }

  const refreshInvites = async (): Promise<void> => {
    const read = ++inviteRead.current
    const r = await window.flybots.listA2aInvites("voxloom")
    if (read !== inviteRead.current) return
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

  const refreshInboundPolicy = async (): Promise<void> => {
    const read = ++policyRead.current
    const r = await window.flybots.getA2aInboundPolicy("voxloom")
    if (read !== policyRead.current) return
    if (r.ok) {
      setInboundPolicy(r.value)
      setPolicyError(null)
    } else {
      setPolicyError(r.error.message)
    }
  }

  const updateInboundPolicy = async (patch: A2aInboundPolicyPatchView): Promise<void> => {
    setPolicyBusy(true); setPolicyError(null)
    const r = await window.flybots.setA2aInboundPolicy("voxloom", patch)
    policyRead.current++
    setPolicyBusy(false)
    if (!r.ok) { setPolicyError(r.error.message); return }
    setInboundPolicy({ status: "ok", policy: r.value })
  }

  useEffect(() => {
    void refreshSettings()
  }, [])

  const engines = enginesKey(status)
  // Poll only the visible status. A DHCP renewal must not overwrite an unsaved network form.
  useEffect(() => {
    if (busy || restarting || (!settings?.a2aSharing.enabled && !settings?.p2pRelay?.enabled)) return
    let closed = false, reading = false
    const refresh = async () => {
      if (closed || reading || document.hidden) return
      reading = true
      try {
        const read = settingsRead.current
        const result = await window.flybots.getSettings()
        if (closed || read !== settingsRead.current) return
        setSettingsError(result.ok ? null : result.error.message)
        if (result.ok) {
          const { a2aSharing, p2pRelay } = result.value
          setSettings(previous => previous && { ...previous, a2aSharing, ...(p2pRelay ? { p2pRelay } : {}) })
        }
      } finally { reading = false }
    }
    const interval = setInterval(() => { void refresh() }, 5000)
    document.addEventListener("visibilitychange", refresh)
    return () => { closed = true; clearInterval(interval); document.removeEventListener("visibilitychange", refresh) }
  }, [settings?.a2aSharing.enabled, settings?.p2pRelay?.enabled, busy, restarting, engines])

  useEffect(() => {
    void refreshBots()
    void refreshInvites()
    void refreshInboundPolicy()
  }, [engines, invitesRefreshKey])

  const restartEngine = async (): Promise<void> => {
    setSection("settings")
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
    setRelayMessage(null)
    setA2aMessage({ tone: "ok", text: "VoxLoom 已重启，已保存的网络设置已生效。" })
  }

  const saveRelay = async (): Promise<void> => {
    const rawUrl = relayUrl.trim()
    let nextUrl: string | null = null
    if (rawUrl !== "") {
      const checked = checkP2pRelayUrl(rawUrl)
      if (!checked.ok) { setRelayMessage({ tone: "warn", text: checked.message }); return }
      nextUrl = checked.value ?? null
    }
    if (relayEnabled && nextUrl === null) {
      setRelayMessage({ tone: "warn", text: "开启 P2P 中继前请先填写中继地址（例如 https://relay.example.com:47830）。" })
      return
    }
    const rawPin = relayCertPin.trim()
    let nextPin: string | null = null
    if (rawPin !== "") {
      const checked = checkP2pRelayCertPin(rawPin)
      if (!checked.ok) { setRelayMessage({ tone: "warn", text: checked.message }); return }
      nextPin = checked.value ?? null
    }
    setBusy(true); setRelayMessage(null)
    const r = await window.flybots.updateSettings({
      p2pRelay: { enabled: relayEnabled, url: nextUrl, certPin: nextPin },
    })
    setBusy(false)
    if (r.ok) {
      syncSettings(r.value, "relay")
      setRestartNeeded(true)
      setRelayMessage({ tone: "ok", text: "已保存 P2P 中继配置，点击右上角「重启 VoxLoom」生效。" })
    } else {
      setRelayMessage({ tone: "warn", text: r.error.message })
    }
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
      syncSettings(r.value, "proxy")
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
      syncSettings(r.value, "lan")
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
      setServerMessage({ tone: "ok", text: `正在连接 ${host}，连接后将双向同步 Agent 名片。` })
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
    if (!r.ok) { setListError(r.error); return }
    await refreshBots()
  }

  const revokeCollab = async (id: string): Promise<void> => {
    const r = await window.flybots.revokeCollabGrant(id)
    if (!r.ok) { setListError(r.error); return }
    await refreshBots()
  }

  const updateInvite = async (tokenId: string, patch: { label?: string | null; wakeOnInbound?: boolean }): Promise<void> => {
    setUpdatingInviteId(tokenId); setInvitesError(null)
    const r = await window.flybots.updateA2aInvite("voxloom", tokenId, patch)
    inviteRead.current++
    setUpdatingInviteId(null)
    if (!r.ok) { setInvitesError(r.error.message); return }
    if ("label" in patch) setInviteLabelDrafts((current) => ({ ...current, [tokenId]: r.value.label ?? "" }))
    setInvites((current) => current?.status !== "ok"
      ? current
      : { status: "ok", invites: current.invites.map((row) => (row.tokenId === tokenId ? r.value : row)) })
  }

  const revokeInvite = async (tokenId: string): Promise<void> => {
    setPendingRevoke(null)
    setRevokingId(tokenId); setInvitesError(null)
    const r = await window.flybots.revokeA2aInvite("voxloom", tokenId)
    setRevokingId(null)
    if (!r.ok) { setInvitesError(r.error.message); return }
    setInvites(current => current?.status === "ok" ? { ...current, invites: current.invites.map(row => row.tokenId === tokenId ? { ...row, revokedAt: Date.now() } : row) } : current)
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
  const imported = agents.filter(agent => agent.kind === "a2a")
  const externalBots = bots.filter((bot) => bot.kind === "a2a")
  const acpBots = bots.filter((bot) => bot.kind === "acp")
  const canFirstClassImport = bots.find((bot) => bot.id === "voxloom")?.capabilities?.a2aImport === true
  const interfaces = settings?.a2aSharing.interfaces ?? []

  const inviteRows = invites?.status === "ok" ? invites.invites : []
  const currentPolicy = inboundPolicy?.status === "ok" ? inboundPolicy.policy : DEFAULT_A2A_INBOUND_POLICY
  const policySupported = inboundPolicy === null || inboundPolicy.status === "ok"
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), 15_000)
    return () => clearInterval(tick)
  }, [])
  const agentEntries = useMemo(() => buildNetworkAgents(agents, inviteRows, now, currentPolicy), [agents, inviteRows, now, currentPolicy])
  const filtered = agentEntries.filter(agent => agent.name.toLowerCase().includes(query.trim().toLowerCase()))
  const selectedAgent = filtered.find(entry => entry.agentRef === selectedRef) ?? filtered[0] ?? null
  // Reordering invitations or expiration must never silently switch the Agent being edited.
  useEffect(() => {
    if (selectedAgent && !query.trim()) setSelectedRef(selectedAgent.agentRef)
  }, [selectedAgent?.agentRef, query])
  const chooseSection = (next: Section) => {
    setConfirming(null)
    setPendingRevoke(null)
    if (next !== section && section === "external") {
      setForm(current => ({ ...current, key: "" }))
      setShowKey(false)
      setFormTest(null)
    }
    setSection(next)
  }

  const visibleInvites = selectedAgent === null
    ? []
    : (onlyActiveInvites ? selectedAgent.invites.filter((inv) => inviteStatus(inv, now) === "active") : selectedAgent.invites)
  const hiddenInviteCount = selectedAgent === null ? 0 : selectedAgent.invites.length - visibleInvites.length

  const connectionCount = imported.length + externalBots.length + acpBots.length
  const sharing = settings?.a2aSharing
  const discovery = sharing?.discovery
  const activeEndpointText = settingsError ? "状态未知" : !settings ? "正在读取…" : !sharing?.enabled ? sharing?.activePort ? "待重启关闭" : "未开启" : discovery === "active" ? "自动发现已开启"
    : discovery === "offline" ? "等待局域网连接"
    : discovery === "unavailable" ? "自动发现不可用"
    : discovery === "off" ? "监听未就绪"
    : sharing?.activePort ? `监听端口 ${sharing.activePort}`
    : sharing?.enabled ? "待重启生效" : "未开启"
  const relayStatusText = settingsError ? "状态未知" : !settings ? "正在读取…" : settings.p2pRelay?.connected
    ? "已连接"
    : settings?.p2pRelay?.configured
      ? "重连中"
      : settings?.p2pRelay?.enabled
        ? "待重启生效"
        : "未开启"

  return (
    <div className="network-page">
      <header className="network-header">
        <div className="network-header-title">
          <h1>连接与分享</h1>
          <button type="button" className="network-status" onClick={() => chooseSection("settings")} aria-label="查看局域网状态">
            <span className={discovery === "active" && !settingsError ? "is-active" : ""} />
            局域网 · {activeEndpointText}
          </button>
          {settings?.p2pRelay?.enabled && <span className="muted">中继 · {relayStatusText}</span>}
        </div>
        <div className="network-header-actions">
          {onOpenContacts && <button type="button" onClick={onOpenContacts}><Icon name="users" size={15} /> 联系人</button>}
          {(restartNeeded || section === "settings") && <button type="button" className={restartNeeded ? "primary" : ""} disabled={busy || restarting || !settings} onClick={() => { void restartEngine() }}>
            {restarting ? "正在重启…" : restartNeeded ? "重启 VoxLoom 生效" : "重启 VoxLoom"}
          </button>}
        </div>
      </header>
      <nav className="network-sections" aria-label="连接管理">
        {sections.map(([id, label]) => (
          <button type="button" key={id} aria-current={section === id ? "page" : undefined} onClick={() => chooseSection(id)}>
            {label}
            {id === "external" && connectionCount > 0 && <span>{connectionCount}</span>}
            {id === "servers" && remoteServers.length > 0 && <span>{remoteServers.length}</span>}
          </button>
        ))}
      </nav>
      {settingsError && <p role="alert" className="note warn">{settingsError} <button onClick={() => void refreshSettings()}>重试</button></p>}
      {listError && <p role="alert" className="note warn">{listError.message} <button onClick={() => void refreshBots()}>刷新列表</button></p>}
      {policyError && <p role="alert" className="note warn">{policyError} <button onClick={() => void refreshInboundPolicy()}>重新读取策略</button></p>}
      {sharingNotice && <p className={sharingNotice.error ? "note warn" : "note"} role={sharingNotice.error ? "alert" : "status"}>{sharingNotice.message}</p>}

      <section className="network-global" aria-label="Global network settings" hidden={section !== "settings"}>
        <form className="card network-global-card" onSubmit={(event) => { event.preventDefault(); void saveA2a() }} aria-label="A2A sharing">
          <div className="network-global-head">
            <strong>A2A LAN 共享</strong>
            <span className={`chip${discovery === "active" ? " network-chip-active" : ""}`} role="status">{activeEndpointText}</span>
          </div>
          <div className="network-inline-row">
            <label className="network-inline-toggle">
              <input type="checkbox" checked={a2aEnabled} disabled={busy || restarting || settings === null} onChange={(event) => setA2aEnabled(event.target.checked)} />
              <span>开启局域网共享</span>
            </label>
            <select aria-label="Listen / advertise host" value={a2aHostChoice} disabled={busy || restarting || settings === null} onChange={(event) => setA2aHostChoice(event.target.value)}>
              <option value="">自动选择局域网</option>
              {a2aHostChoice && a2aHostChoice !== CUSTOM_HOST && !interfaces.some(i => i.address === a2aHostChoice) &&
                <option value={a2aHostChoice}>{a2aHostChoice}（当前离线）</option>}
              {interfaces.map((iface) => (
                <option key={iface.address} value={iface.address}>{iface.name} — {iface.address}</option>
              ))}
              <option value={CUSTOM_HOST}>自定义…</option>
            </select>
            {a2aHostChoice === CUSTOM_HOST && (
              <input type="text" aria-label="Custom host or IPv4" className="network-host-input" value={a2aCustomHost} placeholder="10.0.0.12" autoComplete="off" spellCheck={false} onChange={(event) => setA2aCustomHost(event.target.value)} />
            )}
            <span className="muted">端口</span>
            <input type="number" aria-label="Port" className="network-port-input" min={MIN_A2A_PORT} max={MAX_A2A_PORT} value={a2aPort} placeholder={String(DEFAULT_A2A_PORT)} onChange={(event) => setA2aPort(event.target.value)} />
            <button type="submit" className="primary" disabled={busy || restarting || settings === null}>保存共享设置</button>
          </div>
          {a2aEnabled && a2aHostChoice && <p className="network-inline-note">指定地址后将停止自动发现。需要跟随 IP 变化时，请选择「自动选择局域网」。</p>}
          {a2aEnabled && !a2aHostChoice && (
            <p className={`network-inline-note${discovery === "unavailable" ? " warn" : ""}`}>
              {discovery === "unavailable" ? "请允许 Flybots 访问本地网络并检查 mDNS。若网络不支持多播，请重新分享当前地址。"
                : discovery === "offline" ? "连接局域网后会自动恢复，已打开的分享二维码将同步更新。"
                : "同一局域网内，IP 变化后二维码会更新，支持自动发现的设备可用原连接重连。"}
            </p>
          )}
          {policySupported && (
            <div className="network-inline-row network-global-policy-row">
              <span className="muted">全局默认汇入：</span>
              <select
                aria-label="全局外部消息默认汇入方式"
                value={currentPolicy.defaultMode}
                disabled={policyBusy || restarting || inboundPolicy === null}
                onChange={(event) => { void updateInboundPolicy({ defaultMode: event.target.value as A2aInboundModeView }) }}
              >
                {A2A_INBOUND_MODE_OPTIONS.map((opt) => (
                  <option key={opt.mode} value={opt.mode}>{opt.label}{opt.mode === "context" ? "（默认）" : ""}</option>
                ))}
              </select>
              <span className="muted network-policy-hint">即时生效，未单独配置的 Agent 均继承此项</span>
            </div>
          )}
          {a2aMessage !== null && <p className={`network-inline-note ${a2aMessage.tone === "warn" ? "warn" : ""}`} role={a2aMessage.tone === "warn" ? "alert" : "status"}>{a2aMessage.text}</p>}
        </form>

        <form className="card network-global-card" onSubmit={(event) => { event.preventDefault(); void saveProxy() }} aria-label="Proxy settings">
          <div className="network-global-head">
            <strong>出站代理（Proxy）</strong>
            <span className="chip">{proxyMode === "system" ? "系统" : proxyMode === "direct" ? "直连" : "手动"}</span>
          </div>
          <div className="network-inline-row">
            <select aria-label="Proxy mode" value={proxyMode} disabled={busy || restarting} onChange={(event) => setProxyMode(event.target.value as ProxyMode)}>
              <option value="system">跟随系统设置</option>
              <option value="direct">直接连接，不使用代理</option>
              <option value="manual">手动配置</option>
            </select>
            <button type="submit" className="primary" disabled={busy || restarting || settings === null}>保存代理</button>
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

        <form className="card network-global-card" onSubmit={(event) => { event.preventDefault(); void saveRelay() }} aria-label="P2P Relay settings">
          <div className="network-global-head">
            <strong>P2P 中继（NAT 穿透）</strong>
            <span className={`chip${settings?.p2pRelay?.connected ? " network-chip-active" : ""}`}>{relayStatusText}</span>
          </div>
          <div className="network-inline-row">
            <label className="network-inline-toggle">
              <input type="checkbox" checked={relayEnabled} disabled={busy || restarting || settings === null} onChange={(event) => setRelayEnabled(event.target.checked)} />
              <span>启用 P2P 中继</span>
            </label>
            <input type="text" aria-label="P2P relay URL" className="network-relay-url-input" value={relayUrl} placeholder="https://relay.example.com:47830" autoComplete="off" spellCheck={false} disabled={busy || restarting || settings === null} onChange={(event) => setRelayUrl(event.target.value)} />
            <input type="text" aria-label="P2P relay cert pin" className="network-relay-pin-input" value={relayCertPin} placeholder="证书 SHA-256 指纹（可选）" autoComplete="off" spellCheck={false} disabled={busy || restarting || settings === null} onChange={(event) => setRelayCertPin(event.target.value)} />
            <button type="submit" className="primary" disabled={busy || restarting || settings === null}>保存中继</button>
          </div>
          <p className="network-inline-note">普通 A2A 链接仅直连。跨网访问请在
            <button type="button" className="quiet" onClick={onOpenContacts} disabled={!onOpenContacts}>联系人</button>
            中配对并授权 Agent。</p>
          {relayMessage !== null && <p className={`network-inline-note ${relayMessage.tone === "warn" ? "warn" : ""}`} role={relayMessage.tone === "warn" ? "alert" : "status"}>{relayMessage.text}</p>}
        </form>
      </section>

      <div hidden={section === "settings"} className={section === "mine" ? "network-split" : "network-single"}>
        {section === "mine" && (
        <nav className="network-rail" aria-label="Network targets">
          <div className="network-rail-scroll">
            <div className="network-rail-heading">
              <span>本地 Agents</span>
              <span className="muted">{agentEntries.length}</span>
            </div>
            <input className="network-search" type="search" placeholder="搜索 Agent" aria-label="搜索本地 Agent"
              value={query} onChange={event => { setQuery(event.target.value); setPendingRevoke(null) }} />
            {filtered.length === 0 ? (
              <p className="muted network-rail-empty">{query ? "没有匹配的 Agent" : "暂无可分享的 Agent"}</p>
            ) : (
              <ul className="network-rail-list" role="list">
                {filtered.map((entry) => {
                  const selected = selectedAgent?.agentRef === entry.agentRef
                  return (
                    <li key={entry.agentRef}>
                      <button
                        type="button"
                        className={`network-rail-item${selected ? " is-selected" : ""}`}
                        aria-current={selected ? "true" : undefined}
                        onClick={() => { setSelectedRef(entry.agentRef); setPendingRevoke(null) }}
                      >
                        <span className="network-rail-avatar"><AgentAvatar icon={builtinAgentIcon(entry.icon, entry.agentRef)} /></span>
                        <span className="network-rail-name">{entry.name}</span>
                        <span className="network-rail-badges">
                          {entry.effectiveMode === "thread" ? (
                            <span className="chip network-chip-wake" title="外部消息直接进入主对话并自动汇报">直入对话</span>
                          ) : entry.effectiveMode === "inbox_only" ? (
                            <span className="chip network-chip-isolated" title="仅记录在外部动态，不进入主对话">仅动态</span>
                          ) : entry.wakeCount > 0 ? (
                            <span className="chip network-chip-wake" title={`${entry.wakeCount} 条邀请已单独开启自动唤醒`}>唤醒</span>
                          ) : null}
                          <span className="network-rail-count" title={`${entry.activeCount} 条活跃 A2A 邀请`}>{entry.activeCount}</span>
                        </span>
                      </button>
                    </li>
                  )
                })}
              </ul>
            )}

          </div>
        </nav>)}

        <section key={section === "mine" ? selectedAgent?.agentRef : section} className="network-detail" aria-label="Network target configuration">
          {section === "mine" && selectedAgent === null && (
            <div className="network-empty-box">
              {query ? <button onClick={() => setQuery("")}>清除搜索</button> : <>
                <h2>分享你的第一个 Agent</h2>
                <p className="muted">在本机创建 Agent，再把它的二维码或连接发给可信任的人。</p>
                {onCreateAgent && <button className="primary" onClick={onCreateAgent}>新建 Agent</button>}
                <button onClick={() => chooseSection("external")}>添加对方的 Agent</button>
              </>}
            </div>
          )}
          {section === "mine" && selectedAgent !== null && (
            <div className="network-detail-stack">
              <div className="network-detail-head">
                <div className="network-detail-identity">
                  <span className="network-detail-avatar"><AgentAvatar icon={builtinAgentIcon(selectedAgent.icon, selectedAgent.agentRef)} /></span>
                  <div>
                    <div className="network-detail-title-row">
                      <h2>{selectedAgent.name}</h2>
                      <span className="chip">活跃邀请 {selectedAgent.activeCount}</span>
                      {selectedAgent.effectiveMode === "thread" && <span className="chip network-chip-wake">直接进入主对话</span>}
                      {selectedAgent.effectiveMode === "inbox_only" && <span className="chip network-chip-isolated">仅外部动态</span>}
                      {selectedAgent.effectiveMode === "context" && selectedAgent.wakeCount > 0 && <span className="chip network-chip-wake">单条唤醒 {selectedAgent.wakeCount}</span>}
                    </div>
                    <p className="muted network-detail-sub">{selectedAgent.agent === undefined ? "仅保留历史邀请" : selectedAgent.agent.enabled ? "本机 Agent" : "已停用，请先启用 Agent"}</p>
                  </div>
                </div>
                <div className="choices">
                  {selectedAgent.agent !== undefined && selectedAgent.agent.enabled && onShareAgent !== undefined && (
                    <button type="button" className="primary" disabled={restarting || sharingNotice?.error === false || sharing?.enabled === false} onClick={() => onShareAgent(selectedAgent.agent!)}>分享 A2A…</button>
                  )}
                  <button type="button" disabled={busy || restarting || revokingId !== null} onClick={() => { void refreshInvites(); void refreshInboundPolicy() }}>刷新</button>
                </div>
              </div>

              {sharing && (!sharing.enabled || discovery === "offline" || discovery === "unavailable" || discovery === "off") && (
                <div className="network-guidance">
                  <span>{!sharing.enabled ? "请在网络设置中开启局域网共享，保存并重启 VoxLoom 后再分享。" :
                    discovery === "offline" ? "暂时没有可用的局域网，连接恢复后会自动更新。" :
                    discovery === "unavailable" ? "暂时无法自动发现。请检查本地网络权限，或重新分享当前地址。" :
                    "监听尚未就绪，请检查共享设置或重启 VoxLoom。"}</span>
                  <button type="button" onClick={() => chooseSection("settings")}>检查设置</button>
                </div>
              )}
              <section className="network-inbound-policy" aria-label="外部消息汇入主对话">
                <div className="network-inbound-policy-head">
                  <div className="network-inbound-policy-title">
                    <strong>外部消息汇入主对话</strong>
                    <span className="chip">
                      {selectedAgent.modeSource === "override" ? "本 Agent 独立配置" : "跟随全局默认"}
                    </span>
                  </div>
                  {selectedAgent.modeSource === "override" && policySupported && (
                    <button
                      type="button"
                      className="network-row-btn"
                      disabled={policyBusy || restarting || inboundPolicy === null}
                      onClick={() => { void updateInboundPolicy({ agentId: selectedAgent.agentId, mode: null }) }}
                    >
                      恢复跟随全局
                    </button>
                  )}
                </div>
                {inboundPolicy?.status === "unsupported" ? (
                  <p className="network-inline-note">{inboundPolicy.reason}</p>
                ) : (
                  <div className="network-mode-group" role="radiogroup" aria-label={`${selectedAgent.name} 外部消息汇入主对话`}>
                    {A2A_INBOUND_MODE_OPTIONS.map((opt) => {
                      const checked = selectedAgent.effectiveMode === opt.mode
                      return (
                        <button
                          key={opt.mode}
                          type="button"
                          role="radio"
                          aria-checked={checked}
                          className={`network-mode-option${checked ? " is-active" : ""}`}
                          disabled={policyBusy || restarting || inboundPolicy === null}
                          onClick={() => {
                            if (checked && selectedAgent.modeSource === "override") return
                            void updateInboundPolicy({ agentId: selectedAgent.agentId, mode: opt.mode })
                          }}
                        >
                          <span className="network-mode-label">
                            {opt.label}{opt.mode === "context" ? "（默认）" : ""}
                          </span>
                          <span className="network-mode-desc">{opt.description}</span>
                        </button>
                      )
                    })}
                  </div>
                )}
              </section>

              <div className="network-detail-toolbar">
                <label className="network-inline-toggle">
                  <input type="checkbox" checked={onlyActiveInvites} onChange={(event) => setOnlyActiveInvites(event.target.checked)} />
                  <span>仅显示活跃邀请{hiddenInviteCount > 0 ? `（已隐藏 ${hiddenInviteCount} 条历史记录）` : ""}</span>
                </label>
                <span className="muted">
                  {selectedAgent.effectiveMode === "thread"
                    ? "已由上方统一开启「直接进入主对话」（包含未来新签发邀请）"
                    : selectedAgent.effectiveMode === "inbox_only"
                      ? "当前仅记录在「外部动态」，不会进入主对话"
                      : "按最近使用排序 · 如只想放行个别调用方实时唤醒，可在下方单条勾选"}
                </span>
              </div>

              {invitesError !== null && <p className="note warn" role="alert">{invitesError} <button onClick={() => void refreshInvites()}>重新读取</button></p>}
              {invites === null && invitesError === null && <p className="muted">正在读取 A2A 邀请…</p>}
              {invites?.status === "unsupported" && <p className="muted">{invites.reason}</p>}

              {invites?.status === "ok" && visibleInvites.length === 0 && (
                <div className="network-empty-box">
                  <p className="muted">
                    {selectedAgent.invites.length === 0
                      ? `「${selectedAgent.name}」还没有对外签发过 A2A 邀请。`
                      : `「${selectedAgent.name}」目前没有活跃邀请（可取消勾选「仅显示活跃邀请」查看历史记录）。`}
                  </p>
                  {hiddenInviteCount > 0 && <button onClick={() => setOnlyActiveInvites(false)}>查看历史邀请</button>}
                </div>
              )}

              {invites?.status === "ok" && visibleInvites.length > 0 && (
                <ul className="network-invite-list" aria-label={`A2A invites for ${selectedAgent.name}`}>
                  {visibleInvites.map((invite) => {
                    const statusName = inviteStatus(invite, now)
                    const stateLabel = statusName === "revoked" ? "已撤销" : statusName === "expired" ? "已过期" : "活跃"
                    const labelDraft = inviteLabelDrafts[invite.tokenId] ?? invite.label ?? ""
                    const labelDirty = labelDraft.trim() !== (invite.label ?? "")
                    const inviteBusy = updatingInviteId !== null || revokingId !== null || busy || restarting
                    return (
                      <li className={`network-invite-row${statusName !== "active" ? " is-inactive" : ""}`} key={invite.tokenId}>
                        <div className="network-invite-main">
                          <span className={`chip${statusName === "active" ? " network-chip-active" : ""}`}>{stateLabel}</span>
                          {invite.revokedAt === null ? (
                            <>
                              <input
                                type="text"
                                className="network-label-input"
                                aria-label={`${selectedAgent.name} 的邀请备注，签发于 ${new Date(invite.createdAt).toLocaleString()}`}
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
                                className={`network-wake-toggle${selectedAgent.effectiveMode !== "context" ? " is-overridden" : ""}`}
                                title={selectedAgent.effectiveMode === "thread"
                                  ? "已由上方「直接进入主对话」统一开启，无需逐条勾选。"
                                  : selectedAgent.effectiveMode === "inbox_only"
                                    ? "当前为「仅记录在外部动态」，不会触发主对话唤醒。"
                                    : "开启后，该调用方每次 A2A 调用结束时会自动在主对话里唤醒本 Agent 汇报与消化（默认关闭）。"}
                              >
                                <input
                                  type="checkbox"
                                  checked={selectedAgent.effectiveMode === "thread" ? true : selectedAgent.effectiveMode === "inbox_only" ? false : invite.wakeOnInbound}
                                  disabled={inviteBusy || selectedAgent.effectiveMode !== "context"}
                                  onChange={(event) => { void updateInvite(invite.tokenId, { wakeOnInbound: event.target.checked }) }}
                                />
                                <span>
                                  {selectedAgent.effectiveMode === "thread"
                                    ? "自动唤醒（已统一开启）"
                                    : selectedAgent.effectiveMode === "inbox_only"
                                      ? "自动唤醒（已隔离）"
                                      : "自动唤醒"}
                                </span>
                              </label>
                              <button
                                type="button"
                                className="network-row-btn network-revoke-btn"
                                disabled={revokingId !== null || updatingInviteId !== null || busy || restarting}
                                onClick={() => setPendingRevoke(invite.tokenId)}
                              >
                                {revokingId === invite.tokenId ? "撤销中…" : "撤销"}
                              </button>
                            </>
                          ) : (
                            <span className="muted">{invite.label ?? "未命名调用方"}</span>
                          )}
                        </div>
                        {pendingRevoke === invite.tokenId && invite.revokedAt === null && (
                          <div className="choices" role="group" aria-label="撤销邀请">
                            <span>撤销「{invite.label || selectedAgent.name}」的邀请？使用此连接的人将失去访问权限。</span>
                            <button onClick={() => setPendingRevoke(null)}>取消</button>
                            <button className="danger" disabled={inviteBusy} onClick={() => void revokeInvite(invite.tokenId)}>确认撤销</button>
                          </div>
                        )}
                        <div className="network-invite-meta muted">
                          <span>签发于 {new Date(invite.createdAt).toLocaleString()}</span>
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

          {section === "servers" && (
            <div className="network-detail-stack">
              <form className="card form" onSubmit={(event) => { event.preventDefault(); void addServer() }} aria-label="Run bots on another machine">
                <p className="card-title">通过 SSH 部署远程 Flybots 引擎</p>
                <p className="muted">仅当需要在远程机器上部署独立的 VoxLoom 引擎并常驻运行 Agent 时才需添加（需免密 SSH 登录）。普通本机 Agent 可直接通过 SSH 访问任何能连通的远程机器干活，无需在此配置。</p>
                <label>主机<input type="text" value={serverHost} placeholder="devbox or me@devbox.example.com" autoComplete="off" spellCheck={false} onChange={(event) => setServerHost(event.target.value)} /></label>
                {serverMessage !== null && <p className={`note ${serverMessage.tone === "warn" ? "warn" : ""}`} role={serverMessage.tone === "warn" ? "alert" : "status"}>{serverMessage.text}</p>}
                <div className="choices"><button type="submit" className="primary" disabled={busy || serverHost.trim() === ""}>添加机器…</button></div>
                <p className="muted">确认后，Flybots 会通过 SSH 双向同步 Agent 名片。委派任务给对方 Agent 即可使用那台机器的 MCP 服务。</p>
              </form>

              {remoteServers.length > 0 && <PeerConnections bots={bots} />}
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
                          <button onClick={() => { void window.flybots.retrySidecar(bot.id) }}>重新连接</button>
                          {status?.servers?.[bot.id]?.collaboration === false && <button disabled={busy} onClick={() => { if (bot.server) void addServer(bot.server) }}>开启 Agent 协作</button>}
                          {confirming === bot.id
                            ? <><span className="muted">断开与「{bot.name}」的连接？Agent 将保留在远程机器上。</span><button className="danger" onClick={() => void remove(bot.id)}>确认移除</button><button onClick={() => setConfirming(null)}>取消</button></>
                            : <button onClick={() => setConfirming(bot.id)}>移除</button>}
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {section === "external" && (
            <div className="network-detail-stack">
              <div className="network-add">
                <div><h2>来自其他人的 Agent</h2>
                  <p className="muted">已有连接换了地址？重新导入同一身份的分享，或请对方重新分享。</p>
                </div>
                <div className="choices">
                  {onImport && <button className="primary" disabled={busy || migrating} onClick={onImport}>导入 Agent…</button>}
                  <button type="button" disabled={busy || migrating || keyDisabled} onClick={async () => {
                    setBusy(true)
                    setPasteNotice(null)
                    const result = await window.flybots.importA2a()
                    setBusy(false)
                    if (result.ok) {
                      setTests(current => { const next = { ...current }; delete next[result.value.id]; return next })
                      setPasteNotice({ error: false, message: `已保存「${result.value.name}」的连接。可以测试连接或打开会话。` })
                      await refreshBots()
                    } else setPasteNotice({ error: true, message: result.error.message })
                  }}>粘贴直连链接</button>
                </div>
              </div>
              {keyStorage === "unavailable" && <p className="note warn">系统密钥存储不可用，请先解锁钥匙串再粘贴连接。</p>}
              {pasteNotice && <p className={pasteNotice.error ? "note warn" : "note"} role={pasteNotice.error ? "alert" : "status"}>{pasteNotice.message}</p>}
              {connectionCount === 0 && <div className="network-empty-box">尚未添加外部 Agent。收到名片时，请到「联系人」发送申请。</div>}
              {imported.length > 0 && <ul className="bot-list" aria-label="已导入的 A2A Agent">
                {imported.map(agent => (
                  <li key={agent.ref} className="card network-agent">
                    <AgentAvatar icon={builtinAgentIcon(agent.icon, agent.ref)} />
                    <div><strong>{agent.name}</strong> <span className="chip">VoxLoom · A2A</span>
                      {!agent.callable && <p className="muted">{agent.callableReason ?? "暂不可用，请检查授权。"}</p>}
                    </div>
                    {onOpenBot && <button disabled={!agent.callable} onClick={() => onOpenBot("voxloom", agent.ref)}>打开会话</button>}
                  </li>
                ))}
              </ul>}

              {externalBots.length > 0 && (
                <ul className="bot-list" aria-label="Connected external A2A Agents">
                  {externalBots.map((bot) => {
                    const test = tests[bot.id]
                    const shown = test === undefined || test === "running" ? null : describeTest(test)
                    return (
                      <li className="card" key={bot.id}>
                        <div className="network-agent">
                          <AgentAvatar icon={builtinAgentIcon(undefined, bot.id)} />
                          <strong>{bot.name}</strong>
                          <span className="chip">{test === "running" ? "测试中…" : test ? test.ok ? "上次测试成功" : "测试失败" : bot.problem ? "需检查" : "已保存 · A2A"}</span>
                          {onOpenBot && <button onClick={() => onOpenBot(bot.id)}>打开会话</button>}
                        </div>
                        <details className="network-extra"><summary>连接详情</summary>
                        {bot.host !== undefined && <p className="muted">{bot.host} · {bot.hasKey ? "密钥已加密保存" : "无密钥"}</p>}
                        {describeCapabilities(bot) !== "" && <p className="muted">{describeCapabilities(bot)}</p>}
                        </details>
                        {bot.problem !== undefined && <p className="note warn">{bot.problem}</p>}
                        {shown !== null && <p className={`note ${shown.tone === "bad" ? "warn" : ""}`} role="status">{shown.text}</p>}
                        {bot.collabGrant === true && (
                          <p className="note" role="status">所有 Qoder 连接均可免逐条确认与本机 Agent 通信，重启后仍生效。 <button onClick={() => void revokeCollab(bot.id)}>撤销桌面授权</button></p>
                        )}
                        {bot.removable && (
                          <div className="choices">
                            <button disabled={test === "running"} onClick={() => void testBot(bot.id)}>{test === "running" ? "测试中…" : "测试连接"}</button>
                            {confirming === bot.id
                              ? <><span className="muted">移除「{bot.name}」{bot.hasKey ? "及其密钥" : ""}？</span><button className="danger" onClick={() => void remove(bot.id)}>确认移除</button><button onClick={() => setConfirming(null)}>取消</button></>
                              : <button onClick={() => setConfirming(bot.id)}>移除</button>}
                          </div>
                        )}
                      </li>
                    )
                  })}
                </ul>
              )}

              {acpBots.length > 0 && (
                <section className="card" aria-label="Legacy standalone ACP agents">
                  <p className="card-title">旧版独立 ACP 连接</p>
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
                            <button disabled={test === "running"} onClick={() => void testBot(bot.id)}>{test === "running" ? "测试中…" : "测试连接"}</button>
                            {confirming === bot.id
                              ? <><span className="muted">移除「{bot.name}」？</span><button className="danger" onClick={() => void remove(bot.id)}>确认移除</button><button onClick={() => setConfirming(null)}>取消</button></>
                              : <button onClick={() => setConfirming(bot.id)}>移除</button>}
                          </div>
                        </li>
                      )
                    })}
                  </ul>
                </section>
              )}

              {((externalBots.length > 0 && canFirstClassImport) || migrateResult !== null || migrateError !== null) && (
                <details className="card" aria-label="Migrate legacy external A2A bots">
                  <summary>将独立 A2A 连接迁移到 VoxLoom</summary>
                  {externalBots.length > 0 && (
                    <p className="muted">
                      将 {externalBots.length} 条独立连接转为本机 VoxLoom 管理的 Agent，密钥也会迁移至引擎。
                    </p>
                  )}
                  {migrateError !== null && <p className="note warn" role="alert">{migrateError}</p>}
                  {migrateResult !== null && (
                    <>
                      <p className="note" role="status">
                        已迁移 {migrateResult.migrated} 个 Agent。
                        {migrateResult.failed.length > 0 ? `另有 ${migrateResult.failed.length} 个失败，已保留原连接。` : ""}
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
                        {migrating ? "迁移中…" : `迁移 ${externalBots.length} 条连接`}
                      </button>
                    </div>
                  )}
                </details>
              )}

              <details className="card advanced" onToggle={event => {
                if (!event.currentTarget.open) {
                  setForm(current => ({ ...current, key: "" }))
                  setShowKey(false)
                }
              }}>
                <summary>手动添加独立 A2A 连接（高级）</summary>
                <form className="form" onSubmit={(event) => { event.preventDefault(); void addExternalBot() }} aria-label="Add an A2A Agent">
                  <label>名称<input type="text" value={form.name} maxLength={80} autoComplete="off" onChange={(event) => setForm({ ...form, name: event.target.value })} /></label>
                  <label>Agent 地址<input type="text" value={form.agentUrl} placeholder="https://host/a2a/agents/ID" autoComplete="off" spellCheck={false} onChange={(event) => setForm({ ...form, agentUrl: event.target.value })} /></label>
                  <div className="field">
                    <label htmlFor={keyInputId}>密钥（可选）</label>
                    <div className="secret-input-row">
                      <input id={keyInputId} type={showKey ? "text" : "password"} className={showKey ? "secret-text" : undefined} value={form.key} autoComplete="off" spellCheck={false} disabled={keyDisabled} onChange={(event) => setForm({ ...form, key: event.target.value })} />
                      <button type="button" className="quiet secret-toggle" disabled={keyDisabled} aria-pressed={showKey} aria-label={showKey ? "隐藏密钥" : "显示密钥"} onClick={() => setShowKey((v) => !v)}>{showKey ? "隐藏" : "显示"}</button>
                    </div>
                  </div>
                  {keyStorage === "unavailable" && <p className="note warn">系统密钥存储不可用。请先解锁钥匙串或启动 Linux 密钥环，也可添加无需密钥的 Agent。</p>}
                  <p className="muted">仅接受 HTTPS 地址，本机可用 HTTP。密钥由系统加密保存，只会发送到指定地址。</p>
                  {formError !== null && <p className="note warn" role="alert">{formError}</p>}
                  {formTest !== null && <p className={`note ${formTest.ok ? "" : "warn"}`} role="status">{describeTest(formTest).text}</p>}
                  <div className="choices">
                    <button type="button" disabled={busy} onClick={() => void testForm()}>测试连接</button>
                    <button type="submit" className="primary" disabled={busy}>添加连接</button>
                  </div>
                </form>
              </details>
            </div>
          )}
        </section>
      </div>
    </div>
  )
}
