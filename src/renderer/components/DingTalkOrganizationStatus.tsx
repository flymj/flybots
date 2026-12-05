import type { DutyResult } from "../../shared/dingtalk-duties.ts"

type Listing = Extract<DutyResult, {kind: "list"}>
export type UnavailableOrganization = NonNullable<Listing["unavailableOrganizations"]>[number]

const cause: Record<UnavailableOrganization["reason"], string> = {
  network: "未能连接钉钉服务。请检查运行此 Agent 的机器的网络，然后刷新。",
  timeout: "身份检查超时。请稍后刷新，若仍然超时，请检查运行此 Agent 的机器的网络。",
  session_expired: "DWS 已确认这个组织的登录已过期。请在运行此 Agent 的机器上重新登录这个组织，然后刷新。",
  unexpected_response: "DWS 返回了无法识别的身份信息。请检查该机器上的 DWS CLI 和 VoxLoom 版本，然后刷新。",
  identity_mismatch: "DWS 返回的身份与这个组织的本机记录不一致。请用 dws profile list 核对组织，然后刷新。",
  unknown: "DWS 尚未确认这个组织的身份，也未说明原因。请刷新后重试。",
}

export function DingTalkOrganizationStatus({ entries, hasUsable, onRefresh, disabled, showRefresh }: {
  entries: UnavailableOrganization[]; hasUsable: boolean; disabled: boolean; showRefresh: boolean; onRefresh(): void
}) {
  return <div className="inspector-card duty-organization-status" role="group" aria-label="暂不可搜索的钉钉组织">
    <p className="routine-detail-meta">DWS 在运行此 Agent 的机器上列出了以下组织，目前无法通过它们搜索群。{hasUsable ? "其他可选组织仍可使用。" : ""}</p>
    <ul>{entries.map(({label,reason},i) => <li key={JSON.stringify([label,reason,i])}><strong>{label}</strong><span>{cause[reason]}</span></li>)}</ul>
    {showRefresh && <button type="button" className="quiet" disabled={disabled} onClick={onRefresh}>刷新组织</button>}
  </div>
}
