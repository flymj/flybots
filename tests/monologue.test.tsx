import { describe, expect, test } from "bun:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import {
  acceptMonologueLine,
  monologueFromActivityItems,
  rollingMonologue,
  sanitizeWireMonologue,
  selectA2aMonologueStages,
} from "../vendor/voxloom-agent-client/src/narration.ts"
import { parseGroupStreamView } from "../src/shared/groups.ts"
import { toGroupLiveView } from "../src/main/project.ts"
import { activityOf, emptyTimeline, timelineReducer } from "../src/renderer/state/groups.ts"
import { GroupTimeline } from "../src/renderer/components/GroupTimeline.tsx"
import { a2aEventsOf, initialWorkspace, workspaceReducer, type WorkspaceApi } from "../src/qca-ui/useQcaWorkspace.ts"
import { ConversationView } from "../src/qca-ui/ConversationView.tsx"
import { NO_MEMORY_HEAD } from "../src/shared/group-memory.ts"
import { NO_FILES_VIEW } from "../src/shared/attachments.ts"
import type { GroupDetailView } from "../src/shared/groups.ts"
import type { QcaBot, QcaSession } from "../src/qca-ui/model.ts"

const A1 = { ownerAccountId: "acct-owner", agentId: "a1" }
const G = "G0000000000000000000000001"

describe("human-intent monologue helpers", () => {
  test("accepts natural colleague thoughts and rejects plumbing, paths, code blocks, and secrets", () => {
    expect(acceptMonologueLine("先确认一下为什么这次任务会触发知识库握手失败。")).toBe("先确认一下为什么这次任务会触发知识库握手失败。")
    expect(acceptMonologueLine("已经排除了上游端口问题，接下来看看本地凭证文件的状态变化。")).toBe("已经排除了上游端口问题，接下来看看本地凭证文件的状态变化。")
    expect(acceptMonologueLine("调用 skill.activate 加载一下排障技能")).toBeNull()
    expect(acceptMonologueLine("正在读取 /Users/flymj/.voxloom/credentials.json")).toBeNull()
    expect(acceptMonologueLine("```bash\nls -la\n```")).toBeNull()
    expect(acceptMonologueLine("使用 sk-live-1234567890abcdef1234 重试")).toBeNull()
    expect(acceptMonologueLine("- 第一步\n- 第二步")).toBeNull()
  })

  test("rolling window deduplicates and keeps the newest 4 thoughts in chronological order", () => {
    const lines = rollingMonologue([
      "先核对最近一次报错时间点。",
      "日志里看到并不是上游超时。",
      "日志里看到并不是上游超时。",
      "排查下来是凭证文件元数据被定时任务碰到了。",
      "顺便把只读数据库的等待时间也检查一遍。",
      "根因已经清楚，准备整理结论。",
    ])
    expect(lines).toEqual([
      "日志里看到并不是上游超时。",
      "排查下来是凭证文件元数据被定时任务碰到了。",
      "顺便把只读数据库的等待时间也检查一遍。",
      "根因已经清楚，准备整理结论。",
    ])
  })

  test("extracts human plan titles and notes from activity without exposing raw tool names", () => {
    const lines = monologueFromActivityItems([
      { seq: 1, at: 1, kind: "tool", phase: "called", name: "bash", input: JSON.stringify({ command: "ls -la" }) },
      { seq: 2, at: 2, kind: "tool", phase: "called", name: "control.submit_plan", input: JSON.stringify({ items: [{ id: "p1", title: "排查知识库握手报错原因", status: "in_progress" }] }) },
      { seq: 3, at: 3, kind: "tool", phase: "called", name: "control.update_plan_item", input: JSON.stringify({ changes: [{ id: "p1", status: "completed", note: "已确认是定时任务触发了权限重写。" }] }) },
    ])
    expect(lines).toEqual([
      "先着手：排查知识库握手报错原因",
      "已确认是定时任务触发了权限重写。",
    ])
    expect(lines.join(" ")).not.toContain("bash")
    expect(lines.join(" ")).not.toContain("control.")
  })

  test("sanitizes wire monologue frames across projection, preload guard, group reducer, and GroupTimeline", () => {
    const projected = toGroupLiveView({
      type: "turn.typing",
      groupId: G,
      agent: A1,
      chainId: "c",
      grantSeq: 2,
      monologue: ["  先核对最近记录。\n", "sk-secret-1234567890abcdef", "准备整理最终答复。"],
    }, "acct-owner")
    expect(projected).toEqual({
      type: "turn.typing",
      agent: A1,
      grantSeq: 2,
      monologue: ["先核对最近记录。", "准备整理最终答复。"],
    })
    const parsed = parseGroupStreamView({ type: "live", botId: "voxloom", groupId: G, frame: projected })
    expect(parsed).toEqual({ type: "live", botId: "voxloom", groupId: G, frame: projected! })

    let tl = timelineReducer(emptyTimeline, { type: "events", events: [{ seq: 2, at: 1000, eventId: "evt-00000002", type: "turn.granted", agent: A1, reason: "mention", triggerSeq: 1 }] })
    tl = timelineReducer(tl, { type: "live", frame: projected! })
    // A subsequent bare heartbeat frame never clears the current monologue.
    tl = timelineReducer(tl, { type: "live", frame: { type: "turn.typing", agent: A1, grantSeq: 2 } })
    expect(activityOf(tl)).toEqual([{ agent: A1, grantSeq: 2, text: "", monologue: ["先核对最近记录。", "准备整理最终答复。"] }])

    const detail: GroupDetailView = {
      groupId: G, botId: "voxloom", place: { homeBotId: "voxloom", homeName: "This computer", viaHome: true, away: false, reason: null, since: null, legacy: false },
      name: "Test", routing: { policy: "mention_only" }, memberCount: 2, agentCount: 1, headSeq: 2, lastActivityAt: 1000, lastMessage: null, readSeq: 0, unread: 0,
      chain: { maxRuns: 12, maxRunsPerAgent: 3 }, openRouting: false, a2aMembers: false, floor: "running", waitSeconds: 1800,
      people: { multiPerson: false, myRole: "admin", closed: null },
      members: [
        { kind: "you", name: "You", handle: "You", role: "admin", via: [A1], own: false },
        { kind: "agent", agent: A1, name: "Builder", handle: "Builder", role: "member" },
      ],
      activeTurns: [], waiting: [], queued: [], memory: NO_MEMORY_HEAD, files: NO_FILES_VIEW,
    }
    const html = renderToStaticMarkup(createElement(GroupTimeline, {
      timeline: tl, detail, iconOf: () => "indigo-orbit", actions: { retry: () => undefined, dismiss: () => undefined, loadEarlier: () => undefined },
    }))
    // Progress is normal text, and one line says the Agent is at work.
    expect(html).not.toContain("monologue-box")
    expect(html).toContain("先核对最近记录。")
    expect(html).toContain("准备整理最终答复。")
    expect(html).not.toContain("is thinking")
    expect(html.match(/role="status"/g)).toHaveLength(1)
    expect(html).toContain("Builder is working…")

    // Streaming delta replaces the progress and transitions into the answer bubble.
    tl = timelineReducer(tl, { type: "live", frame: { type: "message.delta", agent: A1, grantSeq: 2, delta: "结论如下" } })
    expect(activityOf(tl)).toEqual([{ agent: A1, grantSeq: 2, text: "结论如下" }])
    expect(sanitizeWireMonologue(["   "])).toBeUndefined()
  })

  test("A2A progress commits are normal prose while it works and fold to one line once the reply lands", () => {
    const bot: QcaBot = { id: "a2a-bot", name: "Holmes", region: "global", templateId: "t", identityId: "i", description: "", accent: "#3b82f6" }
    const session: QcaSession = { id: "sess_1", botId: bot.id, title: "", status: "running", updatedAt: 1, preview: "", outcome: "running" }
    const progressEvents = [
      ...a2aEventsOf(session.id, "task-1", { readSeq: 1, at: 1, event: { kind: "stage", code: "run_started" } }),
      ...a2aEventsOf(session.id, "task-1", { readSeq: 2, at: 2, event: { kind: "stage", code: "tool_batch" } }),
      ...a2aEventsOf(session.id, "task-1", { readSeq: 3, at: 3, event: { kind: "body.commit", outputId: "p1", purpose: "progress", text: "先查一下最近的报错背景。" } }),
      ...a2aEventsOf(session.id, "task-1", { readSeq: 4, at: 4, event: { kind: "body.commit", outputId: "p2", purpose: "progress", text: "已经定位到触发条件，正在整理结论。" } }),
    ]
    const selected = selectA2aMonologueStages(progressEvents.filter((ev) => ev.type === "session.stage").map((ev) => ({ text: ev.text ?? "" })))
    expect(selected.map((s) => s.text)).toEqual(["先查一下最近的报错背景。", "已经定位到触发条件，正在整理结论。"])

    const noop = () => {}
    const render = (events: typeof progressEvents) => {
      const state = workspaceReducer({ ...initialWorkspace, selectedSessionId: session.id }, {
        type: "history",
        sessionId: session.id,
        session,
        events: [{ id: "u1", sessionId: session.id, type: "user.message", at: 1, text: "帮忙看下原因" }, ...events],
      })
      const api: WorkspaceApi = {
        state, dispatch: noop, refreshCatalog: noop, reloadSessions: noop, send: noop, confirm: noop, cancel: noop,
        createSession: noop, createBot: noop, connect: noop, disconnect: noop, reloadCredentials: noop,
        registerNotifications: noop, unregisterNotifications: noop,
      }
      return renderToStaticMarkup(createElement(ConversationView, { api, bot, layout: "phone", onBack: noop, onToggleInspector: noop }))
    }

    const liveHtml = render(progressEvents)
    expect(liveHtml).not.toContain("monologue-box")
    expect(liveHtml.match(/class="live-line" role="status"/g)).toHaveLength(1)
    expect(liveHtml).toContain("先查一下最近的报错背景。")
    expect(liveHtml).toContain("已经定位到触发条件，正在整理结论。")
    expect(liveHtml).not.toContain("Running tools")

    const doneHtml = render([
      ...progressEvents,
      ...a2aEventsOf(session.id, "task-1", { readSeq: 5, at: 5, event: { kind: "body.commit", outputId: "ans", text: "根因已定位并修复。" } }),
      ...a2aEventsOf(session.id, "task-1", { readSeq: 6, at: 4_000, event: { kind: "terminal", code: "completed" } }),
    ])
    // The peer reports no tools, so its prose is counted as updates, not as steps.
    expect(doneHtml).toMatch(/class="process-head" aria-expanded="false">.*Worked for 4s · 2 updates<\/button><div class="turn-process" hidden="">.*根因已定位并修复。/s)
    expect(doneHtml).not.toContain("live-line")
    expect(doneHtml).not.toContain("Running tools")
  })
})
