import { useEffect, useRef, useState } from "react"
import { enginesKey, type A2aInboundPolicyOutcome, type A2aInboundPolicyPatchView, type AgentView, type AppStatus, type BotView, type Result, type SettingsView } from "../../shared/model.ts"
import type { SettingsPatch } from "../../shared/ipc.ts"
import { lanState, relayState } from "../state/network-form.ts"
import { NetworkConnections } from "./NetworkConnections.tsx"
import { NetworkSettings } from "./NetworkSettings.tsx"
import { NetworkSharing } from "./NetworkSharing.tsx"
import { FeedbackLine, Segments, SettingsFrame, type Feedback } from "./SettingsKit.tsx"

type Section = "mine" | "external" | "settings"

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

/** 分享与网络: who may reach my Agents, whose Agents I added, and how this computer is reached. */
export function NetworkPage({ initialSection = "mine", status, bots, agents = [], invitesRefreshKey = 0, readBots, onAgentsChanged, onShareAgent, onOpenContacts, onOpenBot, onImport, onCreateAgent, sharingNotice }: Props) {
  const [section, setSection] = useState<Section>(initialSection)
  const [settings, setSettings] = useState<SettingsView | null>(null)
  const [settingsError, setSettingsError] = useState<string | null>(null)
  const [listError, setListError] = useState<string | null>(null)
  const [policy, setPolicy] = useState<A2aInboundPolicyOutcome | null>(null)
  const [policyError, setPolicyError] = useState<string | null>(null)
  const [policyBusy, setPolicyBusy] = useState(false)
  const [busy, setBusy] = useState(false)
  const [restarting, setRestarting] = useState(false)
  const [unapplied, setUnapplied] = useState(false)
  const [restarted, setRestarted] = useState<Feedback | null>(null)
  const settingsRead = useRef(0)
  const policyRead = useRef(0)

  const refreshBots = async (): Promise<void> => {
    const result = await readBots()
    setListError(result.ok ? null : result.error.message)
  }
  const refreshSettings = async (): Promise<void> => {
    const read = ++settingsRead.current
    const result = await window.flybots.getSettings()
    if (read !== settingsRead.current) return
    if (result.ok) setSettings(result.value)
    setSettingsError(result.ok ? null : result.error.message)
  }
  const refreshPolicy = async (): Promise<void> => {
    const read = ++policyRead.current
    const result = await window.flybots.getA2aInboundPolicy("voxloom")
    if (read !== policyRead.current) return
    if (result.ok) setPolicy(result.value)
    setPolicyError(result.ok ? null : result.error.message)
  }
  const changePolicy = async (patch: A2aInboundPolicyPatchView): Promise<void> => {
    setPolicyBusy(true); setPolicyError(null)
    const result = await window.flybots.setA2aInboundPolicy("voxloom", patch)
    policyRead.current++
    setPolicyBusy(false)
    if (result.ok) setPolicy({ status: "ok", policy: result.value }); else setPolicyError(result.error.message)
  }
  const save = async (patch: SettingsPatch): Promise<string | null> => {
    setBusy(true); setRestarted(null)
    const result = await window.flybots.updateSettings(patch)
    settingsRead.current++
    setBusy(false)
    if (!result.ok) return result.error.message
    setSettings(result.value)
    setUnapplied(true)
    return null
  }
  const restart = async (): Promise<void> => {
    setRestarting(true); setRestarted(null)
    const result = await window.flybots.restartSidecar()
    setRestarting(false)
    if (!result.ok) { setRestarted({ tone: "warn", text: result.error.message }); return }
    setUnapplied(false)
    setRestarted({ tone: "ok", text: "VoxLoom 已重启，网络设置已生效。" })
    await refreshSettings()
  }

  const applyRelay = async (p2pRelay: NonNullable<SettingsPatch["p2pRelay"]>): Promise<string | null> => {
    setBusy(true); setRestarted(null)
    const saved = await window.flybots.updateSettings({ p2pRelay })
    settingsRead.current++
    if (!saved.ok) { setBusy(false); return saved.error.message }
    setSettings(saved.value)
    setUnapplied(true)
    setBusy(false)
    setRestarting(true)
    const result = await window.flybots.restartSidecar()
    setRestarting(false)
    if (!result.ok) {
      setRestarted({ tone: "warn", text: `设置已保存，但自动重启失败：${result.error.message}` })
      return null
    }
    setUnapplied(false)
    setRestarted({ tone: "ok", text: "中转设置已生效。" })
    await refreshSettings()
    return null
  }
  const engines = enginesKey(status)
  useEffect(() => { void refreshSettings() }, [])
  useEffect(() => { void refreshBots(); void refreshPolicy() }, [engines, invitesRefreshKey])
  // While something listens, its state is read again; the forms keep what was typed on their own.
  const live = settings !== null && (settings.a2aSharing.enabled || settings.p2pRelay?.enabled === true || settings.p2pRelay?.configured === true)
  useEffect(() => {
    if (busy || restarting || !live) return
    const refresh = (): void => { if (!document.hidden) void refreshSettings() }
    const interval = setInterval(refresh, 5000)
    document.addEventListener("visibilitychange", refresh)
    return () => { clearInterval(interval); document.removeEventListener("visibilitychange", refresh) }
  }, [live, busy, restarting, engines])

  const imported = agents.filter((agent) => agent.kind === "a2a")
  const external = bots.filter((bot) => bot.kind === "a2a")
  const legacy = bots.filter((bot) => bot.kind === "acp")
  const added = imported.length + external.length + legacy.length
  const waiting = settings !== null && (unapplied || lanState(settings.a2aSharing).restart || relayState(settings.p2pRelay).restart)
  const problems = [[settingsError, refreshSettings], [listError, refreshBots], [policyError, refreshPolicy]] as const
  return (
    <SettingsFrame title="分享与网络" wide>
      <Segments<Section> label="分享与网络" value={section} onChange={setSection} options={[
        { value: "mine", label: "我的分享" }, { value: "external", label: added === 0 ? "已添加" : `已添加 ${added}` }, { value: "settings", label: "网络设置" },
      ]} />
      {problems.map(([message, retry], index) => message !== null && <p key={index} className="settings-banner warn" role="alert">{message} <button type="button" onClick={() => void retry()}>重试</button></p>)}
      {sharingNotice && <FeedbackLine feedback={{ tone: sharingNotice.error ? "warn" : "ok", text: sharingNotice.message }} />}
      <FeedbackLine feedback={restarted} />
      {(waiting || restarting) && <p className="settings-banner is-row" role="status"><span>网络设置已保存，重启 VoxLoom 后生效。</span><button type="button" className="primary" disabled={busy || restarting} onClick={() => void restart()}>{restarting ? "正在重启…" : "重启"}</button></p>}
      {section === "mine" && <NetworkSharing agents={agents} refreshKey={`${engines}|${invitesRefreshKey}`} sharing={settings?.a2aSharing} policy={policy} busy={busy || restarting || policyBusy || sharingNotice?.error === false}
        onMode={(agentId, mode) => void changePolicy({ agentId, mode })} onShare={onShareAgent} onCreateAgent={onCreateAgent} onOpenSettings={() => setSection("settings")} onAddOther={() => setSection("external")} />}
      {section === "external" && <NetworkConnections imported={imported} external={external} legacy={legacy} keyStorage={settings?.keyStorage} canMigrate={bots.find((bot) => bot.id === "voxloom")?.capabilities?.a2aImport === true} busy={busy || restarting}
        onChanged={refreshBots} onAgentsChanged={onAgentsChanged} onOpenBot={onOpenBot} onImport={onImport} />}
      {/* Mounted while another tab is shown: what was typed survives a look there. */}
      <div hidden={section !== "settings"}><NetworkSettings settings={settings} busy={busy || restarting} save={save} applyRelay={applyRelay} policy={policy} policyBusy={policyBusy} onDefaultMode={(defaultMode) => void changePolicy({ defaultMode })} onOpenContacts={onOpenContacts} /></div>
    </SettingsFrame>
  )
}
