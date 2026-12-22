import { expect, test } from "bun:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { Chat } from "../src/renderer/components/Chat.tsx"
import { chatReducer, emptyChat, runsToFollow } from "../src/renderer/state/chat.ts"

const run = { runId: "run", status: "running", input: "Original request", createdAt: 1, question: null, resultText: null, changes: [] }
const history = (extra = {}) => ({ type: "history", turns: [{ input: run.input, run, ...extra }] })
const event = (readSeq, body, at = readSeq) => ({ type: "event", runId: run.runId, event: { readSeq, at, event: body } })
const steer = (inputId, text) => ({ kind: "user.steer", inputId, text })
const progress = (outputId, text) => ({ kind: "body.commit", purpose: "progress", outputId, text })
const render = chat => renderToStaticMarkup(createElement(Chat, { chat, agentName: "Agent", agentIcon: "indigo-orbit", busyKeys: new Set(), actions: {} }))

test("an accepted follow-up closes the visible reply and takes over the stream on the same run", () => {
  let chat = [history(), event(1, { kind: "body.delta", outputId: "body", delta: "Original prefix." }),
    { type: "steered", runId: "run", id: "s", input: "Add the deadline", at: 9000 },
  ].reduce(chatReducer, emptyChat)
  const [old, next] = render(chat).split("Add the deadline")
  expect(old).toContain("Original prefix.")
  expect(old).not.toContain("bubble agent streaming")
  expect(next).toContain("Waiting for Agent to reply")
  chat = [event(2, steer("s", "Add the deadline"), 10),
    event(3, { kind: "body.delta", outputId: "body", delta: "Friday." }, 10),
  ].reduce(chatReducer, chat)
  const ongoing = render(chat).split("Add the deadline")
  expect(ongoing).toHaveLength(2)
  expect(ongoing[0]).not.toContain("Friday.")
  expect(ongoing[1]).toContain("bubble agent streaming")
  expect(ongoing[1]).not.toContain("Original prefix.")
  expect(ongoing[1]).toContain("Friday.")
  expect(runsToFollow(chat)).toEqual(["run"])
  chat = [event(4, { kind: "body.commit", outputId: "body", text: "Original prefix.Friday." }),
    event(5, { kind: "body.commit", outputId: "result", text: "Original prefix.Friday." }),
    event(6, { kind: "terminal", code: "completed" }),
  ].reduce(chatReducer, chat)
  const done = render(chat)
  expect(done.split("Original prefix.")).toHaveLength(2)
  expect(done.split("Friday.")).toHaveLength(2)
  expect(done.indexOf("Original prefix.")).toBeLessThan(done.indexOf("Add the deadline"))
  expect(done.indexOf("Friday.")).toBeGreaterThan(done.indexOf("Add the deadline"))
  chat = chatReducer(chat, history({ run: { ...run, status: "completed", resultText: "Original prefix.Friday." },
    steers: [{ id: "s", text: "Add the deadline", at: 10 }] }))
  expect(render(chat)).toBe(done)
})

test("history and replay show each progress update once, readable while the run is still working", () => {
  const notes = [{ id: "a", text: "First check", at: 2 }, { id: "b", text: "Second check", at: 3 }]
  const chat = [history({ progress: notes, steers: [{ id: "s", text: "Check latest", at: 4 }] }),
    event(1, progress("a", "First check"), 2), event(2, progress("b", "Second check"), 3),
    event(3, steer("s", "Check latest"), 4), event(4, progress("c", "Pulled latest"), 4),
    event(5, steer("again", "Also test"), 4), event(6, progress("d", "Tests running"), 4),
  ].reduce(chatReducer, emptyChat)
  const [first, rest] = render(chat).split("Check latest")
  const [second, third] = rest.split("Also test")
  // The run is still working: nothing is folded away yet.
  expect(first).not.toContain("aria-expanded")
  expect(first.split("First check")).toHaveLength(2)
  expect(first.split("Second check")).toHaveLength(2)
  expect(second).toContain("Pulled latest")
  expect(second).not.toContain("Tests running")
  expect(third).toContain("Tests running")
})

test("a final status recovered after a steer keeps the earlier answer and completes the latest reply", () => {
  const chat = [history(), event(1, { kind: "body.commit", outputId: "one", text: "Initial answer." }),
    event(2, steer("s", "What changed?")),
    { type: "reconciled", run: { ...run, status: "completed", resultText: "New answer." } },
  ].reduce(chatReducer, emptyChat)
  const [first, latest] = render(chat).split("What changed?")
  expect(first).toContain("Initial answer.")
  expect(latest).toContain("New answer.")
})

test("a delayed stream acknowledgement keeps the prefix that was visible when the follow-up was accepted", () => {
  const chat = [history(), event(1, { kind: "body.delta", outputId: "o", delta: "Before." }),
    { type: "steered", runId: "run", id: "s", input: "Follow up", at: 100 },
    event(2, { kind: "body.delta", outputId: "o", delta: "After." }), event(3, steer("s", "Follow up")),
  ].reduce(chatReducer, emptyChat)
  const [old, active] = render(chat).split("Follow up")
  expect(old).not.toContain("After.")
  expect(active).toContain("After.")
})

test("a delivery continuation arriving after history attaches only once to the new run", () => {
  const previous = { ...run, status: "cancelled", resultText: "Visible prefix" }
  const next = { ...run, runId: "next", input: "New direction", createdAt: 10 }
  const receipt = { type: "continued", previous, run: next, input: next.input }
  const first = [history(), receipt].reduce(chatReducer, emptyChat)
  expect(runsToFollow(first)).toEqual(["next"])
  const chat = [
    { type: "history", turns: [{ run: previous, input: run.input }, { run: next, input: next.input }] },
    { ...event(1, { kind: "body.delta", outputId: "reply", delta: "Reply underway." }), runId: "next" },
    receipt,
    event(7, { kind: "body.delta", outputId: "obsolete", delta: "Late old token." }),
  ].reduce(chatReducer, emptyChat)
  expect(chat.turns.map(turn => turn.runId)).toEqual(["run", "next"])
  const [old, active] = render(chat).split(next.input)
  expect(old).toContain("Visible prefix")
  expect(old).not.toContain("Late old token.")
  expect(active).toContain("Reply underway.")
})

test("a triggered routine renders only the Agent reply with no user bubble and hides silent runs", () => {
  const routinePrompt = "Check every morning and summarize issues, reply NO_REPLY if none."
  const chat = chatReducer(emptyChat, {
    type: "history",
    turns: [
      {
        input: routinePrompt,
        origin: "routine",
        run: { ...run, runId: "rt-1", status: "completed", input: "", outcomeKind: "notify", resultText: "2 new issues need attention." },
      },
      {
        input: "",
        origin: "routine",
        run: { ...run, runId: "rt-2", status: "completed", input: "", outcomeKind: "silent", resultText: "NO_REPLY" },
      },
      {
        input: "",
        origin: "routine",
        run: { ...run, runId: "rt-3", status: "running", input: "", resultText: null },
      },
    ],
  })
  const html = render(chat)
  expect(html).not.toContain("bubble user")
  expect(html).not.toContain(routinePrompt)
  expect(html).not.toContain("NO_REPLY")
  expect(html).toContain("2 new issues need attention.")
  expect(html).toContain("Running routine…")
  expect(html).toContain('data-origin="routine"')
})
