import type { DutyResult } from "../../shared/dingtalk-duties.ts"

type Listing = Extract<DutyResult, {kind: "list"}>
export type UnavailableOrganization = NonNullable<Listing["unavailableOrganizations"]>[number]

export const organizationStatus: Record<UnavailableOrganization["reason"] | "ready", string> = {
  ready: "已验证",
  network: "网络异常",
  timeout: "验证超时",
  session_expired: "登录已过期",
  unexpected_response: "响应异常",
  identity_mismatch: "身份不匹配",
  unknown: "尚未验证",
}

export function DingTalkOrganizationStatus({ entries }: { entries: UnavailableOrganization[] }) {
  return <div className="duty-organization-status" role="group" aria-label="暂不可搜索的钉钉组织">
    <ul className="duty-org-list">{entries.map(({ label, reason }, i) => <li className="duty-org-row" key={JSON.stringify([label, reason, i])}>
      <strong>{label}</strong><span className="duty-org-state">{organizationStatus[reason]}</span>
    </li>)}</ul>
  </div>
}
