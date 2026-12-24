import { useState } from "react"
import { statusFor, type AppStatus, type BotView, type ComputersView, type Result, type SidecarView } from "../../shared/model.ts"
import { parseRemoteHost, REMOTE_HOST_HINT } from "../../shared/remote-host.ts"
import { Icon } from "../../shared/Icon.tsx"
import { PeerConnections } from "./PeerConnections.tsx"

/** The id of the VoxLoom of the computer Flybots runs on. */
const THIS_COMPUTER = "voxloom"

type Tone = "ok" | "busy" | "bad" | "off"

/** A computer's engine in a few words, with the reason when there is something to do about it. */
export function computerState(sidecar: SidecarView | undefined): { tone: Tone; text: string; detail?: string } {
  const local = sidecar?.remote === undefined
  switch (sidecar?.state) {
    case "running": return { tone: "ok", text: "运行中" }
    case "attached": return { tone: "ok", text: "已连接" }
    case "starting":
      if (sidecar.step === "installing") return { tone: "busy", text: "正在安装引擎，首次需要一点时间…" }
      return sidecar.reason === undefined ? { tone: "busy", text: local ? "正在启动…" : "正在连接…" } : { tone: "busy", text: local ? "正在重新启动…" : "正在重新连接…", detail: sidecar.reason.replace(/^restarting after: /u, "") }
    case "failed": return { tone: "bad", text: local ? "启动失败" : "连接失败", ...(sidecar.reason === undefined ? {} : { detail: sidecar.reason }) }
    case "not_installed": return { tone: "bad", text: "这个 Flybots 没有附带引擎", detail: "请安装完整的 Flybots 安装包后重试。" }
    case "already_running_elsewhere": return { tone: "bad", text: "正被另一个 Flybots 使用", detail: "先关闭另一个 Flybots，再把这台设为主电脑，之后多台电脑就可以同时连接它。" }
    case "stopped": return { tone: "off", text: "未连接" }
    default: return { tone: "busy", text: "正在读取…" }
  }
}

const PLATFORMS: Record<string, string> = { darwin: "macOS", linux: "Linux" }

/** Whether the main computer's Agents may work on this one, in words. */
export function accessState(view: ComputersView): { tone: Tone; text: string; detail?: string } | null {
  if (!view.supported) return { tone: "off", text: "主电脑上的引擎版本较旧，还不能操作其他电脑", detail: "在主电脑那一行选择“移除”，再选“停止并移除”，然后重新添加，就会换成新版引擎。Agent 和对话会保留。" }
  switch (view.self.state) {
    case "main": return null
    case "off": return { tone: "off", text: "Agent 不能操作这台电脑" }
    case "connected": return { tone: "ok", text: "Agent 可以操作这台电脑" }
    default: return { tone: "busy", text: "正在接入主电脑…", ...(view.self.detail === undefined ? {} : { detail: view.self.detail }) }
  }
}

interface Props { status: AppStatus | null; bots: readonly BotView[]; onChanged(): Promise<void> }

/** The computers of this person: which one is the main one (account, conversations and memory live there), and the others Flybots can use. */
export function ComputersPanel({ status, bots, onChanged }: Props) {
  const [host, setHost] = useState("")
  const [asHome, setAsHome] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [confirming, setConfirming] = useState<string | null>(null)

  const servers = bots.filter((bot) => bot.server !== undefined)
  const homeId = status?.homeBotId ?? THIS_COMPUTER
  const home = servers.find((bot) => bot.id === homeId)

  const act = async (call: () => Promise<Result<unknown>>): Promise<boolean> => {
    setBusy(true); setMessage(null); setConfirming(null)
    const result = await call()
    setBusy(false)
    // A dialog the user answered with "cancel" is not a problem to report.
    if (!result.ok && result.error.code !== "not_granted") setMessage(result.error.message)
    await onChanged()
    return result.ok
  }

  const add = async (destination: string, home: boolean): Promise<void> => {
    const parsed = parseRemoteHost(destination)
    if (parsed === null) { setMessage(REMOTE_HOST_HINT); return }
    if (await act(() => window.flybots.addServer({ host: parsed, ...(home ? { home: true as const } : {}) }))) { setHost(""); setAsHome(false) }
  }

  const computers = home === undefined ? undefined : status?.computers
  const access = computers === undefined ? null : accessState(computers)
  const others = computers?.computers.filter((computer) => computer.id !== computers.selfId) ?? []

  const row = (id: string, name: string, address: string, extra?: BotView) => {
    const server = status?.servers?.[id]
    const state = computerState((extra === undefined ? status : statusFor(status, id))?.sidecar)
    const main = id === homeId
    const problem = server?.collaborationProblem ?? (state.tone === "ok" && server?.login === "not_logged_in" ? "已连上，但没有拿到登录凭据。请重新连接；如果一直这样，移除后再添加一次。" : undefined)
    return (
      <li className={`computer-row${main ? " is-main" : ""}`} key={id} data-computer={id}>
        <span className="computer-icon"><Icon name="monitor" size={20} /></span>
        <div className="computer-body">
          <p className="computer-name">{name}{main && <span className="computer-main">主电脑</span>}{server?.resident === true && <span className="chip">常驻</span>}</p>
          <p className="computer-meta"><span className={`computer-dot is-${state.tone}`} aria-hidden="true" /><span role="status">{state.text}</span><span aria-hidden="true">·</span><span>{address}</span></p>
          {state.detail !== undefined && <p className="computer-detail">{state.detail}</p>}
          {extra === undefined && access !== null && <>
            <p className="computer-meta" data-computer-access=""><span className={`computer-dot is-${access.tone}`} aria-hidden="true" /><span role="status">{access.text}</span></p>
            {access.detail !== undefined && <p className="computer-detail">{access.detail}</p>}
          </>}
          {problem !== undefined && <p className="computer-detail">{problem}</p>}
          {confirming === id && extra !== undefined && (
            <div className="computer-confirm" role="group" aria-label={`移除 ${name}`}>
              <span>{server?.resident === true
                ? `移除后，${name} 上的引擎会继续运行，其他电脑不受影响。也可以让它彻底停止。`
                : `断开与 ${name} 的连接？那里的 Agent 和对话会保留，重新添加后恢复。`}</span>
              <div className="choices">
                <button type="button" onClick={() => setConfirming(null)}>取消</button>
                <button type="button" className={server?.resident === true ? "" : "danger"} disabled={busy} onClick={() => void act(() => window.flybots.removeBot(id))}>仅从列表移除</button>
                {server?.resident === true && <button type="button" className="danger" disabled={busy} onClick={() => void act(() => window.flybots.stopResidentEngine(id))}>停止并移除…</button>}
              </div>
            </div>
          )}
        </div>
        <div className="computer-actions">
          {extra === undefined && computers?.supported === true && computers.self.state === "off" && <button type="button" className="primary" disabled={busy} onClick={() => void act(() => window.flybots.setComputerAccess(true))}>允许 Agent 操作…</button>}
          {extra === undefined && (computers?.self.state === "connected" || computers?.self.state === "connecting") && <button type="button" disabled={busy} onClick={() => void act(() => window.flybots.setComputerAccess(false))}>停止操作</button>}
          {!main && <button type="button" disabled={busy} aria-label={`把 ${name} 设为主电脑`} onClick={() => void act(() => window.flybots.setMainComputer(id))}>设为主电脑{extra !== undefined && server?.resident !== true ? "…" : ""}</button>}
          {extra !== undefined && <>
            {server?.collaboration === false && server.resident !== true && <button type="button" disabled={busy} onClick={() => void add(address, false)}>开启 Agent 协作</button>}
            {(state.tone === "bad" || state.tone === "off" || problem !== undefined) && <button type="button" onClick={() => { void window.flybots.retrySidecar(id) }}>重新连接</button>}
            {extra.removable && confirming !== id && <button type="button" aria-label={`移除 ${name}`} onClick={() => setConfirming(id)}>移除</button>}
          </>}
        </div>
      </li>
    )
  }

  return (
    <div className="network-detail-stack computers">
      <section aria-labelledby="computers-title">
        <h2 id="computers-title">我的电脑</h2>
        <p className="muted">你的 Agent、对话和记忆保存在主电脑上。每台电脑都选同一台主电脑，看到的就是同一套内容。</p>
        <ul className="computer-list">
          {row(THIS_COMPUTER, "这台电脑", "Flybots 正在这里运行")}
          {servers.map((bot) => row(bot.id, bot.name, bot.server!, bot))}
        </ul>
        {others.length > 0 && <>
          <h3 id="attached-title">Agent 还能操作的电脑</h3>
          <ul className="computer-list" aria-labelledby="attached-title">
            {others.map((computer) => (
              <li className="computer-row" key={computer.id} data-attached={computer.id}>
                <span className="computer-icon"><Icon name="monitor" size={20} /></span>
                <div className="computer-body">
                  <p className="computer-name">{computer.name}</p>
                  <p className="computer-meta"><span className={`computer-dot is-${computer.connected ? "ok" : "off"}`} aria-hidden="true" /><span>{computer.connected ? "已连接" : "未连接，那台电脑打开 Flybots 后会自动连上"}</span><span aria-hidden="true">·</span><span>{PLATFORMS[computer.platform] ?? computer.platform}</span></p>
                </div>
                {!computer.connected && <div className="computer-actions"><button type="button" disabled={busy} aria-label={`移除 ${computer.name}`} title="不再使用这台电脑时，从列表里移除" onClick={() => void act(() => window.flybots.forgetComputer(computer.id))}>移除</button></div>}
              </li>
            ))}
          </ul>
          <p className="muted">在对话顶部可以选择现在用哪台电脑，Agent 会在那台电脑上读写文件和执行命令。</p>
        </>}
        {home !== undefined && <p className="muted">要在另一台电脑上接着用：在那台电脑的 Flybots 里打开这个页面，添加 <code>{home.server}</code> 并勾选“设为主电脑”。在 {home.name} 本机上也一样，需要能 SSH 登录自己。</p>}
      </section>

      {message !== null && <p className="note warn" role="alert">{message}</p>}

      <form className="computer-add" data-ime-anchor="" aria-label="添加电脑" onSubmit={(event) => { event.preventDefault(); void add(host, asHome) }}>
        <h2>添加电脑</h2>
        <p className="muted">填写你平时 <code>ssh</code> 登录它用的地址，需要免密登录，系统类型要与这台电脑一致。</p>
        <div className="computer-add-line">
          <input type="text" aria-label="SSH 地址" value={host} placeholder="devbox 或 me@devbox.example.com" autoComplete="off" spellCheck={false} onChange={(event) => setHost(event.target.value)} />
          <button type="submit" className="primary" disabled={busy || host.trim() === ""}>添加…</button>
        </div>
        <label className="computer-add-main">
          <input type="checkbox" checked={asHome} onChange={(event) => setAsHome(event.target.checked)} />
          <span>设为主电脑<small>引擎会一直在那里运行，关闭 Flybots 也不停止，多台电脑可以同时连接。</small></span>
        </label>
      </form>

      {servers.length > 0 && <PeerConnections bots={bots} />}
    </div>
  )
}
