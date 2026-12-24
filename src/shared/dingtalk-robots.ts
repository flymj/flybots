// DingTalk conversation robots as the page sees them: the chats a robot was addressed in, who wrote what, and why a message got no answer. The
// robot's keys never leave the engine; the page gets no account id and no run id. Runs and their steps are read as those of any conversation.
import type { DingTalkRobot, DingTalkRobotChat, DingTalkRobotChatDetail } from "../../vendor/voxloom-agent-client/src/index.ts"

/** A conversation id of a group conversation: the only kind a robot's chat has. */
export const ROBOT_CHAT_ID = /^group\.[A-Za-z0-9_-]{26}\.[0-9a-f]{8}$/u

export type RobotConnection = "connected" | "connecting" | "failed"
export interface RobotChatView { conversation: string; kind: "group" | "direct"; title: string; agentId: string; messageCount: number; lastMessageAt: number | null; current: boolean; problem: string | null }
export interface RobotView { robotId: string; name: string; agentId: string; connection: RobotConnection; connectionDetail: string | null; chats: RobotChatView[] }
export interface RobotMessageView { id: string; at: number; sender: string; text: string; status: "queued" | "running" | "answered" | "failed"; detail: string | null; model: string | null; /** From when it was written to when it was answered or given up. */ tookMs: number | null }
export interface RobotChatDetailView { robotName: string; removed: boolean; chat: RobotChatView; messages: RobotMessageView[]; notes: Array<{ text: string; at: number }> }

const text = (value: unknown, max: number): string => typeof value === "string" ? Array.from(value.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/gu, " ")).slice(0, max).join("").trim() : ""
const time = (value: unknown): number => typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0
const list = <T>(value: readonly T[] | undefined, max: number): readonly T[] => Array.isArray(value) ? value.slice(0, max) : []

function toChat(chat: DingTalkRobotChat): RobotChatView | null {
  if (typeof chat?.conversation !== "string" || !ROBOT_CHAT_ID.test(chat.conversation)) return null
  return {
    conversation: chat.conversation, kind: chat.kind === "direct" ? "direct" : "group", title: text(chat.title, 80) || "钉钉群", agentId: text(chat.agentId, 128),
    messageCount: time(chat.messageCount), lastMessageAt: time(chat.lastMessageAt) || null, current: chat.current === true, problem: text(chat.problem, 300) || null,
  }
}

export function toRobotView(robot: DingTalkRobot): RobotView {
  const state = robot.connection?.state
  return {
    robotId: text(robot.robotId, 64), name: text(robot.name, 40) || "钉钉机器人", agentId: text(robot.agent?.agentId, 128),
    connection: state === "connected" || state === "connecting" ? state : "failed", connectionDetail: text(robot.connection?.detail, 300) || null,
    chats: list(robot.chats, 500).flatMap((chat) => toChat(chat) ?? []),
  }
}

export function toRobotChatDetail(detail: DingTalkRobotChatDetail): RobotChatDetailView {
  const chat = toChat(detail.chat)
  if (chat === null) throw new Error("The engine's answer about this DingTalk chat is unreadable.")
  return {
    robotName: text(detail.robot?.name, 40) || "钉钉机器人", removed: detail.robot?.removed === true, chat,
    messages: list(detail.messages, 200).map((item) => ({
      id: text(item.id, 40), at: time(item.at), sender: text(item.sender, 40) || "群成员", text: text(item.text, 8_000),
      status: item.status === "queued" || item.status === "running" || item.status === "answered" ? item.status : "failed", detail: text(item.detail, 300) || null,
      model: text(item.model, 200) || null, tookMs: time(item.endedAt) > 0 && time(item.at) > 0 ? Math.max(0, time(item.endedAt) - time(item.at)) : null,
    })),
    notes: list(detail.notes, 100).map((note) => ({ text: text(note.text, 2_000), at: time(note.at) })),
  }
}
