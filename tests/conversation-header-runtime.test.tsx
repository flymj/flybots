import { describe, expect, test } from "bun:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { ConversationHeader, ConversationSidebar } from "../src/renderer/components/ConversationHeader.tsx"
import { AgentActions } from "../src/renderer/components/AgentActions.tsx"

const noop = () => undefined

describe("ConversationHeader 军机处 and ConversationSidebar actions", () => {
  test("ConversationHeader merges model and effort into a single 军机处 trigger pill", () => {
    const html = renderToStaticMarkup(createElement(ConversationHeader, {
      agentName: "flyclaw",
      agentRef: "o/a1",
      model: {
        value: "bailian.qwen4-max",
        busy: false,
        error: null,
        onPick: noop,
        options: [
          { value: "", label: "Default (now Bailian-MU ptg-qwen4-max)" },
          { value: "bailian.qwen4-max", label: "Bailian-MU ptg-qwen4-max" },
          { value: "acp:qodercli", label: "Qoder CLI (ACP)" },
        ],
      },
      effort: {
        value: "high",
        busy: false,
        error: null,
        onPick: noop,
        options: [
          { value: "", label: "Model default" },
          { value: "high", label: "High" },
        ],
      },
    }))
    expect(html).toContain('aria-label="军机处"')
    expect(html).toContain("军机处")
    expect(html).toContain("Bailian-MU ptg-qwen4-max")
    expect(html).toContain("· High")
    // Collapsed by default: no wide inline <select> controls crowding the header bar.
    expect(html).not.toContain("<select")
  })

  test("ConversationHeader shows ACP model seamlessly in the same 军机处 trigger", () => {
    const html = renderToStaticMarkup(createElement(ConversationHeader, {
      agentName: "flyclaw",
      agentRef: "o/a1",
      model: {
        value: "acp:qodercli",
        busy: false,
        error: null,
        onPick: noop,
        options: [
          { value: "bailian.qwen4-max", label: "Bailian-MU ptg-qwen4-max" },
          { value: "acp:qodercli", label: "Qoder CLI (ACP)" },
        ],
      },
    }))
    expect(html).toContain('aria-label="军机处"')
    expect(html).toContain("Qoder CLI (ACP)")
  })

  test("ConversationSidebar renders New group, Agent settings, and 助手名片 in the right rail", () => {
    const html = renderToStaticMarkup(createElement(ConversationSidebar, {
      agentName: "flyclaw",
      agentRef: "o/a1",
      newGroup: { agentName: "flyclaw", disabled: null, onOpen: noop },
      onOpenSettings: noop,
      publicProfile: {
        description: "Personal coding assistant.",
        skills: [{ id: "s1", name: "Code Review", description: "Reviews diffs", tags: ["git"], examples: ["Review HEAD"] }],
      },
      schedules: [],
      schedulesSupported: true,
      schedulesError: null,
    }))
    expect(html).toContain('aria-label="New group with flyclaw"')
    expect(html).toContain("New group…")
    expect(html).toContain("Agent settings")
    expect(html).toContain("助手名片")
    expect(html).toContain("Personal coding assistant.")
    expect(html).toContain("Code Review")
  })

  test("AgentActions renders Delete Agent… in the actions popover when onDelete is given", () => {
    const html = renderToStaticMarkup(createElement(AgentActions, { name: "qoder大屎", onDelete: noop }))
    expect(html).toContain("Delete Agent…")
    expect(html).toContain("agent-action-danger")
  })
})
