import { useCallback, useEffect, useRef, useState } from "react"
import type { BotView, PeerConnectionsView, Result } from "../../shared/model.ts"
import { SettingsGroup, SettingsRow } from "./SettingsKit.tsx"

export function PeerConnections({ bots }: { bots: readonly BotView[] }) {
  const [view, setView] = useState<PeerConnectionsView | null>(null)
  const [busy, setBusy] = useState(false)
  const [readError, setReadError] = useState("")
  const [actionError, setActionError] = useState("")
  const generation = useRef(0)
  const pending = useRef(false)
  const reload = useCallback(async () => {
    const id = ++generation.current
    try {
      const result = await window.flybots.peerConnections()
      if (generation.current !== id) return
      if (result.ok) { setView(result.value); setReadError("") }
      else setReadError(result.error.message)
    } catch {
      if (generation.current === id) setReadError("没有读取到协作连接，请刷新重试。")
    }
  }, [])
  const servers = bots.filter(bot => bot.server !== undefined)
  const catalogKey = bots.map(bot => bot.id).join("|")
  useEffect(() => {
    void reload()
    return () => { generation.current++ }
  }, [reload, catalogKey])
  const monitoring = view?.serverPairs.some(pair => pair.enabled) || view?.qca.some(row => row.serverId !== null)
  useEffect(() => {
    if (!monitoring) return
    const timer = setInterval(() => { if (!document.hidden) void reload() }, 5000)
    return () => clearInterval(timer)
  }, [reload, monitoring])

  async function change(call: () => Promise<Result<null>>) {
    if (pending.current) return
    pending.current = true
    setBusy(true)
    setActionError("")
    try {
      const result = await call()
      if (!result.ok) setActionError(result.error.message)
      await reload()
    } catch {
      setActionError("连接没有改成功。刷新后看看现在的状态，再试一次。")
    } finally {
      pending.current = false
      setBusy(false)
    }
  }
  const name = (id: string) => {
    const bot = bots.find(row => row.id === id)
    if (!bot) return "不可用的连接"
    return bot.server && bot.name !== bot.server ? `${bot.name} (${bot.server})` : bot.name
  }
  if (!readError && !(view?.serverPairs.length || view?.qca.length)) return null
  return <SettingsGroup title="Agent 协作" hint="让不同主机上的 Agent 互相委托任务。" action={<button type="button" onClick={() => void reload()}>刷新</button>}>
    {readError && <p className="settings-note note warn" role="alert">{readError}</p>}
    {actionError && <p className="settings-note note warn" role="alert">{actionError}</p>}
    {view?.serverPairs.map(pair => {
      const label = `${name(pair.firstBotId)} ↔ ${name(pair.secondBotId)}`
      const state = { off: "没有连接", connecting: "正在连接…", ready: "已连接", failed: "需要处理" }[pair.state]
      return <SettingsRow key={pair.firstBotId + "|" + pair.secondBotId} title={label} detail={<span role="status">{state}{pair.reason && ` · ${pair.reason}`}</span>} control={
        <button type="button" disabled={busy} aria-label={`${pair.enabled ? "断开" : "连接"} ${label}`}
          onClick={() => void change(() => window.flybots.setServerPeerPair({ firstBotId: pair.firstBotId, secondBotId: pair.secondBotId, enabled: !pair.enabled }))}>
          {pair.enabled ? "断开" : "连接…"}
        </button>} />
    })}
    {view?.qca.map(row => {
      const selectHost = (id: string | null) => change(() => window.flybots.setQcaPeerHost({ botId: row.botId, serverId: id }))
      return <SettingsRow key={row.botId} title={row.label} detail={row.serverId === null ? "协作时用的电脑" : <span role="status">{row.ready ? "已就绪，可以互相委托任务" : row.reason ?? "正在等主机登记这个 Qoder 连接"}</span>} control={<>
        <select aria-label={`${row.label} 协作时用的电脑`} value={row.serverId ?? ""} disabled={busy} onChange={e => void selectHost(e.target.value || null)}>
          <option value="">这台电脑</option>
          {servers.map(server => <option key={server.id} value={server.id}>{name(server.id)}</option>)}
        </select>
        {row.serverId !== null && !row.ready && <button type="button" disabled={busy} onClick={() => void selectHost(row.serverId)}>检查连接…</button>}
      </>} />
    })}
  </SettingsGroup>
}
