// Teams (VoxLoom `capabilities.teams`): what crosses between the chat window and the main process. People with an account on one VoxLoom form a
// team and open their own bots to it. A team code lets anybody who has it join, so it stays in the main process, which copies it itself.

export const TEAM_ID = /^tm_[A-Za-z0-9_-]{8,64}$/u
export const TEAM_CODE_ID = /^tc_[A-Za-z0-9_-]{4,64}$/u
/** A team code wherever it stands in a pasted message. */
export const TEAM_CODE = /vxt1_[A-Za-z0-9_-]{32}(?![A-Za-z0-9_-])/u
export const TEAM_HANDLE = /^[A-Za-z0-9_-]{8,64}$/u
export const TEAM_NAME_MAX = 80
export const TEAM_DESCRIPTION_MAX = 280
export const TEAM_DAILY_RUNS_MAX = 10_000

export type TeamRoleView = "owner" | "admin" | "member"
export interface TeamMemberRow { accountId: string; name: string; role: TeamRoleView; you: boolean }
/** `remaining` is null for the owner, whose requests are not counted. */
export interface TeamBotRow { ownerAccountId: string; ownerName: string; agentId: string; name: string; description: string; dailyRuns: number; remaining: number | null; yours: boolean; /** It runs on its owner's own computer, which is not connected now. */ offline: boolean }
export interface TeamRow { botId: string; teamId: string; name: string; description: string; role: TeamRoleView; members: TeamMemberRow[]; bots: TeamBotRow[] }
/** A VoxLoom whose teams are shown. `visit`: signed in to only for its teams. */
export interface TeamPlace { botId: string; name: string; host: string | null; username: string | null; visit: boolean; problem: string | null; /** The bot whose Agents can be opened to teams here; null when none can. */ opens: string | null }
export interface TeamsView { places: TeamPlace[]; teams: TeamRow[] }
export interface TeamCodeInfo { codeId: string; expiresAt: number; uses: number; maxUses: number; state: "open" | "expired" | "full" }
/** `notice`: what stops other people from joining, when something does. */
export interface TeamCodeCopied { info: TeamCodeInfo; notice: string | null }
export type TeamReadOutcome =
  | { status: "empty"; reason: string }
  | { status: "ready"; handle: string; name: string; description: string; ownerName: string; memberCount: number; joined: boolean }
  /** The team is on a server this computer is not signed in to. */
  | { status: "elsewhere"; handle: string; host: string }

/** Every refusal of a team call in words (the engine's `toolCode`s). */
export const TEAM_REFUSALS: Readonly<Record<string, string>> = {
  code_invalid: "这个 team 号不能用，可能已经重置。请向对方要新的。",
  code_expired: "这个 team 号已过期，请向对方要新的。",
  code_full: "这个 team 号的使用次数已满，请向对方要新的。",
  code_attempts: "输错次数太多，请 15 分钟后再试。",
  members_full: "这个 team 的人数已满。",
  teams_full: "你加入的 team 已达上限，请先退出一个。",
  team_not_found: "这个 team 已经不在了，或者你已经不是成员。",
  member_not_found: "这个成员已经不在 team 里。",
  not_team_admin: "只有 team 的创建人和管理员可以这样做。",
  not_team_owner: "只有 team 的创建人可以这样做。",
  owner_cannot_leave: "你是创建人，不能退出，可以解散这个 team。",
  agent_not_found: "只能开放你自己的本地 bot。",
  bots_full: "这个 team 的 bot 数量已达上限。",
  agent_not_open: "这个 bot 已不再开放给 team。",
  budget_exceeded: "这个 bot 今天的次数已用完，明天（UTC）再试。",
  team_bot_offline: "这个 bot 所在的电脑没有连接。等它的主人打开 Flybots 后再试。",
  team_bot_unavailable: "这个 bot 现在联系不上，请稍后再试。",
  invalid_team: "名称需要 1 到 80 个字，简介最多 280 个字。",
  visitor: "访客账号不能这样做。",
}
