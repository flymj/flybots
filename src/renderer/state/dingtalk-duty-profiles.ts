import type { DutyResult, DutyTwin } from "../../shared/dingtalk-duties.ts"

type Listing = Extract<DutyResult, {kind: "list"}>
type Profile = NonNullable<Listing["profiles"]>[number]

// VoxLoom uses this display fallback for historical connections without a verified corpName.
export const hasDutyOrganizationName = (entry: Profile) => entry.label !== "组织名待确认"

/** Native DWS organization names are displayed and matched verbatim. Handles stay opaque. */
export function scopeDutyTwins(twins: DutyTwin[], organizations: Listing["profiles"], choice: string | null, incomplete = false) {
  if (organizations === undefined) return choice === null ? twins : []
  const selected = choice === null && !incomplete && organizations.length === 1 ? organizations[0]!.id : choice
  return selected && organizations.some(p => p.id === selected) ? twins.filter(t => t.profileId === selected) : []
}

export function resolveDutyProfile(organizations: Listing["profiles"], hint: string | undefined, incomplete = false, unavailable?: ReadonlyArray<{label:string}>): { choice: string | null; warning: string } {
  if (hint === undefined) return { choice: incomplete || (organizations && organizations.length > 1) ? "" : null, warning: "" }
  if (!organizations) return { choice:"", warning:"此引擎无法核实钉钉组织。请更新此引擎，再按组织搜索群。" }
  const matches = organizations.filter(p => p.label === hint)
  if (unavailable?.some(p => p.label === hint)) return { choice:"", warning:matches.length
    ? "本机还有同名组织暂不可搜索，未自动选择。请核对后手动选择可用的组织。"
    : "DWS 在本机列出了指定的组织，目前无法通过它搜索群。请查看该组织的状态。" }
  if (matches.length === 1) return { choice: matches[0]!.id, warning: "" }
  return { choice: "", warning: matches.length ? "有多个同名钉钉组织，无法确认搜索范围。请先在此引擎检查 DWS 连接。"
    : incomplete ? "本次只读取到部分组织，无法核实指定的组织。请刷新组织列表后重新搜索。" : "已连接的钉钉组织里没有这个名称。请核对组织名并刷新，尚未搜索群。" }
}

export function dutyProfileLabel(organization: Profile): string { return organization.label }

export const DWS_CONNECTION_HELP = "在运行此 Agent 的机器上用 dws profile list 核对本机记录的组织。选择组织后，群搜索会使用它的 DWS 连接；钉钉服务会检查实际访问权限。使用 VoxLoom 托管连接时，可在「个人资源 → 工作帐号 → 钉钉 DWS」检查连接状态。"
