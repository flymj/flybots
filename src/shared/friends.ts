// Friends by username (VoxLoom `capabilities.friends`): what crosses between the chat window and the main process. An account server only
// introduces two people; the friendship is a contact of each person's own engine (contacts.ts). The contact cards involved stay in the main process.

import { ACCOUNT_USERNAME, parseAccountServer } from "./account-server.ts"

export const FRIEND_REQUEST_ID = /^fr_[A-Za-z0-9_-]{8,64}$/u
export const FRIEND_NAME_MAX = 64
export const FRIEND_NOTE_MAX = 140
export const FRIEND_ADDRESS_MAX = 320

export interface FriendRequestRow {
  /** The VoxLoom the request is on, from `FriendsView.places`. */
  botId: string
  requestId: string
  direction: "in" | "out"
  name: string
  /** `connecting`: agreed, and the two computers have not met yet. */
  state: "pending" | "connecting"
  note: string | null
  createdAt: number
}
/** A server where people are found by username. `problem`: why it cannot be used now. */
export interface FriendPlace { botId: string; name: string; username: string | null; /** What somebody who is not on that server types to ask this person. */ address: string | null; problem: string | null; blocked: string[] }
/** `reason`: why nobody can be found by username, when there is no place at all. */
export interface FriendsView { places: FriendPlace[]; reason: string | null; requests: FriendRequestRow[] }
/** `connecting`: they had asked too, so this accepted their request, and their computer is off. */
export type FriendAsked = FriendsView & { outcome: "sent" | "connected" | "connecting" }

export const NO_FRIEND_PLACE = "你没有登录服务器，所以要由你来加对方：填对方的好友地址，对方在自己的“加好友”窗口里能看到它。如果对方也没有登录服务器，请用名片添加。"

/** `ann@192.168.1.20`: a person of an account server and where it is, in the short form that server addresses may have. Null for anything else. */
export function parseFriendAddress(value: string): { username: string; server: string } | null {
  const text = value.trim(), at = text.indexOf("@"), username = text.slice(0, Math.max(at, 0)), server = at < 0 ? null : parseAccountServer(text.slice(at + 1))
  return server === null || !ACCOUNT_USERNAME.test(username) ? null : { username, server }
}
/** The shortest form that {@link parseFriendAddress} reads back. */
export function friendAddress(username: string, server: string): string | null {
  const host = server.replace(/^https?:\/\//u, "")
  for (const text of [host.replace(/:47825$/u, ""), host, server]) if (parseFriendAddress(`${username}@${text}`)?.server === server) return `${username}@${text}`
  return null
}
export const FRIEND_REFUSALS: Readonly<Record<string, string>> = {
  user_not_found: "没有找到这个用户名。请核对拼写，并确认对方登录的是同一台服务器。",
  friend_yourself: "这是你自己的用户名。",
  same_engine: "你们的账号在同一台服务器上，它的 VoxLoom 版本太旧，还不能互加好友。请管理员更新服务器后再试。",
  tries_exceeded: "发得太频繁了，请一小时后再试。",
  requests_full: "等待中的申请太多了，请先撤回一些。",
  request_not_found: "这条申请已经不在了。",
  engine_refused: "服务器没有认出这台电脑上的引擎，请重新登录后再试。",
  engine_unknown: "服务器还没有认出这台电脑上的引擎，请稍后再试。",
  card_invalid: "名片无法识别，请更新 Flybots 后再试。",
  link_unavailable: "你的引擎不能使用这台服务器的转发，暂时不能在这里加好友。",
}
