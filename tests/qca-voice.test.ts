import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import type { QcaConversation } from "../src/qca-ui/model.ts"
import type { PmChatSnapshot } from "../src/qca-ui/pm-chat-model.ts"
import {
  initialWorkspace,
  workspaceReducer,
  type ConversationEntry,
} from "../src/qca-ui/useQcaWorkspace.ts"
import {
  pmMarkOf,
  pmRecapOf,
  pmVoiceReply,
  qcaMarkOf,
  qcaRecapOf,
  qcaVoiceReply,
} from "../src/qca-ui/voice-bridge.ts"
import {
  callLength,
  newCall,
  spokenLines,
  VoiceTurns,
  voiceReducer,
} from "../src/shared/voice-call-state.ts"

const makeConversation = (overrides: Partial<QcaConversation> = {}): QcaConversation => ({
  sessionId: "sess_1",
  status: "idle",
  outcome: "complete",
  messages: [],
  steps: [],
  preview: "",
  updatedAt: 1_000,
  ...overrides,
})

const makeEntry = (conversation: QcaConversation, extra: Partial<ConversationEntry> = {}): ConversationEntry => ({
  load: "ready",
  stale: false,
  reload: 0,
  projection: {
    conversation,
    applied: new Set(conversation.messages.map(m => m.id)),
    openDeltas: new Map(),
    blocks: new Map(),
  },
  ...extra,
} as ConversationEntry)

describe("shared voice-call-state", () => {
  test("rapid turns are delivered in order once and a conversation switch drops the backlog", async () => {
    const queue = new VoiceTurns()
    let live = true
    const seen: string[] = []
    for (const id of ["a", "a", "b", "c"]) queue.enqueue(id, () => live, async () => {
      seen.push(id)
      if (id === "b") live = false
    })
    expect(queue.waiting).toBe(2)
    await Bun.sleep(1)
    expect(seen).toEqual(["a", "b"])
  })
  test("tracks live call captions, asks, mute, and transcript", () => {
    let call = newCall("阿里云百炼 · qwen3.5-omni-flash-realtime")
    call = voiceReducer(call, { type: "event", event: { callId: "c1", type: "live" }, now: 10_000 })
    expect(call.phase).toBe("live")
    call = voiceReducer(call, { type: "event", event: { callId: "c1", type: "heard", id: "u1", text: "", final: false }, now: 10_500 })
    call = voiceReducer(call, { type: "event", event: { callId: "c1", type: "heard", id: "u1", text: "帮我查一下进度", final: true }, now: 11_000 })
    call = voiceReducer(call, { type: "event", event: { callId: "c1", type: "ask", askId: "a1", text: "查询进度" }, now: 11_100 })
    expect(call.asks).toEqual([{ id: "a1", text: "查询进度" }])
    call = voiceReducer(call, { type: "answered", askId: "a1" })
    expect(call.asks).toEqual([])
    call = voiceReducer(call, { type: "event", event: { callId: "c1", type: "spoken", id: "b1", delta: "好，已完成。" }, now: 12_000 })
    call = voiceReducer(call, { type: "muted", muted: true })
    expect(call.muted).toBe(true)
    call = voiceReducer(call, { type: "event", event: { callId: "c1", type: "ended", reason: null }, now: 75_000 })
    expect(call.phase).toBe("ended")
    expect(callLength(call.endedAt! - call.startedAt!)).toBe("1:05")
    expect(spokenLines(call).map(line => line.text)).toEqual(["帮我查一下进度", "好，已完成。"])
  })

  test("removes empty final heard lines", () => {
    let call = newCall("阿里云百炼")
    call = voiceReducer(call, { type: "event", event: { callId: "c1", type: "heard", id: "u1", text: "", final: false }, now: 1 })
    expect(call.lines).toHaveLength(1)
    call = voiceReducer(call, { type: "event", event: { callId: "c1", type: "heard", id: "u1", text: "", final: true }, now: 2 })
    expect(call.lines).toHaveLength(0)
  })
})

describe("qca voice bridge", () => {
  test("builds recap from recent messages", () => {
    const conv = makeConversation({
      messages: [
        { id: "m1", role: "user", text: "看一下今天的任务", at: 1, streaming: false },
        { id: "m2", role: "agent", text: "一共还有三项。", at: 2, streaming: false },
      ],
    })
    expect(qcaRecapOf(conv, "助手")).toBe("用户：看一下今天的任务\n助手：一共还有三项。")
  })

  test("returns assistant reply once complete", () => {
    const base = makeEntry(makeConversation({
      messages: [{ id: "m1", role: "agent", text: "旧回复", at: 1, streaming: false }],
    }))
    const mark = qcaMarkOf(base, "新问题", 1_000)

    const running = makeEntry(makeConversation({
      outcome: "running",
      messages: [
        { id: "m1", role: "agent", text: "旧回复", at: 1, streaming: false },
        { id: "m2", role: "user", text: "新问题", at: 1_050, streaming: false },
      ],
    }))
    expect(qcaVoiceReply(running, mark, 2_000)).toBeNull()

    const done = makeEntry(makeConversation({
      outcome: "complete",
      messages: [
        { id: "m1", role: "agent", text: "旧回复", at: 1, streaming: false },
        { id: "m2", role: "user", text: "新问题", at: 1_050, streaming: false },
        { id: "m3", role: "agent", text: "新答案已完成。", at: 2_000, streaming: false },
      ],
    }))
    expect(qcaVoiceReply(done, mark, 2_200)).toBe("新答案已完成。")
  })

  test("surfaces A2A questions and refuses silent approvals", () => {
    const base = makeEntry(makeConversation())
    const mark = qcaMarkOf(base, "部署一下", 1_000)

    const asking = makeEntry(makeConversation({ outcome: "waiting" }), {
      a2a: { runId: "r1", revision: 1, question: "部署到哪个环境？" },
    })
    expect(qcaVoiceReply(asking, mark, 1_500)).toBe("Agent 问用户：部署到哪个环境？")

    const approval = makeEntry(makeConversation({
      outcome: "waiting",
      pendingTool: { toolUseId: "t1", name: "deploy", kind: "mcp", input: {}, status: "waiting" },
    }))
    expect(qcaVoiceReply(approval, mark, 1_500)).toContain("屏幕上确认")
  })

  test("returns actionError immediately", () => {
    const entry = makeEntry(makeConversation(), { actionError: "连接失败" })
    const mark = qcaMarkOf(undefined, "hello", 1_000)
    expect(qcaVoiceReply(entry, mark, 1_100)).toBe("没有办成：连接失败")
  })

  test("reconciling a QCA reply cannot consume later voice turns", () => {
    const mark = qcaMarkOf(undefined, "我的话", 1_000)
    const old = { id: "old", role: "agent" as const, text: "旧回复", at: 1, streaming: false }
    expect(qcaVoiceReply(makeEntry(makeConversation({ messages: [old] })), mark, 1_200)).toBeNull()
    const messages = [old, { id: "u", role: "user" as const, text: "我的话", at: 2, streaming: false }, { ...old, id: "a", text: "新回复" }]
    expect(qcaVoiceReply(makeEntry(makeConversation({ messages }), { load: "loading" }), mark, 1_500)).toBeNull()
    expect(qcaVoiceReply(makeEntry(makeConversation({ messages })), mark, 2_000)).toBe("新回复")
  })
})

describe("iOS voice wiring & keepDraft reducer", () => {
  test("SceneDelegate registers FlybotsVoicePlugin and project includes all voice files", () => {
    const root = resolve(import.meta.dir, "..")
    const scene = readFileSync(resolve(root, "ios/App/App/SceneDelegate.swift"), "utf8")
    const plist = readFileSync(resolve(root, "ios/App/App/Info.plist"), "utf8")
    const pbxproj = readFileSync(resolve(root, "ios/App/App.xcodeproj/project.pbxproj"), "utf8")

    expect(scene).toContain("bridge?.registerPluginInstance(FlybotsVoicePlugin())")
    expect(plist).toContain("<key>UIBackgroundModes</key>")
    expect(plist).toContain("<string>audio</string>")
    expect(pbxproj).toContain("FlybotsVoicePlugin.swift")
    expect(pbxproj).toContain("FlyVoice in Frameworks")
    expect(pbxproj).toContain("../../vendor/flyvoice")
    expect(plist).toContain("<string>family.fly.flybots.qca</string>")
    for (const file of ["VoiceProtocol.swift", "VoiceAudioEngine.swift", "VoiceSettingsView.swift", "VoiceCall.swift"]) {
      expect(readFileSync(resolve(root, "vendor/flyvoice/Sources/FlyVoice", file), "utf8").length).toBeGreaterThan(0)
    }
  })

  test("sendStarted without sentText keeps the user draft intact after sendOk", () => {
    const session = {
      id: "sess_voice",
      botId: "bot_1",
      title: "Voice test",
      status: "idle",
      updatedAt: 100,
      preview: "",
      outcome: "complete" as const,
    }
    let state = {
      ...initialWorkspace,
      conversations: {
        [session.id]: makeEntry(makeConversation({ sessionId: session.id }), { session }),
      },
      drafts: { [session.id]: "用户正在输入的草稿" },
    }
    state = workspaceReducer(state, {
      type: "sendStarted",
      sessionId: session.id,
      submission: "sub_voice_1",
    })
    state = workspaceReducer(state, {
      type: "sendOk",
      sessionId: session.id,
      session: { ...session, status: "running", outcome: "running", updatedAt: 200 },
    })
    expect(state.drafts[session.id]).toBe("用户正在输入的草稿")
  })
})

describe("pm voice bridge", () => {
  const baseSnapshot: PmChatSnapshot = {
    contacts: [{ id: "p1", name: "老王的PM", fingerprint: "ABCD", state: "active", status: "Active" }],
    conversation: {
      contactId: "p1",
      threads: [
        {
          id: "t1",
          state: "COMPLETED",
          cancelling: false,
          messages: [
            { id: "u1", role: "ROLE_USER", text: "上周汇报呢" },
            { id: "a1", role: "ROLE_AGENT", text: "已经发你了" },
          ],
        },
      ],
    },
  }

  test("builds recap from PM threads", () => {
    expect(pmRecapOf(baseSnapshot, "老王的PM")).toBe("用户：上周汇报呢\n老王的PM：已经发你了")
  })

  test("handles completed, input required, approval pending, and failed states", () => {
    const mark = pmMarkOf(baseSnapshot, 1_000)

    const approvalSnapshot: PmChatSnapshot = {
      ...baseSnapshot,
      conversation: {
        contactId: "p1",
        threads: [
          {
            id: "t2",
            state: "SUBMITTED",
            cancelling: false,
            ownerApproval: "pending",
            messages: [{ id: "u2", role: "ROLE_USER", text: "查排期" }],
          },
          ...baseSnapshot.conversation!.threads,
        ],
      },
    }
    expect(pmVoiceReply(approvalSnapshot, mark)).toContain("Mac 端审批")

    const questionSnapshot: PmChatSnapshot = {
      ...baseSnapshot,
      conversation: {
        contactId: "p1",
        threads: [
          {
            id: "t2",
            state: "INPUT_REQUIRED",
            cancelling: false,
            messages: [
              { id: "u2", role: "ROLE_USER", text: "查排期" },
              { id: "a2", role: "ROLE_AGENT", text: "哪个项目的排期？" },
            ],
          },
          ...baseSnapshot.conversation!.threads,
        ],
      },
    }
    expect(pmVoiceReply(questionSnapshot, mark)).toBe("PM 问用户：哪个项目的排期？")

    const doneSnapshot: PmChatSnapshot = {
      ...baseSnapshot,
      conversation: {
        contactId: "p1",
        threads: [
          {
            id: "t2",
            state: "COMPLETED",
            cancelling: false,
            messages: [
              { id: "u2", role: "ROLE_USER", text: "查排期" },
              { id: "a2", role: "ROLE_AGENT", text: "周五上线。" },
            ],
          },
          ...baseSnapshot.conversation!.threads,
        ],
      },
    }
    expect(pmVoiceReply(doneSnapshot, mark)).toBe("周五上线。")

    const failedSnapshot: PmChatSnapshot = {
      ...baseSnapshot,
      conversation: {
        contactId: "p1",
        threads: [
          {
            id: "t2",
            state: "FAILED",
            cancelling: false,
            messages: [
              { id: "u2", role: "ROLE_USER", text: "查排期" },
              { id: "a2", role: "ROLE_AGENT", text: "权限不足" },
            ],
          },
          ...baseSnapshot.conversation!.threads,
        ],
      },
    }
    expect(pmVoiceReply(failedSnapshot, mark)).toBe("任务失败：权限不足")
  })
})
