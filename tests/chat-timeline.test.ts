import { expect, test } from "bun:test"
import { exchangeNotes, timelineBlocks } from "../src/renderer/state/chat-timeline.ts"

test("a sent notice and the exchange recap use confirmed message timestamps", () => {
  const call = { id: "call-1", peerName: "研究员", peerRef: "owner/researcher", direction: "outgoing" as const, conversationId: null, firstAt: 30, lastAt: 50, count: 2, state: "completed" }
  expect(exchangeNotes([call]).map(note => [note.at, note.text])).toEqual([[30, "已发消息给"], [50, "2 条消息往来："]])
  expect(exchangeNotes([{ ...call, direction: "incoming", count: 1 }]).map(note => note.text)).toEqual(["收到消息，来自"])
})

test("public progress, Agent exchanges and the final answer share one chronological timeline", () => {
  const notes = exchangeNotes([{ id: "call-2", peerName: "研究员", peerRef: "owner/researcher", direction: "outgoing", conversationId: null, firstAt: 30, lastAt: 50, count: 2, state: "completed" }])
  const transcript = timelineBlocks([
    { kind: "progress", key: "plan", text: "我会先看材料", streaming: false, at: 20 },
    { kind: "progress", key: "obstacle", text: "原文件打不开，改看镜像", streaming: false, at: 40 },
    { kind: "answer", key: "final", text: "找到两条结论", streaming: false, at: 60 },
  ], notes, 60)
  expect(transcript.map(block => block.key)).toEqual(["plan", "call-2:first", "obstacle", "call-2:recap", "final"])
})
