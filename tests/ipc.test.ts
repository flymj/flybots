import { describe, expect, test } from "bun:test"
import { CHANNELS, CONVERSATION_ID, IpcValidationError, LIMITS, OPAQUE_ID, isTrustedSenderUrl, parseExternalUrl, parsers, runChannel } from "../src/shared/ipc.ts"
import { CONVERSATION_ID_PATTERN } from "../vendor/voxloom-agent-client/src/index.ts"

const reject = (channel: keyof typeof parsers, payload: unknown): void => { expect(() => parsers[channel](payload)).toThrow(IpcValidationError) }

describe("validators", () => {
  test("accept the documented shapes", () => {
    expect(parsers[CHANNELS.runsStart]({ botId: "voxloom", agent: { ownerAccountId: "acc", agentId: "agt" }, input: "hi", conversation: "c-1" })).toMatchObject({ input: "hi" })
    expect(parsers[CHANNELS.runsReply]({ botId: "voxloom", runId: "r1", expectedRevision: 3, message: "yes" })).toMatchObject({ expectedRevision: 3 })
    expect(parsers[CHANNELS.runsApprove]({ botId: "voxloom", runId: "r1", approvalId: "ap1", expectedRevision: 0, decision: "reject" })).toMatchObject({ decision: "reject" })
    expect(parsers[CHANNELS.appStatus](undefined)).toBeUndefined()
  })

  test("reject wrong shapes, extra fields and arguments where none are taken", () => {
    reject(CHANNELS.agentsList, undefined)
    reject(CHANNELS.agentsList, "voxloom")
    reject(CHANNELS.agentsList, { botId: 1 })
    reject(CHANNELS.agentsList, { botId: "voxloom", extra: true })
    reject(CHANNELS.agentsList, [{ botId: "voxloom" }])
    reject(CHANNELS.appStatus, { x: 1 })
    reject(CHANNELS.runsApprove, { botId: "b", runId: "r", approvalId: "a", expectedRevision: 1, decision: "maybe" })
    reject(CHANNELS.runsReply, { botId: "b", runId: "r", expectedRevision: -1, message: "x" })
    reject(CHANNELS.runsReply, { botId: "b", runId: "r", expectedRevision: 1.5, message: "x" })
    reject(CHANNELS.runsReply, { botId: "b", runId: "r", expectedRevision: "1", message: "x" })
  })

  test("reject over-long strings, empty input and ids outside the safe alphabet", () => {
    const base = { botId: "voxloom", agent: { ownerAccountId: "o", agentId: "a" }, input: "hi", conversation: "c" }
    reject(CHANNELS.runsStart, { ...base, input: "x".repeat(LIMITS.input + 1) })
    reject(CHANNELS.runsStart, { ...base, input: "   " })
    reject(CHANNELS.runsStart, { ...base, conversation: "has space" })
    reject(CHANNELS.runsStart, { ...base, conversation: "x".repeat(65) })
    reject(CHANNELS.runsStart, { ...base, botId: "a/b" })
    reject(CHANNELS.runsStart, { ...base, agent: { ownerAccountId: "o", agentId: "../x" } })
    reject(CHANNELS.runsReply, { botId: "b", runId: "r", expectedRevision: 1, message: "x".repeat(LIMITS.reply + 1) })
    reject(CHANNELS.runsAttach, { botId: "b", runId: "x".repeat(LIMITS.id + 1) })
    reject(CHANNELS.runsAttach, { botId: "b", runId: "run\n1" })
    reject(CHANNELS.conversationsRuns, { botId: "b", conversationId: "a b" })
  })

  test("openExternal takes http and https only, without credentials", () => {
    expect(parseExternalUrl("https://example.com/a?b=1")).toBe("https://example.com/a?b=1")
    expect(parseExternalUrl("http://127.0.0.1:4000/")).toBe("http://127.0.0.1:4000/")
    for (const url of ["file:///etc/passwd", "javascript:alert(1)", "data:text/html,x", "ftp://example.com", "mailto:a@b.c", "vbscript:x", "chrome://settings", "//example.com", "not a url", "https://user:pw@example.com/", "", `https://example.com/${"a".repeat(LIMITS.url)}`]) {
      expect(() => parseExternalUrl(url)).toThrow(IpcValidationError)
    }
    reject(CHANNELS.openExternal, { url: 5 })
    reject(CHANNELS.openExternal, "https://example.com")
  })

  test("run channels are derived from validated ids only, and the id alphabet cannot form another channel", () => {
    expect(runChannel("run-1")).toBe("flybots:run:run-1")
    expect(OPAQUE_ID.test("flybots:app.status\u0000")).toBe(false)
    expect(OPAQUE_ID.test("a b")).toBe(false)
  })

  test("the conversation id pattern equals the SDK's", () => { expect(CONVERSATION_ID.source).toBe(CONVERSATION_ID_PATTERN.source) })

  test("only the app's own page is a trusted sender", () => {
    const page = "file:///app/dist/renderer/index.html"
    expect(isTrustedSenderUrl(page, page)).toBe(true)
    expect(isTrustedSenderUrl("file:///tmp/evil.html", page)).toBe(false)
    expect(isTrustedSenderUrl("https://example.com", page)).toBe(false)
    expect(isTrustedSenderUrl(undefined, page)).toBe(false)
  })
})
