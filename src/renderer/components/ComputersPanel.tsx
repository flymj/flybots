import { useEffect, useRef, useState } from "react"
import { enginesKey, statusFor, type AppStatus, type BotView, type ComputersView, type DesktopToolsView, type Result, type SidecarView } from "../../shared/model.ts"
import { parseRemoteHost, REMOTE_HOST_HINT } from "../../shared/remote-host.ts"
import { Icon } from "../../shared/Icon.tsx"
import { accountLost } from "../../shared/account-away.ts"
import { AccountBackupSection } from "./AccountAway.tsx"
import { AccountMergeSection } from "./AccountMerge.tsx"
import { AccountHostSection, CodeSignInForm, SignInCode, SignInForm } from "./AccountPanel.tsx"
import { PeerConnections } from "./PeerConnections.tsx"
import { Pill, SettingsDetails, SettingsFrame, SettingsGroup, SettingsRow } from "./SettingsKit.tsx"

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
      if (sidecar.step === "backup") return { tone: "busy", text: "正在备份旧版本的数据，完成后自动启动…" }
      return sidecar.reason === undefined ? { tone: "busy", text: local ? "正在启动…" : "正在连接…" } : { tone: "busy", text: local ? "正在重新启动…" : "正在重新连接…", detail: sidecar.reason.replace(/^restarting after: /u, "") }
    case "failed": return { tone: "bad", text: local ? "启动失败" : "连接失败", ...(sidecar.reason === undefined ? {} : { detail: sidecar.reason }) }
    case "not_installed": return { tone: "bad", text: "这个 Flybots 没有附带引擎", detail: "请安装完整的 Flybots 安装包后重试。" }
    case "already_running_elsewhere": return { tone: "bad", text: "正被另一个 Flybots 使用", detail: "先关闭另一个 Flybots 再试。" }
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

/** Whether Agents may operate this computer's apps and browser, in words. */
export function desktopToolsState(view: DesktopToolsView): { tone: Tone; text: string; detail?: string } {
  if (view.state === "missing") return { tone: "off", text: "这个 Flybots 没有附带所需的组件", detail: "请安装完整的 Flybots 安装包后重试。" }
  if (view.state === "off") return { tone: "off", text: "未开启" }
  return view.needsPermission === true ? { tone: "bad", text: "已开启，还不能操作应用", detail: "点“重新授权”，再在 macOS 弹出的窗口里打开“系统设置”，在“辅助功能”里允许 Flybots，这里会自动更新。更新 Flybots 后，系统设置里的开关可能显示已打开但不起作用，也要这样重新授权。浏览器不受影响。" } : { tone: "ok", text: "已开启" }
}

type Attached = ComputersView["computers"][number]
/** One of the account's computers in a few words. Only `connected` can be worked on now. */
export function attachedState(computer: Attached, now = Date.now()): { tone: Tone; text: string } {
  if (computer.connected) return { tone: "ok", text: "在线，Agent 可以操作" }
  if (!computer.access) return { tone: "off", text: "已登录，没有允许 Agent 操作" }
  const minutes = Math.floor((now - computer.lastSeenAt) / 60_000)
  const seen = computer.lastSeenAt === 0 ? "" : minutes < 2 ? "，刚刚离线" : minutes < 60 ? `，${minutes} 分钟前在线` : minutes < 1_440 ? `，${Math.floor(minutes / 60)} 小时前在线` : `，${Math.floor(minutes / 1_440)} 天前在线`
  return { tone: "off", text: `不在线${seen}` }
}

interface Props { status: AppStatus | null; bots: readonly BotView[]; onChanged(): Promise<void> }

/** The page “我的电脑”: the panel, and the list read again when an engine comes or goes. */
export function ComputersPage({ status, bots, readBots }: { status: AppStatus | null; bots: readonly BotView[]; readBots(): Promise<Result<BotView[]>> }) {
  const [problem, setProblem] = useState<string | null>(null)
  const refresh = async (): Promise<void> => {
    const result = await readBots()
    setProblem(result.ok ? null : result.error.message)
  }
  const engines = enginesKey(status)
  useEffect(() => { void refresh() }, [engines])
  return <SettingsFrame title="我的电脑" intro="你的 Agent、对话和记忆保存在主电脑上。每台电脑都登录到同一台主电脑，看到的就是同一套内容。">
    {problem !== null && <p className="settings-banner warn" role="alert">{problem} <button type="button" onClick={() => void refresh()}>重试</button></p>}
    <ComputersPanel status={status} bots={bots} onChanged={refresh} />
  </SettingsFrame>
}

/** The computers of this person: which one is the main one (account, conversations and memory live there), and the others Flybots can use. */
export function ComputersPanel({ status, bots, onChanged }: Props) {
  const [host, setHost] = useState("")
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [confirming, setConfirming] = useState<string | null>(null)

  const servers = bots.filter((bot) => bot.server !== undefined)
  // Letting others sign in starts the engine again. What is shown about that stays meanwhile, a new sign-in code included.
  const engineSeen = useRef(false)
  if (status?.sidecar.state === "running" || status?.sidecar.state === "attached") engineSeen.current = true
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
    if (await act(() => window.flybots.addServer({ host: parsed, ...(home ? { home: true as const } : {}) }))) setHost("")
  }

  const computers = status?.computers
  // On the main computer itself there is nothing to allow.
  const access = computers === undefined || home === undefined ? null : accessState(computers)
  const tools = status?.desktopTools
  const toolsState = tools === undefined ? null : desktopToolsState(tools)
  const account = status?.account
  // Signed in, but the server does not answer or does not know this computer any more: its address may be another one now.
  const lost = accountLost(status) !== null
  const others = computers?.computers.filter((computer) => computer.id !== computers.selfId) ?? []

  const row = (id: string, name: string, address: string, extra?: BotView) => {
    const server = status?.servers?.[id]
    const state = computerState((extra === undefined ? status : statusFor(status, id))?.sidecar)
    const main = id === homeId
    const signedIn = account?.botId === id
    const problem = server?.collaborationProblem ?? (state.tone === "ok" && server?.login === "not_logged_in" ? signedIn ? "这台电脑的登录已失效。请在下面重新登录。" : "已连上，但没有拿到登录凭据。请重新连接；如果一直这样，移除后再添加一次。" : undefined)
    return (
      <li className={`computer-row${main ? " is-main" : ""}`} key={id} data-computer={id}>
        <span className="computer-icon"><Icon name="monitor" size={20} /></span>
        <div className="computer-body">
          <p className="computer-name">{name}{main && <Pill tone="accent">主电脑</Pill>}{signedIn ? <Pill>已登录</Pill> : server?.resident === true && <Pill>常驻</Pill>}</p>
          <p className="computer-meta"><span className={`computer-dot is-${state.tone}`} aria-hidden="true" /><span role="status">{state.text}</span><span aria-hidden="true">·</span><span>{address}</span></p>
          {state.detail !== undefined && <p className="computer-detail">{state.detail}</p>}
          {extra === undefined && access !== null && <>
            <p className="computer-meta" data-computer-access=""><span className={`computer-dot is-${access.tone}`} aria-hidden="true" /><span role="status">{access.text}</span></p>
            {access.detail !== undefined && <p className="computer-detail">{access.detail}</p>}
          </>}
          {problem !== undefined && <p className="computer-detail">{problem}</p>}
          {confirming === id && extra !== undefined && (
            <div className="computer-confirm" role="group" aria-label={`${signedIn ? "退出" : "移除"} ${name}`}>
              <span>{signedIn ? `退出后，这台电脑看不到账号里的 Agent 和对话，Agent 也不能再操作这台电脑。内容都保留在账号里。${(status?.accountBackup?.copies.length ?? 0) > 0 ? "已经备份到这台电脑的 Agent 会留在这里，不需要时可以在会话列表里删除。" : ""}` : server?.resident === true
                ? `移除后，${name} 上的引擎会继续运行，其他电脑不受影响。也可以让它彻底停止。`
                : `断开与 ${name} 的连接？那里的 Agent 和对话会保留，重新添加后恢复。`}</span>
              <div className="choices">
                <button type="button" onClick={() => setConfirming(null)}>取消</button>
                <button type="button" className={server?.resident === true && !signedIn ? "" : "danger"} disabled={busy} onClick={() => void act(() => window.flybots.removeBot(id))}>{signedIn ? "退出登录" : "仅从列表移除"}</button>
                {server?.resident === true && !signedIn && <button type="button" className="danger" disabled={busy} onClick={() => void act(() => window.flybots.stopResidentEngine(id))}>停止并移除…</button>}
              </div>
            </div>
          )}
        </div>
        <div className="computer-actions">
          {extra === undefined && home !== undefined && computers?.supported === true && computers.self.state === "off" && <button type="button" className="primary" disabled={busy} onClick={() => void act(() => window.flybots.setComputerAccess(true))}>允许 Agent 操作…</button>}
          {extra === undefined && home !== undefined && (computers?.self.state === "connected" || computers?.self.state === "connecting") && <button type="button" disabled={busy} onClick={() => void act(() => window.flybots.setComputerAccess(false))}>停止操作</button>}
          {extra !== undefined && <>
            {server?.collaboration === false && server.resident !== true && <button type="button" disabled={busy} onClick={() => void add(address, false)}>开启 Agent 协作</button>}
            {(state.tone === "bad" || state.tone === "off" || problem !== undefined) && <button type="button" onClick={() => { void window.flybots.retrySidecar(id) }}>重新连接</button>}
            {extra.removable && confirming !== id && <button type="button" aria-label={`${signedIn ? "退出" : "移除"} ${name}`} onClick={() => setConfirming(id)}>{signedIn ? "退出登录" : "移除"}</button>}
          </>}
        </div>
      </li>
    )
  }

  return (
    <>
      <SettingsGroup label="我的电脑">
        <ul className="computer-list">
          {row(THIS_COMPUTER, "这台电脑", "Flybots 正在这里运行")}
          {servers.map((bot) => row(bot.id, bot.name, account?.botId === bot.id ? `${account.username} · ${bot.server!}` : bot.server!, bot))}
        </ul>
        {home !== undefined && account?.botId !== home.id && <p className="settings-note">要在另一台电脑上接着用：在那台电脑的 Flybots 里打开这个页面，用 SSH 登录 <code>{home.server}</code>。在 {home.name} 本机上也这样做。</p>}
      </SettingsGroup>
      {message !== null && <p className="settings-banner warn" role="alert">{message}</p>}
      {others.length > 0 && <SettingsGroup title="其他登录过的电脑" hint="在对话顶部可以选择现在用哪台电脑，Agent 会在那台电脑上读写文件和执行命令。">
          <ul className="computer-list" aria-label="其他登录过的电脑">
            {others.map((computer) => {
              const state = attachedState(computer)
              return <li className={`computer-row${computer.connected ? "" : " is-offline"}`} key={computer.id} data-attached={computer.id}>
                <span className="computer-icon"><Icon name="monitor" size={20} /></span>
                <div className="computer-body">
                  <p className="computer-name">{computer.name}</p>
                  <p className="computer-meta"><span className={`computer-dot is-${state.tone}`} aria-hidden="true" /><span>{state.text}</span><span aria-hidden="true">·</span><span>{PLATFORMS[computer.platform] ?? computer.platform}</span></p>
                  {confirming === computer.id && <div className="computer-confirm" role="group" aria-label={`移除 ${computer.name}`}>
                    <span>{computer.signedIn ? `${computer.name} 会退出登录，Agent 不能再操作它。它上面的文件不受影响。` : `从列表里移除 ${computer.name}？`}</span>
                    <div className="choices"><button type="button" onClick={() => setConfirming(null)}>取消</button><button type="button" className="danger" disabled={busy} onClick={() => void act(() => window.flybots.forgetComputer(computer.id))}>移除</button></div>
                  </div>}
                </div>
                {(!computer.connected || computer.signedIn) && confirming !== computer.id && <div className="computer-actions"><button type="button" disabled={busy} aria-label={`移除 ${computer.name}`} title="不再使用这台电脑时，从列表里移除" onClick={() => setConfirming(computer.id)}>移除</button></div>}
              </li>
            })}
          </ul>
      </SettingsGroup>}
      {account !== undefined && account.botId === home?.id && !lost && <SettingsGroup title="登录手机或其他电脑" hint={`在手机或另一台电脑上登录 ${account.username} 这个账号，用的是同一份 Agent、对话和记忆。`}>
        <SignInCode busy={busy} act={act} />
      </SettingsGroup>}
      {home === undefined && engineSeen.current && <AccountHostSection busy={busy} act={act} onProblem={setMessage} />}
      {(home === undefined || lost) && <CodeSignInForm status={status} busy={busy} act={act}>
        <SettingsDetails key={String(lost)} title="其他登录方式" detail={home === undefined ? "填服务器地址，或用 SSH 登录自己的主机" : "填服务器地址"} initiallyOpen={lost || status?.defaultAccountServer !== undefined}>
          <SignInForm status={status} busy={busy} act={act} onProblem={setMessage} />
          {home === undefined && <form className="settings-form" data-ime-anchor="" aria-label="用 SSH 登录" onSubmit={(event) => { event.preventDefault(); void add(host, true) }}>
            <h3>用 SSH 登录自己的主机</h3>
            <p className="settings-item-detail">填写你平时 <code>ssh</code> 登录它用的地址，需要免密登录。Flybots 会在那里装好并一直运行服务，你的 Agent 和对话都放在那台主机上。</p>
            <div className="settings-inline">
              <input type="text" aria-label="SSH 地址" value={host} placeholder="devbox 或 me@devbox.example.com" autoComplete="off" spellCheck={false} onChange={(event) => setHost(event.target.value)} />
              <button type="submit" className="primary" disabled={busy || host.trim() === ""}>登录…</button>
            </div>
          </form>}
        </SettingsDetails>
      </CodeSignInForm>}
      {tools !== undefined && toolsState !== null && <SettingsGroup title="操作应用和浏览器" hint="让 Agent 在这台电脑上点击、输入，并使用一个单独的浏览器。只对这台电脑有效，其他电脑在它自己的 Flybots 里开启。">
        <div data-desktop-tools={tools.state}><SettingsRow title={<span className="computer-meta"><span className={`computer-dot is-${toolsState.tone}`} aria-hidden="true" /><span role="status">{toolsState.text}</span></span>} detail={toolsState.detail} control={tools.state === "missing" ? undefined : <>
          {tools.state === "off" && <button type="button" className="primary" disabled={busy} onClick={() => void act(() => window.flybots.setDesktopTools(true))}>开启…</button>}
          {tools.needsPermission === true && <button type="button" className="primary" disabled={busy} onClick={() => void act(() => window.flybots.setDesktopTools(true))}>重新授权</button>}
          {tools.state === "on" && <button type="button" disabled={busy} onClick={() => void act(() => window.flybots.setDesktopTools(false))}>关闭</button>}
        </>} /></div>
      </SettingsGroup>}

      {account !== undefined && status !== null && <AccountBackupSection status={status} busy={busy} act={act} />}
      {account !== undefined && status !== null && <AccountMergeSection status={status} busy={busy} act={act} />}

      {servers.length > 0 && <PeerConnections bots={bots} />}
    </>
  )
}
