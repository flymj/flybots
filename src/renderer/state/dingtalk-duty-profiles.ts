import type { DutyResult, DutyTwin } from "../../shared/dingtalk-duties.ts"

type Listing = Extract<DutyResult, {kind: "list"}>
type Profile = NonNullable<Listing["profiles"]>[number]
/** DWS account references are opaque and generation-bound. Labels are only for display or exact disambiguation. */
export function scopeDutyTwins(twins: DutyTwin[], profiles: Listing["profiles"], choice: string | null) {
  if (profiles === undefined) return choice === null ? twins : []
  const selected = choice === null && profiles.length === 1 ? profiles[0]!.id : choice
  return selected && profiles.some(p => p.id === selected) ? twins.filter(t => t.profileId === selected) : []
}

export function resolveDutyProfile(profiles: Listing["profiles"], hint: string | undefined): { choice: string | null; warning: string } {
  if (hint === undefined) return { choice: profiles && profiles.length > 1 ? "" : null, warning: "" }
  if (!profiles) return { choice:"", warning:`此引擎无法核实「${hint}」的身份。请更新此引擎以便按钉钉账号值守。` }
  const matches = profiles.filter(p => p.label === hint || p.aliases?.includes(hint))
  if (matches.length === 1) return { choice: matches[0]!.id, warning: "" }
  return { choice: "", warning: matches.length ? `有多个账号名为「${hint}」。请核对并选择，尚未搜索群。`
    : `找不到名为「${hint}」的已连接账号。请核对账号或先在此引擎连接它，尚未搜索群。` }
}

/** Duplicate labels remain distinguishable; these are shortened public slot handles, never DWS credentials or user IDs. */
export function dutyProfileLabel(profile: Profile, profiles: Profile[]): string {
  if (!profiles.some(p => p.id !== profile.id && p.label === profile.label)) return profile.label
  let suffix = Math.min(8, profile.id.length)
  while (suffix < profile.id.length && profiles.some(p => p.id !== profile.id && p.label === profile.label && p.id.slice(-suffix) === profile.id.slice(-suffix))) ++suffix
  return `${profile.label}（账号标识 …${profile.id.slice(-suffix)}）`
}

export const DWS_CONNECTION_HELP = "请在当前 Agent 所在引擎的 VoxLoom 控制台，打开个人资源 → 工作帐号 → 钉钉 DWS → 连接另一个 DWS 身份。完成授权后在此刷新账号。"
