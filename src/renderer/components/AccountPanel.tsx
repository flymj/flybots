import { useEffect, useState } from "react"
import { ACCOUNT_SERVER_HINT, ACCOUNT_USERNAME, parseAccountServer } from "../../shared/account-server.ts"
import type { AccountHostView, AppStatus, Result } from "../../shared/model.ts"

interface FormProps { status: AppStatus | null; busy: boolean; act(call: () => Promise<Result<unknown>>): Promise<boolean>; onProblem(text: string): void }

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
    <form className="computer-add" data-ime-anchor="" aria-label="登录账号" onSubmit={(event) => { event.preventDefault(); signIn() }}>
      {again ? <h2>重新登录</h2> : <h3>填地址登录</h3>}
      <p className="muted">{again && "服务器换了地址时，在这里填新地址登录同一个账号，内容都不变。"}在每台电脑上登录同一个账号，看到的就是同一份 Agent、对话和记忆。下一步会打开单独的窗口输入密码。</p>
      <div className="computer-add-line">
        <input type="text" aria-label="服务器地址" value={address} placeholder="192.168.1.20 或 https://bots.example.com" autoComplete="off" spellCheck={false} onChange={(event) => setServer(event.target.value)} />
        <input type="text" aria-label="用户名" value={username} placeholder="用户名" autoComplete="off" spellCheck={false} onChange={(event) => setUsername(event.target.value)} />
        <button type="submit" className="primary" disabled={busy || address.trim() === "" || username.trim() === ""}>{register ? "注册…" : "登录…"}</button>
      </div>
      <label className="computer-add-main">
        <input type="checkbox" checked={register} onChange={(event) => setRegister(event.target.checked)} />
        <span>注册新账号<small>需要服务器管理员或 team 给你的邀请码。</small></span>
      </label>
    </form>
  )
}

/** This computer as the one the others sign in to. */
export function AccountHostSection({ busy, act, onProblem, initial = null }: Omit<FormProps, "status"> & { initial?: AccountHostView | null }) {
  const [host, setHost] = useState<AccountHostView | null>(initial)
  const [typed, setAddress] = useState<string | null>(null)
  const address = typed ?? host?.suggested ?? ""
  useEffect(() => {
    let live = true
    void window.flybots.accountHost().then((result) => { if (live && result.ok) setHost(result.value) })
    return () => { live = false }
  }, [])
  const change = (call: () => Promise<Result<AccountHostView>>): void => {
    void act(async () => { const result = await call(); if (result.ok) setHost(result.value); return result })
  }
  if (host === null) return null
  const open = (): void => {
    const origin = parseAccountServer(address)
    if (origin === null) { onProblem(ACCOUNT_SERVER_HINT); return }
    change(() => window.flybots.openAccountHost(origin))
  }
  return (
    <form className="computer-add" data-ime-anchor="" aria-label="让其他电脑登录这台电脑" onSubmit={(event) => { event.preventDefault(); open() }}>
      <h2>让其他电脑登录这台电脑</h2>
      {host.origin === null ? <>
        <p className="muted">这台电脑保存账号、Agent 和对话，其他电脑登录后使用。下面填这台电脑在局域网里的地址；有 https 地址时填那个，并把它转到本机的 <code>127.0.0.1:{host.port}</code>。</p>
        <div className="computer-add-line">
          <input type="text" aria-label="对外地址" value={address} placeholder="http://192.168.1.20:47825" autoComplete="off" spellCheck={false} onChange={(event) => setAddress(event.target.value)} />
          <button type="submit" className="primary" disabled={busy || address.trim() === ""}>开放登录…</button>
        </div>
      </> : <>
        <p className="muted">其他电脑在 Flybots 里登录 <code>{host.origin}</code>{host.username === undefined ? "" : <>，用户名是 <code>{host.username}</code></>}。{host.origin.startsWith("http:") ? "" : <>这个地址要转到本机的 <code>127.0.0.1:{host.port}</code>。</>}这台电脑的 Flybots 需要保持打开。</p>
        <div className="choices">
          <button type="button" className="primary" disabled={busy} onClick={() => void act(() => window.flybots.setAccountHostPassword())}>设置登录密码…</button>
          <button type="button" disabled={busy} onClick={() => change(() => window.flybots.closeAccountHost())}>停止开放</button>
        </div>
      </>}
      {host.notListening === true && <p className="note warn" role="alert">登录服务没有启动，其他电脑现在登录不了：本机的 {host.port} 端口被别的程序占用了。关掉那个程序，再重新打开 Flybots。</p>}
      {host.restartNeeded === true && <p className="note warn" role="alert">当前引擎不是由 Flybots 启动的，请重新启动它，设置才会生效。</p>}
    </form>
  )
}
