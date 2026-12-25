import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react"
import { ACCOUNT_SERVER_HINT, ACCOUNT_USERNAME, parseAccountServer } from "../../shared/account-server.ts"
import type { AccountHostView, AppStatus, Result, SignInCodeState, SignInCodeView } from "../../shared/model.ts"
import { paintShareQr } from "../state/a2a-share-qr.ts"
import { SettingsDetails, SettingsGroup, SettingsRow } from "./SettingsKit.tsx"

interface FormProps { status: AppStatus | null; busy: boolean; act(call: () => Promise<Result<unknown>>): Promise<boolean>; onProblem(text: string): void }

/** A refusal is said beside the button that was pressed, not at the page's own place for it. A dialog answered with "cancel" is none. */
const beside = <T,>(result: Result<T>, say: (text: string | null) => void): Result<unknown> => {
  say(result.ok || result.error.code === "not_granted" ? null : result.error.message)
  return result.ok ? result : { ok: true, value: null }
}

/** Signs this computer in with the code that another computer of the account shows. The code says where, and as whom. */
export function CodeSignInForm({ status, busy, act, children }: Omit<FormProps, "onProblem"> & { /** The other ways, in the same card. */ children?: ReactNode }) {
  const [code, setCode] = useState("")
  const [problem, setProblem] = useState<string | null>(null)
  const signIn = (): void => { void act(async () => beside(await window.flybots.accountSignInWithCode(code), setProblem)) }
  return (
    <SettingsGroup title={status?.account === undefined ? "在这台电脑上登录已有的账号" : "重新登录"} hint="在已经用着的那台电脑上打开 Flybots 的“我的电脑”，点“显示登录码”，把登录码输入到这里。登录后，两台电脑是同一份 Agent、对话和记忆。">
      <form className="settings-pad" data-ime-anchor="" aria-label="用登录码登录" onSubmit={(event) => { event.preventDefault(); signIn() }}>
        <div className="settings-inline">
          <input type="text" className="sign-in-code-input" data-web-wubi="off" aria-label="登录码" value={code} placeholder="XXXX-XXXX-XXXX-XXXX" autoComplete="off" autoCapitalize="characters" spellCheck={false} maxLength={400} onChange={(event) => { setCode(event.target.value); setProblem(null) }} />
          <button type="submit" className="primary" disabled={busy || code.trim() === ""}>登录</button>
        </div>
        {problem !== null && <p className="note warn" role="alert">{problem}</p>}
      </form>
      {children}
    </SettingsGroup>
  )
}

/** Shows a code that signs one more computer or phone in, and says when it was used. */
export function SignInCode({ busy, act, onShown, initial = null, initialState = { state: "open" } }: Pick<FormProps, "busy" | "act"> & { onShown?: () => void; initial?: SignInCodeView | null; initialState?: SignInCodeState }) {
  const [view, setView] = useState<SignInCodeView | null>(initial)
  const [state, setState] = useState<SignInCodeState>(initialState)
  const [problem, setProblem] = useState<string | null>(null)
  const qr = useRef<HTMLCanvasElement>(null)
  const pixels = state.state === "open" ? view?.qrPixels : undefined
  useLayoutEffect(() => {
    if (qr.current === null || pixels === undefined) return
    paintShareQr(qr.current, pixels)
    qr.current.scrollIntoView({ block: "nearest" })
  }, [pixels])
  useEffect(() => {
    if (view === null || state.state !== "open") return
    let live = true
    let timer: number
    const ask = async (): Promise<void> => {
      const result = await window.flybots.signInCodeState()
      if (!live) return
      if (result.ok && result.value.state !== "open") setState(result.value)
      else if (Date.now() >= view.expiresAt) setState({ state: "ended" })
      else timer = window.setTimeout(() => { void ask() }, 2_000)
    }
    timer = window.setTimeout(() => { void ask() }, 2_000)
    return () => { live = false; window.clearTimeout(timer) }
  }, [view, state])
  const show = (): void => {
    void act(async () => {
      const result = await window.flybots.newSignInCode()
      if (result.ok) { setView(result.value); setState({ state: "open" }) }
      onShown?.()
      return beside(result, setProblem)
    })
  }
  const refused = problem !== null && <p className="note warn" role="alert">{problem}</p>
  if (view === null) return <SettingsRow title="登录码" detail="手机扫二维码，电脑输入登录码。" control={<button type="button" className="primary" disabled={busy} onClick={show}>显示登录码</button>}>{refused}</SettingsRow>
  if (state.state !== "open") return (
    <SettingsRow title={<span role="status">{state.state === "used" ? `“${state.computer || "新设备"}”已登录。` : "这个登录码已失效。"}</span>} control={<>
      <button type="button" disabled={busy} onClick={show}>{state.state === "used" ? "再登录一台" : "换一个登录码"}</button>
      <button type="button" onClick={() => setView(null)}>完成</button>
    </>}>{refused}</SettingsRow>
  )
  return (
    <div className="sign-in-code">
      {pixels !== undefined && <canvas ref={qr} role="img" aria-label="登录二维码" />}
      <div>
        <p><strong>手机</strong>：打开 Flybots，点 Sign in，再点 Scan code 扫这个二维码。</p>
        <p><strong>电脑</strong>：打开 Flybots 的“我的电脑”，输入登录码：</p>
        <p><code className="sign-in-code-text">{view.code}</code></p>
        <p className="muted">{new Date(view.expiresAt).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })} 前有效，只能用一次。拿到它的人可以登录你的账号，不要发给别人。</p>
        <div className="choices"><button type="button" onClick={() => setView(null)}>收起</button></div>
      </div>
    </div>
  )
}

/** Signs this computer in to the person's account on another one. The password is typed in the secure window that opens. */
export function SignInForm({ status, busy, act, onProblem }: FormProps) {
  const [server, setServer] = useState<string | null>(null)
  const [username, setUsername] = useState("")
  const [register, setRegister] = useState(false)
  const again = status?.account !== undefined
  const address = server ?? status?.defaultAccountServer ?? ""
  const signIn = (): void => {
    const origin = parseAccountServer(address)
    if (origin === null) { onProblem(ACCOUNT_SERVER_HINT); return }
    if (!ACCOUNT_USERNAME.test(username.trim())) { onProblem("用户名只能包含字母、数字、点、下划线和短横线。"); return }
    void act(() => window.flybots.accountSignIn({ origin, username: username.trim(), ...(register ? { register: true as const } : {}) }))
  }
  return (
    <form className="settings-form" data-ime-anchor="" aria-label="登录账号" onSubmit={(event) => { event.preventDefault(); signIn() }}>
      <h3>填地址登录</h3>
      <p className="settings-item-detail">{again && "服务器换了地址时，在这里填新地址登录同一个账号，内容都不变。"}下一步会打开单独的窗口输入密码。</p>
      <label className="field"><span>服务器地址</span><input type="text" value={address} placeholder="192.168.1.20 或 https://bots.example.com" autoComplete="off" spellCheck={false} onChange={(event) => setServer(event.target.value)} /></label>
      <label className="field"><span>用户名</span><input type="text" value={username} autoComplete="off" spellCheck={false} onChange={(event) => setUsername(event.target.value)} /></label>
      <div className="settings-foot">
        <label className="toggle"><input type="checkbox" checked={register} onChange={(event) => setRegister(event.target.checked)} />
          <span>注册新账号<small>需要服务器管理员或 team 给你的邀请码。</small></span></label>
        <button type="submit" className="primary" disabled={busy || address.trim() === "" || username.trim() === ""}>{register ? "注册…" : "登录…"}</button>
      </div>
    </form>
  )
}

/** This computer as the one the others sign in to. */
export function AccountHostSection({ busy, act, onProblem, initial = null }: Omit<FormProps, "status"> & { initial?: AccountHostView | null }) {
  const [host, setHost] = useState<AccountHostView | null>(initial)
  const [typed, setAddress] = useState<string | null>(null)
  const address = typed ?? host?.suggested ?? ""
  const live = useRef(true)
  // An engine that is only starting does not answer yet.
  const read = useCallback(() => {
    void window.flybots.accountHost().then((result) => {
      if (!live.current) return
      if (result.ok) setHost(result.value)
      else window.setTimeout(() => { if (live.current) read() }, 3_000)
    })
  }, [])
  useEffect(() => { live.current = true; read(); return () => { live.current = false } }, [read])
  const change = (call: () => Promise<Result<AccountHostView>>): void => {
    void act(async () => { const result = await call(); if (result.ok) setHost(result.value); return result })
  }
  if (host === null) return null
  const open = (): void => {
    const origin = parseAccountServer(address)
    if (origin === null) { onProblem(ACCOUNT_SERVER_HINT); return }
    change(() => window.flybots.openAccountHost(origin))
  }
  return <SettingsGroup title="登录手机或其他电脑" hint="手机和其他电脑登录后，用的就是这台电脑上的 Agent、对话和记忆。这台电脑的 Flybots 需要保持打开，它们要能连到这台电脑的网络。">
    {host.moved === true && host.suggested !== undefined && <div role="alert"><SettingsRow title="这台电脑的网络地址变了"
      detail={<>用旧地址 <code>{host.origin}</code> 登录的设备连不上。换成新地址后，它们要用新的登录码重新登录一次。</>}
      control={<button type="button" disabled={busy} onClick={() => change(() => window.flybots.openAccountHost(host.suggested!))}>换成 {host.suggested}…</button>} /></div>}
    <SignInCode busy={busy} act={act} onShown={read} />
    {host.notListening === true && <p className="settings-note note warn" role="alert">登录服务没有启动，其他电脑现在登录不了：本机的 {host.port} 端口被别的程序占用了。关掉那个程序，再重新打开 Flybots。</p>}
    {host.restartNeeded === true && <p className="settings-note note warn" role="alert">当前引擎不是由 Flybots 启动的，请重新启动它，设置才会生效。</p>}
    {host.origin === null
      ? <SettingsDetails title="用地址和密码登录" detail="还没有开放">
        <form className="settings-form" data-ime-anchor="" aria-label="让其他电脑登录这台电脑" onSubmit={(event) => { event.preventDefault(); open() }}>
          <p className="settings-item-detail">填这台电脑在局域网里的地址；有 https 地址时填那个，并把它转到本机的 <code>127.0.0.1:{host.port}</code>。</p>
          <label className="field"><span>对外地址</span><input type="text" value={address} placeholder="http://192.168.1.20:47825" autoComplete="off" spellCheck={false} onChange={(event) => setAddress(event.target.value)} /></label>
          <div className="settings-actions"><button type="submit" className="primary" disabled={busy || address.trim() === ""}>开放登录…</button></div>
        </form>
      </SettingsDetails>
      : <SettingsRow title="用地址和密码登录" detail={<>地址 <code>{host.origin}</code>{host.username === undefined ? "" : <>，用户名 <code>{host.username}</code></>}。{host.origin.startsWith("http:") ? "" : <>这个地址要转到本机的 <code>127.0.0.1:{host.port}</code>。</>}</>} control={<>
        <button type="button" disabled={busy} onClick={() => change(() => window.flybots.closeAccountHost())}>停止开放</button>
        <button type="button" disabled={busy} onClick={() => void act(() => window.flybots.setAccountHostPassword())}>设置登录密码…</button>
      </>} />}
  </SettingsGroup>
}
