import { expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"
import { toChangeView } from "../src/main/project.ts"
import { DingTalkChatList, DingTalkChatPanel, robotChatsOf } from "../src/renderer/components/DingTalkChats.tsx"
import { toRobotChatDetail, toRobotView } from "../src/shared/dingtalk-robots.ts"
import { CHANNELS, CHANNEL_SURFACES, IpcValidationError, parsers } from "../src/shared/ipc.ts"

const conversation = `group.${"a".repeat(26)}.0123abcd`, cleared = `group.${"b".repeat(26)}.0123abcd`
const chat = { conversation, kind: "group" as const, title: "项目\u202e甲群", agentId: "agent-a", messageCount: 2, lastMessageAt: 2_000, current: true, problem: "没有连接" }
const robot = {
  robotId: "r1", name: "值班", agent: { ownerAccountId: "owner-account", agentId: "agent-a", name: "小助手" }, connection: { state: "failed" as const, detail: "连不上钉钉", since: 1 },
  chats: [chat, { ...chat, conversation: cleared, title: "清除前", current: false }, { ...chat, conversation: "agent.x" }],
}
const detail = {
  robot: { robotId: "r1", name: "值班", removed: false }, chat, notes: [{ text: "每周三发版", at: 1 }],
  messages: [
    { id: "1", at: 1_000, sender: "小王", text: "进度？", status: "answered" as const, reason: null, detail: null, run: "run-secret-id", model: "通义千问", endedAt: 4_000 },
    { id: "2", at: 2_000, sender: "小赵", text: "<b>在吗</b>", status: "failed" as const, reason: "account_not_connected", detail: "模型账号没有连接", run: null, model: null, endedAt: 2_500 },
  ],
}

test("the page gets no account id, no run id and no text that could disguise itself", () => {
  const seen = JSON.stringify([toRobotView(robot), toRobotChatDetail(detail)])
  expect(seen).not.toMatch(/owner-account|run-secret-id|\u202e/u)
  // A conversation id that is not a robot's chat is dropped.
  expect(toRobotView(robot).chats.map((item) => item.conversation)).toEqual([conversation, cleared])
})

test("the channels belong to the chat window and take only a robot chat's id", () => {
  for (const channel of [CHANNELS.dingTalkRobots, CHANNELS.dingTalkRobotChat, CHANNELS.dingTalkRobotChatClear]) expect(CHANNEL_SURFACES[channel]).toEqual(["main"])
  expect(parsers[CHANNELS.dingTalkRobotChatClear]({ botId: "b", conversation })).toEqual({ botId: "b", conversation })
  for (const bad of ["agent.x", "../x", "", 1]) expect(() => parsers[CHANNELS.dingTalkRobotChat]({ botId: "b", conversation: bad })).toThrow(IpcValidationError)
})

test("an Agent shows the groups its robots answer now, a missing connection and an unanswered message", () => {
  const view = toRobotView(robot)
  expect(robotChatsOf([view], "agent-a").map((row) => row.chat.conversation)).toEqual([conversation])
  expect(robotChatsOf([view], "agent-b")).toEqual([])
  const html = renderToStaticMarkup(<DingTalkChatList robots={[view]} agentId="agent-a" selected={null} onSelect={() => {}} />)
  expect(html).toContain("连不上钉钉")
  expect(html).toContain("最近一条没有回答")
  expect(html).not.toContain("清除前")
  expect(renderToStaticMarkup(<DingTalkChatList robots={[view]} agentId="agent-b" selected={null} onSelect={() => {}} />)).toBe("")
})

test("a chat says which message got no answer and why, what was noted, and is cleared only while it is the current one", () => {
  const view = toRobotChatDetail(detail)
  const html = renderToStaticMarkup(<DingTalkChatPanel detail={view} robot={toRobotView(robot)} error={null} onClear={async () => null} />)
  for (const text of ["没有回答的消息（1）", "模型账号没有连接", "&lt;b&gt;在吗&lt;/b&gt;", "每周三发版", "已回答 · 模型 通义千问 · 用时 3s", "清除这个群的上下文"]) expect(html).toContain(text)
  const old = renderToStaticMarkup(<DingTalkChatPanel detail={{ ...view, chat: { ...view.chat, current: false } }} robot={null} error={null} onClear={async () => null} />)
  expect(old).toContain("之前的记录")
  expect(old).not.toContain("清除这个群的上下文")
})

test("setting up a conversation robot opens the secure window by itself, like a push robot", () => {
  const change = { changeId: "c1", state: "pending", origin: "model", tool: "voxloom_admin.add_dingtalk_chat_robot", summary: "接入", items: [], digest: "d", createdAt: 1, expiresAt: 9e15, fields: [{ name: "clientId", label: "Client ID", secret: true }] }
  expect(toChangeView(change as never).opensInput).toBe(true)
})
