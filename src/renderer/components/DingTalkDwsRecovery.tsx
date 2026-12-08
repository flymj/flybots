import { useEffect, useEffectEvent, useState } from "react"
import type { DutyAction, DutyResult } from "../../shared/dingtalk-duties.ts"

const binary = {
  ready: "已识别当前引擎使用的 DWS。", binary_changed: "DWS 已被移动或替换，请重启当前引擎重新校验。",
  version_unavailable: "DWS 版本无法验证，请检查当前引擎的安装。", not_configured: "此引擎未启用本机 DWS，请检查引擎配置或工作账号中的托管连接。",
  catalog_unavailable: "无法读取 DWS 组织目录，请检查引擎网络后重新诊断。",
}
const organization = {
  ready: "已验证", session_expired: "登录已失效", identity_mismatch: "返回了不同的组织或身份", unexpected_response: "DWS 返回格式不受支持",
  timeout: "核验超时", network: "网络错误", unknown: "暂时无法验证",
}
const login = {
  waiting: "等待在钉钉完成授权…", failed: "授权未完成或无法核验，请重新诊断后重试。", identity_mismatch: "授权未恢复目标身份。请检查浏览器中登录的钉钉账号与组织。",
  verified: "已验证钉钉登录，组织列表已更新。", cancelled: "已取消授权。", expired: "授权已过期，请重新发起。",
  unavailable: "此引擎无法发起本机 DWS 授权。", busy: "当前引擎已有授权在进行，请完成或取消后再试。", selection_changed: "组织状态已变化，请重新诊断后再选择。",
}

export function DingTalkDwsRecovery({ call, refresh }: { call(action: DutyAction): Promise<DutyResult>; refresh(): Promise<boolean | undefined> }) {
  const [diagnostics, setDiagnostics] = useState<Extract<DutyResult, {kind:"diagnose"}> | null>(null)
  const [pending, setPending] = useState<Extract<DutyResult, {state:"pending"}> | null>(null)
  const [notice, setNotice] = useState("")
  const [busy, setBusy] = useState(false)

  async function perform(action: DutyAction) {
    setBusy(true)
    try {
      const result = await call(action)
      if (result.kind === "diagnose") {
        setDiagnostics(result); setNotice("")
      } else if (result.kind === "login") {
        if (result.state === "pending") { setPending(result); setNotice(login.waiting) }
        else if (result.state !== "waiting") {
          setPending(null)
          if (result.state === "verified") {
            const refreshed = await refresh()
            setNotice(refreshed ? login.verified : "已验证钉钉登录，但列表刷新失败，请重试刷新。")
            const fresh = await call({kind:"diagnose"})
            if (fresh.kind === "diagnose") setDiagnostics(fresh)
          } else setNotice(login[result.state])
        }
      }
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "DWS 操作失败，请检查引擎连接。")
    } finally { setBusy(false) }
  }

  const poll = useEffectEvent(() => {
    if (pending && !busy) void perform({kind:"loginStatus",sessionId:pending.sessionId})
  })
  useEffect(() => {
    if (!pending) return
    const timer = setInterval(() => poll(), 2500)
    return () => clearInterval(timer)
  }, [pending])

  return <div className="routine-detail-meta">
    <button type="button" className="quiet" disabled={busy || !!pending} onClick={() => void perform({kind:"diagnose"})}>{diagnostics ? "重新诊断 DWS" : "DWS 诊断与登录"}</button>
    {diagnostics && <>
      <p>{binary[diagnostics.state]} {diagnostics.version && `版本 ${diagnostics.version}`}</p>
      {diagnostics.path && <p><code style={{overflowWrap:"anywhere"}}>{diagnostics.path}</code></p>}
      {diagnostics.state === "ready" && !diagnostics.canLogin && <p>此 DWS 版本不支持应用内授权，请更新当前引擎使用的 DWS 后重新诊断。</p>}
      {diagnostics.organizations.map(target => <div key={target.id}>
        <span>{target.label} · {organization[target.reason]}</span>{" "}
        {diagnostics.canLogin && target.canLogin && <button type="button" className="quiet" disabled={busy || !!pending}
          onClick={() => void perform({kind:"login",targetId:target.id})}>重新登录 {target.label}</button>}
        {diagnostics.canLogin && !target.canLogin && <small>组织名缺失或有多个身份，无法安全重登</small>}
      </div>)}
      {diagnostics.canLogin && !diagnostics.organizations.length && <button type="button" className="quiet" disabled={busy || !!pending}
        onClick={() => void perform({kind:"login"})}>登录钉钉</button>}
    </>}
    {pending && <div>
      <a href={pending.url} target="_blank" rel="noreferrer">在浏览器打开钉钉授权</a>
      <p>授权有效至 {new Date(pending.expiresAt).toLocaleTimeString()}。</p>
      <button type="button" className="quiet" disabled={busy} onClick={() => void perform({kind:"loginStatus",sessionId:pending.sessionId})}>检查授权结果</button>
      <button type="button" className="quiet" disabled={busy} onClick={() => void perform({kind:"cancelLogin",sessionId:pending.sessionId})}>取消授权</button>
    </div>}
    {notice && <p role="status">{notice}</p>}
  </div>
}
