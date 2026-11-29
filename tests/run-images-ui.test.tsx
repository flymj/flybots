// Pictures in an Agent's own conversation: the composer's attach button and chips, the pictures in the user's bubble (a preview, else "[image: name]" with
// the quiet line that says why), and the state around them.
import { describe, expect, test } from "bun:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { blobUrl, type StagedView } from "../src/shared/attachments.ts"
import { Composer } from "../src/renderer/components/Composer.tsx"
import { TurnImages } from "../src/renderer/components/Chat.tsx"
import type { Staging } from "../src/renderer/hooks/use-staging.ts"
import { chatReducer, emptyChat } from "../src/renderer/state/chat.ts"

const noop = () => undefined
const H = (n: number): string => `handle${String(n).padStart(16, "0")}`
const picture = (n: number, over: Partial<StagedView> = {}): StagedView => ({ handle: H(n), name: `p${n}.png`, size: 4096, kind: "image", typeWords: "PNG image", private: false, previewHandle: H(n + 50), ...over })
const staging = (over: Partial<Staging> = {}): Staging => ({ staged: [], problems: [], busy: false, progress: {}, choose: async () => undefined, paste: async () => undefined, drop: async () => undefined, remove: noop, setPrivate: noop, dismissProblems: noop, submit: (_files, deliver) => deliver(), ...over })
const gate = { enabled: true, reason: null, canCancel: false }
const draw = (props: Partial<Parameters<typeof Composer>[0]> = {}) => renderToStaticMarkup(createElement(Composer, { gate, agentName: "Builder", onSend: async () => true, onCancel: noop, notice: null, ...props }))

describe("the conversation's composer", () => {
  test("an engine that takes pictures or files gets an Attach button; one that does not gets a disabled button that says why, and no chips", () => {
    expect(draw({ staging: staging() })).toContain('aria-label="Attach files or pictures"')
    const old = draw({ imagesReason: "This engine cannot take images in a conversation yet. Update VoxLoom (`voxloom update`) to attach images." })
    expect(old).toMatch(/<button[^>]*aria-label="Attach files or pictures \(not available\)"[^>]*disabled/u)
    expect(old).toContain("cannot take images in a conversation")
    expect(draw()).not.toContain("Attach files or pictures")
  })
  test("staged pictures show their previews through the protocol with no private choice (that is a group's)", () => {
    const html = draw({ staging: staging({ staged: [picture(1), picture(2)] }) })
    expect(html).toContain(`src="${blobUrl(H(51))}"`)
    expect(html).toContain("p2.png")
    expect(html).not.toContain("must not learn")
  })
  test("Send is possible with only a picture", () => {
    expect(draw({ staging: staging({ staged: [picture(1)] }) })).toMatch(/class="primary"(?![^>]*disabled)[^>]*>Send/u)
    expect(draw({ staging: staging() })).toMatch(/class="primary"[^>]*disabled[^>]*>Send/u)
  })
})

describe("the user's bubble", () => {
  test("pictures sent in this session show their previews", () => {
    const html = renderToStaticMarkup(createElement(TurnImages, { images: [{ name: "a.png", previewHandle: H(1) }, { name: "b.jpg", previewHandle: H(2) }] }))
    expect(html).toContain(`src="${blobUrl(H(1))}"`)
    expect(html).not.toContain("[image:")
    expect(html).not.toContain("does not return them")
  })
  test("after a reload only the names are known: [image: name], with the reason in a quiet line", () => {
    const html = renderToStaticMarkup(createElement(TurnImages, { images: [{ name: "a.png" }, { name: "b.jpg", previewHandle: H(2) }] }))
    expect(html).toContain("[image: a.png]")
    expect(html).toContain(`src="${blobUrl(H(2))}"`)
    expect(html).toContain("the engine does not return them")
  })
})

describe("the chat state", () => {
  test("a message sent with pictures keeps them on its turn, and a refusal is shown by the composer", () => {
    let chat = chatReducer(emptyChat, { type: "sending", key: "k1", input: "what is this", images: [{ name: "a.png", previewHandle: H(1) }] })
    expect(chat.turns[0]!.images).toEqual([{ name: "a.png", previewHandle: H(1) }])
    chat = chatReducer(chat, { type: "send_failed", key: "k1", error: { code: "invalid_request", message: "This Agent's model cannot see images. Pick a model with vision, or send text." } })
    expect(chat.notice?.message).toBe("This Agent's model cannot see images. Pick a model with vision, or send text.")
    expect(chatReducer(emptyChat, { type: "sending", key: "k2", input: "hi" }).turns[0]).not.toHaveProperty("images")
  })
  test("history brings back what main still knows of a run's pictures", () => {
    const run = { runId: "run-1", status: "completed", createdAt: 1, resultText: "a cat", approvals: [], changes: [] } as never
    const chat = chatReducer(emptyChat, { type: "history", turns: [{ input: "what is this", run, images: [{ name: "a.png" }] }] })
    expect(chat.turns[0]!.images).toEqual([{ name: "a.png" }])
  })
})
