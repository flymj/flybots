import { useEffect, useEffectEvent, useState } from "react"
import type { DutyAction, DutyResult } from "../../shared/dingtalk-duties.ts"
import { DingTalkOrganizationStatus, organizationStatus, type UnavailableOrganization } from "./DingTalkOrganizationStatus.tsx"

const binary = {
  ready: "已识别当前引擎使用的 DWS。", binary_changed: "DWS 已被移动或替换，请重启当前引擎重新校验。",
  version_unavailable: "DWS 版本无法验证，请检查当前引擎的安装。", not_configured: "此引擎未启用本机 DWS，请检查引擎配置或工作账号中的托管连接。",
  catalog_unavailable: "无法读取 DWS 组织目录，请检查引擎网络后重新诊断。",
}
const login = {
  waiting: "等待在钉钉完成授权…", failed: "授权未完成或无法核验，请重新诊断后重试。", identity_mismatch: "授权未恢复目标身份。请检查浏览器中登录的钉钉账号与组织。",
  verified: "已验证钉钉登录，组织列表已更新。", cancelled: "已取消授权。", expired: "授权已过期，请重新发起。",
  unavailable: "此引擎无法发起本机 DWS 授权。", busy: "当前引擎已有授权在进行，请完成或取消后再试。", selection_changed: "组织状态已变化，请重新诊断后再选择。",
}

export function DingTalkDwsRecovery({ call, refresh, blocked, unavailable }: {
  call(action: DutyAction): Promise<DutyResult>; refresh(): Promise<boolean | undefined>; blocked: boolean
  unavailable: UnavailableOrganization[] | undefined
}) {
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

  const locked = busy || blocked || !!pending
  const undiagnosed = unavailable?.filter(entry => !diagnostics?.organizations.some(target => target.label === entry.label && target.reason === entry.reason))
  return <div className="duty-recovery">
    {!!undiagnosed?.length && <DingTalkOrganizationStatus entries={undiagnosed} />}
    <div className="duty-recovery-actions">
      <button type="button" className="duty-button is-accent" disabled={locked} onClick={() => void perform({kind:"diagnose"})}>{diagnostics ? "重新诊断 DWS" : "DWS 诊断与登录"}</button>
    </div>
    {diagnostics && <>
      <p className="duty-verification-message" role="status">{binary[diagnostics.state]}</p>
      {(diagnostics.version || diagnostics.path) && <details className="duty-diagnostics-details">
        <summary>DWS 安装信息{diagnostics.version && ` · ${diagnostics.version}`}</summary>
        {diagnostics.path && <code>{diagnostics.path}</code>}
      </details>}
      {diagnostics.state === "ready" && !diagnostics.canLogin && <p className="duty-verification-message">请更新当前引擎使用的 DWS 以启用应用内授权。</p>}
      {!!diagnostics.organizations.length && <ul className="duty-org-list" aria-label="DWS 诊断结果">
        {diagnostics.organizations.map(target => <li className="duty-org-row" key={target.id}>
          <div className="duty-org-identity">
            <strong>{target.label}</strong>
            <span className={`duty-org-state${target.reason === "ready" ? " is-ready" : ""}`}>{organizationStatus[target.reason]}</span>
          </div>
          {diagnostics.canLogin && target.canLogin && <button type="button" className="duty-button is-accent" disabled={locked}
            aria-label={`重新登录 ${target.label}`} onClick={() => void perform({kind:"login",targetId:target.id})}>重新登录</button>}
          {diagnostics.canLogin && !target.canLogin && target.reason !== "ready" && <small>请核对组织名和登录身份。</small>}
        </li>)}
      </ul>}
      {diagnostics.canLogin && !diagnostics.organizations.length && <div className="duty-recovery-actions">
        <button type="button" className="duty-button is-accent" disabled={locked} onClick={() => void perform({kind:"login"})}>登录钉钉</button>
      </div>}
    </>}
    {pending && <div className="duty-authorization">
      <a className="duty-button is-accent" href={pending.url} target="_blank" rel="noreferrer">在浏览器打开钉钉授权</a>
      <p className="duty-verification-message">授权有效至 {new Date(pending.expiresAt).toLocaleTimeString()}。</p>
      <div className="duty-recovery-actions">
        <button type="button" className="duty-button" disabled={busy} onClick={() => void perform({kind:"loginStatus",sessionId:pending.sessionId})}>检查授权结果</button>
        <button type="button" className="duty-button" disabled={busy} onClick={() => void perform({kind:"cancelLogin",sessionId:pending.sessionId})}>取消授权</button>
      </div>
    </div>}
    {notice && <p className="duty-verification-message" role="status">{notice}</p>}
  </div>
}
