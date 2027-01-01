// Task 5: the JavaScript side of the native bridge must stay typed-only.
// These tests drive the real mobileGateway against a recording fake of
// @capacitor/core and prove:
//  - exactly the FlybotsQca plugin is used, never an arbitrary name;
//  - every call carries only its contract's own keys — a PAT, an origin, a
//    URL or a header bag smuggled into an input object never crosses the bridge;
//  - optional fields are omitted, session results unwrap, events route by
//    session id, and unsubscribe removes the listener and detaches;
//  - native failures become actionable errors, including Capacitor's own
//    "not implemented" wording.
import { beforeEach, describe, expect, mock, test } from "bun:test"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import type { QcaEvent, QcaSession } from "../src/qca-ui/model.ts"

type RecordedCall = { method: string; args: unknown[] }
type ListenerSink = { event: string; fn: (frame: { sessionId: string; event: QcaEvent }) => void; removed: boolean }

const calls: RecordedCall[] = []
const registeredNames: string[] = []
const sinks: ListenerSink[] = []
const handlers = new Map<string, (...args: unknown[]) => Promise<unknown>>()

const sessionRow: QcaSession = {
  id: "sess_a", botId: "qca_bot", title: "A", status: "idle",
  updatedAt: 1, preview: "", outcome: "unknown",
}
const eventRow: QcaEvent = { id: "evt_1", sessionId: "sess_a", type: "agent.message", at: 2, text: "hello" }

const defaults: Record<string, unknown> = {
  credentialState: { region: "global", state: "connected" },
  connect: { region: "global", state: "connected" },
  disconnect: { region: "global", state: "missing" },
  catalog: { region: "global", bots: [], identities: [], environments: [], fetchedAt: 1 },
  createBot: { id: "qca_bot", region: "global", templateId: "tmpl_a", identityId: "idn_a", name: "Bot", description: "", accent: "#e8590c" },
  sessions: { sessions: [sessionRow] },
  session: sessionRow,
  history: { sessionId: "sess_a", events: [eventRow], hasMore: false },
  createSession: sessionRow,
  send: sessionRow,
  confirm: sessionRow,
  cancel: sessionRow,
  notificationState: { state: "connected" },
  registerNotifications: { state: "connected" },
  unregisterNotifications: { state: "unavailable" },
}

const fakePlugin = new Proxy({} as Record<string, unknown>, {
  get(_target, method) {
    if (typeof method !== "string") return undefined
    return (...args: unknown[]) => {
      calls.push({ method, args })
      const custom = handlers.get(method)
      if (custom) return custom(...args)
      if (method === "addListener") {
        const [event, fn] = args as [string, ListenerSink["fn"]]
        const sink: ListenerSink = { event, fn, removed: false }
        sinks.push(sink)
        return Promise.resolve({ remove: () => { sink.removed = true; return Promise.resolve() } })
      }
      if (method === "attach" || method === "detach") return Promise.resolve()
      return Promise.resolve(defaults[method] ?? {})
    }
  },
})

mock.module("@capacitor/core", () => ({
  registerPlugin: (name: string) => { registeredNames.push(name); return fakePlugin },
}))

const { mobileGateway } = await import("../src/mobile/gateway.ts")

const flush = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 0))
const lastCall = (method: string): RecordedCall => {
  const found = [...calls].reverse().find(entry => entry.method === method)
  if (!found) throw new Error(`no ${method} call was recorded`)
  return found
}
const payloadOf = (method: string): unknown => lastCall(method).args[0]

/** Polluted inputs: every forbidden field a careless caller might smuggle in. */
const smuggled = {
  pat: "qoder-pat-secret", token: "bearer-secret", authorization: "Bearer x",
  origin: "https://evil.example", url: "https://evil.example/api", baseUrl: "https://evil.example",
  headers: { authorization: "Bearer x" }, endpoint: "https://evil.example",
}

beforeEach(() => {
  calls.length = 0
  registeredNames.length = 0
  sinks.length = 0
  handlers.clear()
})

describe("the bridge is typed-only", () => {
  test("PM links returns only the selected local contact and no private fields", async () => {
    const { FlybotsQca } = await import("../src/mobile/plugin.ts")
    handlers.set("pmLinks", async () => ({ ...smuggled, invite: "private-card", contactId: "contact-1" }))
    const result = await (FlybotsQca.pmLinks as (arg: unknown) => Promise<unknown>)(smuggled)
    expect(payloadOf("pmLinks")).toEqual({})
    expect(result).toEqual({ contactId: "contact-1" })
  })

  test("PM chat crosses only public handles and projected conversation fields", async () => {
    const { FlybotsQca } = await import("../src/mobile/plugin.ts")
    handlers.set("pmChat", async () => ({ contacts: [{ id: "c", name: "PM", fingerprint: "f", state: "active", status: "Ready", proof: "secret" }],
      conversation: { contactId: "c", threads: [{ id: "t", state: "INPUT_REQUIRED", cancelling: false, messages: [{ id: "m", role: "ROLE_USER", text: "hello", key: "secret" }], secret: "private" }] }, invite: "private" }))
    const result = await FlybotsQca.pmChat({ op: "send", contactId: "c", text: "hello", submission: "s", ...smuggled })
    expect(payloadOf("pmChat")).toEqual({ op: "send", contactId: "c", text: "hello", submission: "s" })
    expect(JSON.stringify(result)).not.toMatch(/secret|private|proof|invite/)
    expect(result.conversation?.threads[0]?.messages[0]?.text).toBe("hello")
  })

  test("a failed PM list refresh preserves the last PM rows and ordinary agents", async () => {
    const { mobileGateway } = await import("../src/mobile/gateway.ts")
    handlers.set("a2aBots", async () => ({ bots: [{ id: "ordinary", kind: "a2a", name: "Peer", host: "", agentUrl: "", description: "", streaming: false, state: "ready" }] }))
    handlers.set("pmChat", async () => ({ contacts: [{ id: "c", name: "PM", fingerprint: "f", state: "active", status: "Ready" }] }))
    const gateway = mobileGateway()
    expect((await gateway.a2aBots()).map(item => item.id)).toEqual(["ordinary", "pm:c"])
    handlers.set("pmChat", async () => { throw new Error("temporarily unavailable") })
    expect((await gateway.a2aBots()).map(item => item.id)).toEqual(["ordinary", "pm:c"])
  })

  test("A2A retries a file-only send and reopens both directions offline for preview and save", async () => {
    const botId = "a2a-1"
    const picked = { handle: "h", name: "sent.bin", sizeBytes: 2, mediaType: "application/octet-stream" }
    const cache = new Map<string, string>()
    handlers.set("a2aBots", async () => ({ bots: [{ id: botId, agentUrl: "https://a2a-1.invalid/a2a/agents/x" }] }))
    handlers.set("a2aPickFiles", async () => ({ files: [picked] }))
    handlers.set("a2aReadFiles", async () => ({ files: [{ name: picked.name, mediaType: picked.mediaType, contentBase64: "AP8=" }] }))
    handlers.set("a2aArtifact", async raw => {
      const { botId, runId, revisionId, contentBase64 } = raw as Record<string, string>
      const key = JSON.stringify([botId, runId, revisionId])
      if (contentBase64 !== undefined) cache.set(key, contentBase64)
      return { contentBase64: cache.get(key) }
    })
    let offline = true
    handlers.set("a2aRequest", async raw => {
      if (offline) throw new Error("offline")
      const { body } = raw as { body?: string }
      const task = { id: "run1", status: { state: "TASK_STATE_COMPLETED" }, artifacts: [
        { artifactId: "reply", parts: [{ raw: "YWJj", filename: "reply.txt", mediaType: "text/plain" }] },
      ] }
      const reply = body ? { jsonrpc: "2.0", id: JSON.parse(body).id, result: { task } } : { name: "Peer", capabilities: {} }
      return { status: 200, headers: { "content-type": "application/json" }, bodyBase64: btoa(JSON.stringify(reply)) }
    })
    const gateway = mobileGateway()
    const files = await gateway.a2aPickFiles!({ botId, ...smuggled })
    expect(files).toEqual([picked])
    expect(payloadOf("a2aPickFiles")).toEqual({ botId })
    const backend = await gateway.a2aBackend({ botId })
    const input = { agent: { ownerAccountId: "peer.example", agentId: "a2a" }, input: "", fileRefs: [{ uploadId: files[0]!.handle }] }
    await expect(backend.startRun(input)).rejects.toThrow()
    expect(payloadOf("a2aReadFiles")).toEqual({ botId, handles: ["h"] })
    offline = false
    const run = await backend.startRun(input)
    expect(payloadOf("a2aReadFiles")).toEqual({ botId, handles: ["h"], release: true })
    offline = true
    calls.length = 0
    for (const [name, contentBase64] of [["sent.bin", "AP8="], ["reply.txt", "YWJj"]] as const) {
      const revisionId = run.artifacts!.find(file => file.name === name)!.revisionId
      for (const action of ["preview", "save"] as const) {
        await mobileGateway().a2aShowFile!({ botId, runId: run.taskId, revisionId, name, action, ...smuggled })
        expect(payloadOf("a2aShowFile")).toEqual({ botId, name, action, contentBase64 })
      }
    }
    calls.length = 0
    await mobileGateway().a2aSaveFiles!({ botId, runId: run.taskId, files: run.artifacts!.map(({ revisionId, name }) => ({ revisionId, name })), ...smuggled })
    const { contentBase64: zip, ...rest } = payloadOf("a2aShowFile") as { contentBase64: string }
    expect(rest).toEqual({ botId, name: "attachments.zip", action: "save" } as never)
    expect(Buffer.from(zip, "base64").subarray(0, 4).toString("latin1")).toBe("PK\u0003\u0004")
    expect(calls.some(call => call.method === "a2aRequest")).toBe(false)
    cache.clear()
    await expect(gateway.a2aShowFile!({ botId, runId: run.taskId, revisionId: run.artifacts![0]!.revisionId,
      name: picked.name, action: "save" })).rejects.toThrow(/expired/)
    expect(calls.filter(call => call.method === "a2aShowFile")).toHaveLength(1)
  })

  test("native attachment selection and an attachment-only send carry handles and metadata", async () => {
    const gateway = mobileGateway()
    const sessionId = "sess_a"
    const attachment = { id: "5303d5e8-02c7-4efe-a8bd-1cb54ad68285", name: "notes.md", size: 4 }
    handlers.set("pickAttachment", async () => ({ attachment }))
    const input = { sessionId, path: "/private/path", data: "bytes-never-cross", ...smuggled }
    expect(await gateway.pickAttachment?.(input)).toEqual(attachment)
    expect(payloadOf("pickAttachment")).toEqual({ sessionId })
    await gateway.send({ ...input, text: "", submission: "sub-file", attachmentIds: [attachment.id] })
    expect(payloadOf("send")).toEqual({ sessionId, text: "", submission: "sub-file", attachmentIds: [attachment.id] })
    await gateway.removeAttachment?.({ ...input, attachmentId: attachment.id })
    expect(payloadOf("removeAttachment")).toEqual({ sessionId, attachmentId: attachment.id })
  })
  test("uses exactly the FlybotsQca plugin, never another name", async () => {
    const gateway = mobileGateway()
    await gateway.credentialState({ region: "global" })
    expect(registeredNames.length).toBeGreaterThan(0)
    expect([...new Set(registeredNames)]).toEqual(["FlybotsQca"])
  })

  test("credentialState/connect/disconnect forward only the region", async () => {
    const gateway = mobileGateway()
    const polluted = { region: "global" as const, ...smuggled }
    await gateway.credentialState(polluted)
    await gateway.connect(polluted)
    await gateway.disconnect(polluted)
    expect(payloadOf("credentialState")).toEqual({ region: "global" })
    expect(payloadOf("connect")).toEqual({ region: "global" })
    expect(payloadOf("disconnect")).toEqual({ region: "global" })
  })

  test("catalog sends {} without a region and only the region with one", async () => {
    const gateway = mobileGateway()
    await gateway.catalog({})
    expect(payloadOf("catalog")).toEqual({})
    await gateway.catalog({ region: "cn", ...smuggled } as { region: "cn" })
    expect(payloadOf("catalog")).toEqual({ region: "cn" })
  })

  test("createBot forwards exactly the QcaBotCreate keys", async () => {
    const gateway = mobileGateway()
    const input = {
      region: "global" as const, name: "Bot", purpose: "help", identityId: "idn_a",
      environmentId: "env_a", submission: "sub-1", ...smuggled,
    }
    await gateway.createBot(input)
    expect(payloadOf("createBot")).toEqual({
      region: "global", name: "Bot", purpose: "help", identityId: "idn_a",
      environmentId: "env_a", submission: "sub-1",
    })
  })

  test("sessions forwards only botId and unwraps the session list", async () => {
    const gateway = mobileGateway()
    const rows = await gateway.sessions({ botId: "qca_bot", ...smuggled } as { botId: string })
    expect(payloadOf("sessions")).toEqual({ botId: "qca_bot" })
    expect(rows).toEqual([sessionRow])
  })

  test("session forwards only sessionId", async () => {
    const gateway = mobileGateway()
    await gateway.session({ sessionId: "sess_a", ...smuggled } as { sessionId: string })
    expect(payloadOf("session")).toEqual({ sessionId: "sess_a" })
  })

  test("changing the model forwards only model options and preserves an explicit reset", async () => {
    const gateway = mobileGateway()
    const target = { sessionId: "sess_a", submission: "sub-model", ...smuggled }
    await gateway.updateSessionModel!({ ...target, modelOverride: { model: "ultimate", effort: "high", ...smuggled } })
    expect(payloadOf("updateSessionModel")).toEqual({
      sessionId: "sess_a", submission: "sub-model", model: "ultimate", effort: "high",
    })
    await gateway.updateSessionModel!({ ...target, modelOverride: null })
    expect(payloadOf("updateSessionModel")).toEqual({ sessionId: "sess_a", submission: "sub-model", model: null })
    await expect(gateway.updateSessionModel!({ ...target, modelOverride: { model: "https://invalid.example" } })).rejects.toThrow("valid Qoder model")
    expect(calls.filter(call => call.method === "updateSessionModel")).toHaveLength(2)
  })

  test("history omits an undefined cursor and keeps a real one, never extra keys", async () => {
    const gateway = mobileGateway()
    await gateway.history({ sessionId: "sess_a", ...smuggled } as { sessionId: string })
    expect(payloadOf("history")).toEqual({ sessionId: "sess_a" })
    await gateway.history({ sessionId: "sess_a", after: "evt_9", ...smuggled } as { sessionId: string; after: string })
    expect(payloadOf("history")).toEqual({ sessionId: "sess_a", after: "evt_9" })
  })

  test("createSession omits an undefined title and forwards only its own keys", async () => {
    const gateway = mobileGateway()
    await gateway.createSession({ botId: "qca_bot", submission: "sub-2", ...smuggled } as { botId: string; submission: string })
    expect(payloadOf("createSession")).toEqual({ botId: "qca_bot", submission: "sub-2" })
    await gateway.createSession({ botId: "qca_bot", title: "Trip", submission: "sub-3" })
    expect(payloadOf("createSession")).toEqual({ botId: "qca_bot", title: "Trip", submission: "sub-3" })
  })

  test("session model options and override use only typed native fields", async () => {
    const gateway = mobileGateway()
    const models = [{ id: "ultimate", name: "Ultimate", efforts: [{ id: "high", name: "High" }] }]
    handlers.set("sessionModels", async () => ({ models }))
    expect(await gateway.sessionModels!("qca_bot")).toEqual(models)
    expect(payloadOf("sessionModels")).toEqual({ botId: "qca_bot" })
    await gateway.createSession({ botId: "qca_bot", submission: "sub-3", modelOverride: { model: "ultimate", effort: "high", ...smuggled } })
    expect(payloadOf("createSession")).toEqual({ botId: "qca_bot", submission: "sub-3", model: "ultimate", effort: "high" })
    await expect(gateway.createSession({ botId: "qca_bot", submission: "sub-4", modelOverride: { model: "https://invalid.example" } })).rejects.toThrow("valid Qoder model")
    expect(payloadOf("createSession")).toEqual({ botId: "qca_bot", submission: "sub-3", model: "ultimate", effort: "high" })
  })

  test("send forwards exactly sessionId, text and the idempotency submission", async () => {
    const gateway = mobileGateway()
    await gateway.send({ sessionId: "sess_a", text: "hi", submission: "sub-4", ...smuggled } as { sessionId: string; text: string; submission: string })
    expect(payloadOf("send")).toEqual({ sessionId: "sess_a", text: "hi", submission: "sub-4" })
  })

  test("confirm forwards exactly the decision keys", async () => {
    const gateway = mobileGateway()
    await gateway.confirm({ sessionId: "sess_a", toolUseId: "evt_tool", decision: "allow", submission: "sub-5", ...smuggled } as { sessionId: string; toolUseId: string; decision: "allow"; submission: string })
    expect(payloadOf("confirm")).toEqual({ sessionId: "sess_a", toolUseId: "evt_tool", decision: "allow", submission: "sub-5" })
  })

  test("cancel forwards exactly sessionId and submission", async () => {
    const gateway = mobileGateway()
    await gateway.cancel({ sessionId: "sess_a", submission: "sub-6", ...smuggled } as { sessionId: string; submission: string })
    expect(payloadOf("cancel")).toEqual({ sessionId: "sess_a", submission: "sub-6" })
  })

  test("notification methods carry no payload at all", async () => {
    const gateway = mobileGateway()
    await gateway.notificationState()
    await gateway.registerNotifications()
    await gateway.unregisterNotifications()
    for (const method of ["notificationState", "registerNotifications", "unregisterNotifications"]) {
      const args = lastCall(method).args
      expect(args.length === 0 || (args.length === 1 && typeof args[0] === "object" && args[0] !== null && Object.keys(args[0]).length === 0)).toBe(true)
    }
  })
})

describe("native failures become actionable errors", () => {
  test("Capacitor's 'not implemented' wording is replaced with a way out", async () => {
    const gateway = mobileGateway()
    handlers.set("send", () => Promise.reject(new Error('"FlybotsQca" plugin is not implemented on ios')))
    await expect(gateway.send({ sessionId: "sess_a", text: "hi", submission: "sub-7" }))
      .rejects.toThrow("Open this workspace inside the Flybots mobile app")
  })

  test("a native error object keeps its real message", async () => {
    const gateway = mobileGateway()
    handlers.set("catalog", () => Promise.reject({ message: "Qoder refused the token. Reconnect your Qoder account." }))
    await expect(gateway.catalog({})).rejects.toThrow("Qoder refused the token. Reconnect your Qoder account.")
  })

  test("an unreadable rejection still states a reason", async () => {
    const gateway = mobileGateway()
    handlers.set("session", () => Promise.reject("boom"))
    await expect(gateway.session({ sessionId: "sess_a" })).rejects.toThrow("The native QCA bridge refused the call.")
  })
})

describe("attach and detach", () => {
  test("waits for the listener before opening a stream and ignores late frames after unsubscribe", async () => {
    let release!: (handle: { remove: () => Promise<void> }) => void
    const pending = new Promise<{ remove: () => Promise<void> }>(resolve => { release = resolve })
    let receive!: ListenerSink["fn"]
    handlers.set("addListener", (_name, sink) => { receive = sink as ListenerSink["fn"]; return pending })
    const seen: QcaEvent[] = []
    const off = mobileGateway().attach("sess_a", "evt_0", event => seen.push(event))
    await flush()
    expect(calls.map(call => call.method)).toEqual(["addListener"])
    release({ remove: async () => {} })
    await flush()
    expect(payloadOf("attach")).toEqual({ sessionId: "sess_a", after: "evt_0" })
    receive({ sessionId: "sess_a", event: eventRow })
    off()
    off()
    receive({ sessionId: "sess_a", event: { ...eventRow, id: "evt_late" } })
    expect(seen).toEqual([eventRow])
    expect(calls.filter(call => call.method === "detach")).toHaveLength(1)
  })
  test("attach opens the native stream with the cursor and reports health", async () => {
    const reports: Array<{ sessionId: string; message: string } | undefined> = []
    const gateway = mobileGateway(failure => reports.push(failure))
    const off = gateway.attach("sess_a", "evt_9", () => {})
    await flush()
    expect(payloadOf("attach")).toEqual({ sessionId: "sess_a", after: "evt_9" })
    expect(sinks).toHaveLength(1)
    expect(sinks[0]!.event).toBe("qcaEvent")
    expect(reports).toEqual([undefined])
    off()
  })

  test("attach without a cursor omits the key entirely", async () => {
    const gateway = mobileGateway()
    const off = gateway.attach("sess_a", undefined, () => {})
    await flush()
    expect(payloadOf("attach")).toEqual({ sessionId: "sess_a" })
    off()
  })

  test("only the attached session's events reach the sink", async () => {
    const seen: QcaEvent[] = []
    const gateway = mobileGateway()
    const off = gateway.attach("sess_a", undefined, event => seen.push(event))
    await flush()
    sinks[0]!.fn({ sessionId: "sess_other", event: { ...eventRow, sessionId: "sess_other" } })
    sinks[0]!.fn({ sessionId: "sess_a", event: eventRow })
    expect(seen).toEqual([eventRow])
    off()
  })

  test("unsubscribe removes the listener, detaches and clears the failure", async () => {
    const reports: Array<{ sessionId: string; message: string } | undefined> = []
    const gateway = mobileGateway(failure => reports.push(failure))
    const off = gateway.attach("sess_a", undefined, () => {})
    await flush()
    off()
    await flush()
    expect(sinks[0]!.removed).toBe(true)
    expect(payloadOf("detach")).toEqual({ sessionId: "sess_a" })
    expect(reports[reports.length - 1]).toBeUndefined()
    expect(() => off()).not.toThrow() // a second unsubscribe is safe
  })

  test("a rejected detach never throws into the caller", async () => {
    const gateway = mobileGateway()
    handlers.set("detach", () => Promise.reject(new Error("stream already gone")))
    const off = gateway.attach("sess_a", undefined, () => {})
    await flush()
    expect(() => off()).not.toThrow()
    await flush()
  })

  test("a listener that never registered is reported without starting an orphaned stream", async () => {
    const reports: Array<{ sessionId: string; message: string } | undefined> = []
    handlers.set("addListener", () => Promise.reject(new Error("listener boom")))
    const gateway = mobileGateway(failure => reports.push(failure))
    const off = gateway.attach("sess_a", undefined, () => {})
    await flush()
    const live = reports.filter(entry => entry !== undefined)
    expect(live).toHaveLength(1)
    expect(live[0]!.sessionId).toBe("sess_a")
    expect(live[0]!.message).toContain("Live updates could not be opened.")
    expect(live[0]!.message).toContain("listener boom")
    expect(calls.some(call => call.method === "attach")).toBe(false)
    off()
  })

  test("a failed attach is reported with its real reason", async () => {
    const reports: Array<{ sessionId: string; message: string } | undefined> = []
    handlers.set("attach", () => Promise.reject(new Error("Qoder did not respond. Check the network, then retry.")))
    const gateway = mobileGateway(failure => reports.push(failure))
    const off = gateway.attach("sess_a", undefined, () => {})
    await flush()
    const live = reports.filter(entry => entry !== undefined)
    expect(live).toHaveLength(1)
    expect(live[0]!.message).toContain("Check the network")
    off()
  })

  test("unsubscribing before the listener resolves still removes it", async () => {
    let release!: (handle: { remove: () => Promise<void> }) => void
    const pending = new Promise<{ remove: () => Promise<void> }>(resolve => { release = resolve })
    let removed = false
    handlers.set("addListener", () => pending)
    const gateway = mobileGateway()
    const off = gateway.attach("sess_a", undefined, () => {})
    off()
    release({ remove: () => { removed = true; return Promise.resolve() } })
    await flush()
    expect(removed).toBe(true)
    expect(calls.map(call => call.method)).toEqual(["addListener"])
  })
})

// The native host must give registerForRemoteNotifications a real configuration:
// an APNs entitlement per build type, registered in the Xcode project and wired
// into both target configurations. Without it every device-token request fails.
describe("the iOS host is wired for APNs", () => {
  const iosRoot = new URL("../ios/App/", import.meta.url)
  const read = (relative: string): string => readFileSync(new URL(relative, iosRoot), "utf8")
  const pbx = read("App.xcodeproj/project.pbxproj")
  // Target-level build configurations are the ones carrying INFOPLIST_FILE.
  const targetConfigs = [...pbx.matchAll(/isa = XCBuildConfiguration;[\s\S]*?name = (Debug|Release);/g)]
    .map(match => ({ name: match[1]!, block: match[0] }))
    .filter(entry => entry.block.includes("INFOPLIST_FILE"))

  test("Debug stays personal-team installable (no push); Release pins production APNs", () => {
    const debug = read("App/AppDebug.entitlements")
    const release = read("App/AppRelease.entitlements")
    expect(debug).not.toContain("aps-environment")
    expect(release).toMatch(/<key>aps-environment<\/key>\s*<string>production<\/string>/u)
  })

  test("the local native plugin registers itself with the bridge, not packageClassList", () => {
    // The Capacitor CLI only writes npm-plugin classes into packageClassList.
    // A type-only registration call is ignored while automatic registration is
    // on, so the instance must be installed in capacitorDidLoad, before the
    // page loads. The storyboard must use the same controller: the scene
    // manifest still names Main, and the stock bridge controller never loads
    // this plugin.
    const scene = read("App/SceneDelegate.swift")
    expect(scene).toContain("override func capacitorDidLoad()")
    expect(scene).toContain("let qca = FlybotsQcaPlugin()")
    expect(scene).toContain("qca.installImagePreviews(imagePreviews)")
    expect(scene).toContain("bridge?.registerPluginInstance(qca)")
    expect(scene).not.toMatch(/registerPluginType\s*\(/u)
    expect(scene).toContain("window?.rootViewController = FlybotsBridgeViewController()")
    expect(read("App/FlybotsQcaPlugin.swift")).toContain("CAPBridgedPlugin")
    const storyboard = read("App/Base.lproj/Main.storyboard")
    expect(storyboard).toContain("customClass=\"FlybotsBridgeViewController\"")
    expect(storyboard).not.toContain("customClass=\"CAPBridgeViewController\"")
  })

  test("the mobile image scheme is local and image-only", () => {
    const scene = read("App/SceneDelegate.swift")
    const attachment = read("App/QcaAttachment.swift")
    expect(scene).toContain('forURLScheme: "flybots-preview"')
    expect(attachment).toContain('url.absoluteString == "flybots-preview://image/" + id')
    expect(attachment).toContain('"Content-Type": "image/png"')
    expect(attachment).toContain('"X-Content-Type-Options": "nosniff"')
    expect(attachment).not.toContain("Access-Control-Allow-Origin")
  })

  test("both target configurations set CODE_SIGN_ENTITLEMENTS to their own file", () => {
    expect(targetConfigs.map(entry => entry.name).sort()).toEqual(["Debug", "Release"])
    for (const { name, block } of targetConfigs) {
      const expected = name === "Debug" ? "App/AppDebug.entitlements" : "App/AppRelease.entitlements"
      expect(block).toContain(`CODE_SIGN_ENTITLEMENTS = ${expected};`)
      // The referenced file really exists where the build will look for it.
      expect(() => read(expected)).not.toThrow()
    }
  })

  test("the entitlement files are registered in the project and its App group", () => {
    for (const file of ["AppDebug.entitlements", "AppRelease.entitlements"]) {
      const ref = pbx.match(new RegExp(`([A-F0-9]{24}) /\\* ${file} \\*/ = \\{isa = PBXFileReference`, "u"))
      expect(ref).not.toBeNull()
      expect(pbx).toContain(`path = ${file};`)
      // The file reference is also a child of the App group, not an orphan.
      expect(pbx).toContain(`${ref![1]} /* ${file} */,`)
    }
  })

  test("the deployment target stays iOS/iPadOS 17.0", () => {
    for (const { block } of targetConfigs) {
      expect(block).toContain("IPHONEOS_DEPLOYMENT_TARGET = 17.0;")
    }
  })

  test("the required device capability is arm64 (iOS 17 is arm64-only), never armv7", () => {
    const plist = read("App/Info.plist")
    expect(plist).toMatch(/<key>UIRequiredDeviceCapabilities<\/key>\s*<array>\s*<string>arm64<\/string>\s*<\/array>/u)
    expect(plist).not.toContain("armv7")
  })
})

describe("prototype smuggling never crosses the bridge", () => {
  test("inherited forbidden fields are dropped while own fields survive", async () => {
    const gateway = mobileGateway()
    const input = Object.create({ ...smuggled }) as { region: "global" }
    input.region = "global"
    await gateway.credentialState(input)
    expect(payloadOf("credentialState")).toEqual({ region: "global" })
  })

  test("the plugin guard itself is own-key-only: inherited values stay omitted", async () => {
    const { FlybotsQca } = await import("../src/mobile/plugin.ts")
    const history = Object.create({ after: "evt_evil", pat: "qoder-pat-secret" }) as { sessionId: string }
    history.sessionId = "sess_a"
    await FlybotsQca.history(history)
    expect(payloadOf("history")).toEqual({ sessionId: "sess_a" })
    await FlybotsQca.catalog(Object.create({ region: "cn" }))
    expect(payloadOf("catalog")).toEqual({})
  })

  test("gateway rebuilds after/region/title from own keys only: inherited values are dropped", async () => {
    // gateway.ts reads the rebuilt optional whitelist fields with Object.hasOwn,
    // so an inherited value never becomes an own key of the rebuilt payload and
    // cannot slip past the plugin's guard. The plugin-layer defense above still
    // applies independently.
    const gateway = mobileGateway()
    const input = Object.create({ after: "evt_evil" }) as { sessionId: string }
    input.sessionId = "sess_a"
    await gateway.history(input)
    expect(payloadOf("history")).toEqual({ sessionId: "sess_a" })
    await gateway.catalog(Object.create({ region: "cn" }))
    expect(payloadOf("catalog")).toEqual({})
    const create = Object.create({ title: "injected title" }) as { botId: string; submission: string }
    create.botId = "qca_bot"
    create.submission = "sub-10"
    await gateway.createSession(create)
    expect(payloadOf("createSession")).toEqual({ botId: "qca_bot", submission: "sub-10" })
  })

  test("own values win over inherited lookalikes; forbidden inherited keys stay dropped", async () => {
    const gateway = mobileGateway()
    const input = Object.create({ after: "evt_evil", pat: "qoder-pat-secret", sessionId: "sess_evil" }) as { sessionId: string; after?: string }
    input.sessionId = "sess_a"
    input.after = "evt_9"
    await gateway.history(input)
    expect(payloadOf("history")).toEqual({ sessionId: "sess_a", after: "evt_9" })
  })

  test("send and createBot rebuild from own keys only", async () => {
    const gateway = mobileGateway()
    const send = Object.create({ ...smuggled, text: "injected" }) as { sessionId: string; text: string; submission: string }
    send.sessionId = "sess_a"
    send.text = "hi"
    send.submission = "sub-8"
    await gateway.send(send)
    expect(payloadOf("send")).toEqual({ sessionId: "sess_a", text: "hi", submission: "sub-8" })
    const create = Object.create({ ...smuggled }) as { region: "global"; name: string; purpose: string; identityId: string; environmentId: string; submission: string }
    Object.assign(create, { region: "global", name: "Bot", purpose: "help", identityId: "idn_a", environmentId: "env_a", submission: "sub-9" })
    await gateway.createBot(create)
    expect(payloadOf("createBot")).toEqual({
      region: "global", name: "Bot", purpose: "help", identityId: "idn_a",
      environmentId: "env_a", submission: "sub-9",
    })
  })
})

describe("mobile-build flags", () => {
  test("--sync-only and --no-sync together fail before doing any work", () => {
    const script = fileURLToPath(new URL("../scripts/mobile-build.ts", import.meta.url))
    const result = Bun.spawnSync([process.execPath, script, "--sync-only", "--no-sync"], { stdout: "pipe", stderr: "pipe" })
    expect(result.exitCode).not.toBe(0)
    expect(result.stderr.toString()).toContain("contradict")
  })
})

// Static verification of the native safety rules that TypeScript cannot execute.
// On a Mac with swiftc (the sources import CryptoKit, which Linux Swift lacks), the behavioral test below compiles and runs the
// real Swift code instead of trusting these patterns alone.
describe("the native gateway source keeps its safety rules", () => {
  const appRoot = new URL("../ios/App/App/", import.meta.url)
  const read = (file: string): string => readFileSync(new URL(file, appRoot), "utf8")
  const client = read("QcaClient.swift")
  const keychain = read("KeychainStore.swift")
  const coordinator = read("NotificationCoordinator.swift")

  test("I1: an oversized SSE frame throws a retryable failure, never a silent truncation", () => {
    expect(client).toContain("case .oversized(let id):")
    expect(client).toContain('throw QcaFailure(code: "stream_frame_too_large"')
    // The old silent drop (append only while under budget, deliver the rest) is gone.
    expect(client).not.toContain("if dataBytes <= maxFrameBytes { dataLines.append(value) }")
    // The partial payload is released, and the frame id survives as the resume point.
    expect(client).toContain("dataLines = [] // release the partial payload")
    expect(client).toContain("if let id, QcaIds.isEventId(id) { stream.lastFrame = id }")
    // The failure is retryable: it is not one of the codes that stop the stream,
    // so the pump's bounded reconnect runs history FIRST from the durable cursor.
    expect(client).not.toMatch(/stream_frame_too_large[^\n]*stop\(stream\)/u)
    expect(client).toContain("try await historyInto(stream, after: stream.durable)")
  })

  test("M1: Keychain set updates in place before any add, never delete-then-add", () => {
    const setBody = keychain.slice(keychain.indexOf("func set("), keychain.indexOf("func remove("))
    expect(setBody).toContain("SecItemUpdate")
    expect(setBody.indexOf("SecItemUpdate")).toBeLessThan(setBody.indexOf("SecItemAdd"))
    expect(setBody).not.toContain("SecItemDelete")
  })

  test("M2: a rotation that failed both the Keychain write and the push is backfilled", () => {
    expect(coordinator).toContain("if stored == nil { rotationFallback = hex }")
    expect(coordinator).toContain("if stored == nil { rotationFallback = pending }")
    expect(coordinator).toContain("rotationFallback != nil")
  })

  test("M3: cache eviction is explicit by updatedAt, never Dictionary order", () => {
    expect(client).not.toContain("Array(sessions).suffix")
    expect(client).not.toContain("Array(bots).suffix")
    expect(client).toContain("($0.value.updatedAt, $0.key) < ($1.value.updatedAt, $1.key)")
  })

  test("M4: id validation is ASCII-only, matching the desktop's JavaScript \\w", () => {
    expect(client).toContain("^sess_[A-Za-z0-9_-]{1,128}$")
    expect(client).not.toContain("[\\w-]")
    expect(coordinator).toContain("^[A-Za-z0-9_-]{1,256}$")
    expect(coordinator).not.toContain("[\\w-]")
  })

  test("M5: the error-body drain is bounded by size AND a deadline", () => {
    const drain = client.slice(client.indexOf("Drain a bounded error body"), client.indexOf("return opened.0"))
    expect(drain).toContain("withTaskGroup(of: Data.self)")
    expect(drain).toContain("5_000_000_000")
    expect(drain).toContain("64 * 1024")
  })

  test("M6: the webhook test reads delivery_rows, the documented response field", () => {
    // Verified against https://docs.qoder.com/cloud-agents/api/webhooks/test:
    // 202 -> { event_id: integer, delivery_rows: integer }; disabled => 0 rows.
    expect(coordinator).toContain('(answer["delivery_rows"] as? Int) ?? 0')
    expect(coordinator).toContain("guard rows >= 1")
  })

  test("I2: history folds events into the cached summary, not only the live path", () => {
    const body = client.slice(client.indexOf("func history("), client.indexOf("func send(_ sessionId"))
    expect(body).toContain("foldSummary(sessionId, event)")
    expect(body).toContain("persist()")
    // History and the live path share one pure fold rule.
    expect(client).toContain("func folding(_ event: [String: Any]) -> CachedSession")
    expect(client).toContain("sessions[sessionId] = cached.folding(event)")
  })
})

// Behavioral verification: typecheck the real QcaClient.swift + KeychainStore.swift,
// then run them together with a small harness in the Swift interpreter (the
// signed toolchain binary; freshly linked test binaries are SIGKILLed on some
// managed machines). Skipped — static checks still apply — without a toolchain.
let hasSwift = false
try {
  hasSwift = process.platform === "darwin" && Bun.spawnSync(["swiftc", "--version"], { stdout: "pipe", stderr: "pipe" }).exitCode === 0
    && Bun.spawnSync(["swift", "--version"], { stdout: "pipe", stderr: "pipe" }).exitCode === 0
} catch { /* no Swift toolchain on PATH */ }

const swiftHarness = String.raw`
import Foundation

var failures = 0
func check(_ condition: Bool, _ name: String) {
    if condition { print("ok - " + name) } else { failures += 1; print("FAIL - " + name) }
}

let sentEvent: [String: Any] = [
    "id": "evt_sent", "type": "user.message", "session_id": "sess_a", "processed_at": "2026-06-22T11:00:00Z",
    "content": [["type": "text", "text": "Hello"]]
]
let sentMessage = QcaEventNormalizer.acceptedUserMessage([sentEvent], sessionId: "sess_a")
check(sentMessage?["id"] as? String == "evt_sent" && sentMessage?["text"] as? String == "Hello",
      "Forward's send receipt echoes the canonical user message")
check(QcaEventNormalizer.acceptedUserMessage([sentEvent], sessionId: "sess_other") == nil,
      "a foreign-session receipt is ignored")
var missingSendId = sentEvent
missingSendId.removeValue(forKey: "id")
check(QcaEventNormalizer.acceptedUserMessage([missingSendId], sessionId: "sess_a") == nil,
      "a receipt without a canonical event id falls back to history")
func isPending(_ piece: QcaSseAssembler.Piece) -> Bool {
    if case .pending = piece { return true }
    return false
}
func frameOf(_ piece: QcaSseAssembler.Piece) -> (id: String?, data: String)? {
    if case .frame(let id, let data) = piece { return (id, data) }
    return nil
}
func oversizedId(_ piece: QcaSseAssembler.Piece) -> String?? {
    if case .oversized(let id) = piece { return .some(id) }
    return .none
}

// Exercise the wire path, including the empty line after each still-open frame.
for newline in ["\n", "\r\n", "\r"] {
    var wire = QcaSseAssembler()
    var received: [String] = []
    let input = "\u{feff}id: evt_1" + newline + "data: \u{4f60}\u{597d}" + newline + newline
        + "id: evt_2" + newline + "data: second" + newline + newline + "data: unfinished"
    for byte in input.utf8 {
        if case .frame(let id, let data) = wire.feed(byte: byte) { received.append((id ?? "") + "/" + data) }
    }
    check(received == ["evt_1/\u{4f60}\u{597d}", "evt_2/second"], "wire delimiters dispatch exactly two complete events")
}

// I1: normal assembly.
var a = QcaSseAssembler()
check(isPending(a.feed("id: evt_1")), "id line is pending")
check(isPending(a.feed(": keepalive")), "comment is pending")
check(isPending(a.feed("data: {\"ok\":true}")), "data line is pending")
let f1 = frameOf(a.feed(""))
check(f1?.id == "evt_1" && f1?.data == "{\"ok\":true}", "blank line completes the frame")

var b = QcaSseAssembler()
_ = b.feed("event: message")
_ = b.feed("data:  line1")
_ = b.feed("data: line2")
_ = b.feed("barefield")
let f2 = frameOf(b.feed(""))
check(f2?.data == " line1\nline2", "multi-line data joins; one leading space stripped; colon-less line ignored")
check(f2?.id == nil, "no id line means nil id")

var c = QcaSseAssembler()
_ = c.feed("id: evt_stale")
check(isPending(c.feed("")), "blank without data is pending")
_ = c.feed("data: x")
let f3 = frameOf(c.feed(""))
check(f3?.id == nil && f3?.data == "x", "stale id never attaches to the next frame")

// I1: the byte budget is exact and an oversized frame is reported, never truncated.
let budget = QcaSseAssembler.maxFrameBytes
var d = QcaSseAssembler()
_ = d.feed("id: evt_big")
_ = d.feed("data: " + String(repeating: "x", count: budget))
let f4 = frameOf(d.feed(""))
check(f4?.data.utf8.count == budget, "a frame exactly at the budget is delivered")

var e = QcaSseAssembler()
_ = e.feed("id: evt_huge")
_ = e.feed("data: " + String(repeating: "y", count: budget + 1))
let o1 = oversizedId(e.feed(""))
check(o1 != nil, "one byte over the budget is oversized, not delivered")
check(o1! == "evt_huge", "the oversized frame keeps its id as the resume point")

var g = QcaSseAssembler()
_ = g.feed("data: " + String(repeating: "z", count: budget + 1))
_ = g.feed("id: evt_late")
let o2 = oversizedId(g.feed(""))
check(o2 != nil && o2! == "evt_late", "an id arriving after the overflow is still captured")

var h = QcaSseAssembler()
_ = h.feed("data: " + String(repeating: "a", count: budget / 2 + 1))
_ = h.feed("data: " + String(repeating: "b", count: budget / 2 + 1))
check(oversizedId(h.feed("")) != nil, "the budget spans all data lines of a frame")
_ = h.feed("id: evt_next")
_ = h.feed("data: small")
let f5 = frameOf(h.feed(""))
check(f5?.id == "evt_next" && f5?.data == "small", "the assembler resets after an oversized frame")

// M4: ASCII-only ids, exactly like the desktop's JavaScript \w.
check(QcaIds.isSessionId("sess_abc-DEF_123"), "ascii session id accepted")
check(!QcaIds.isSessionId("sess_\u{E9}"), "unicode letter rejected in session id")
check(!QcaIds.isSessionId("sess_\u{4E2D}\u{6587}"), "CJK rejected in session id")
check(!QcaIds.isEventId("evt_\u{DF}"), "unicode letter rejected in event id")
check(!QcaIds.isTemplateId("tmpl_\u{FF41}"), "fullwidth letter rejected in template id")
check(!QcaIds.isBotId("qca-\u{661}\u{662}\u{663}"), "unicode digits rejected in bot id")
check(!QcaIds.isIdentityId("idn_\u{3B1}"), "unicode letter rejected in identity id")
check(QcaIds.isIdentityId("idn_0-9_AZ"), "ascii identity id accepted")
check(!QcaIds.isSessionId("sess_"), "empty suffix rejected")
check(!QcaIds.isSessionId("sess_" + String(repeating: "a", count: 129)), "overlong id rejected")
check(QcaIds.isSessionId("sess_" + String(repeating: "a", count: 128)), "128-char suffix accepted")
check(!QcaIds.isSessionId("sess_a\n"), "trailing newline rejected")
check(!QcaIds.isSessionId("x sess_a"), "leading junk rejected")
check(QcaSessionModel.isModelId("example-2.1"), "model catalog id accepted")
check(!QcaSessionModel.isModelId("https://example.com"), "URL refused as a model id")
check(!QcaSessionModel.isModelId("example\n"), "trailing newline refused in model id")

let reportedModel = QcaSessionModel.reported(["id": "model-a", "effort": "high", "environment_variables": ["SECRET": "value"]], idKey: "id")
check(reportedModel?.jsObject == ["model": "model-a", "effort": "high"], "only model and effort are projected")
check(QcaSessionModel.reported("model-b", idKey: "id")?.jsObject == ["model": "model-b"], "string override accepted")
check(QcaSessionModel.reported(["id": "model-c", "effort": "unsupported"], idKey: "id")?.jsObject == ["model": "model-c"], "unknown effort omitted")
check(QcaSessionModel.reported(["id": "https://example.com"], idKey: "id") == nil, "invalid model omitted")

// I2: the pure summary fold shared by history reads and the live path.
let base = CachedSession(botId: "qca-bot", title: "T", status: "idle", updatedAt: 0, preview: "", outcome: "unknown", cursor: nil)
func evt(_ type: String, _ extra: [String: Any] = [:]) -> [String: Any] {
    var row: [String: Any] = ["id": "evt_x", "sessionId": "sess_a", "type": type, "at": 1000.0]
    for (key, value) in extra { row[key] = value }
    return row
}
let userFold = base.folding(evt("user.message", ["text": "Hello   wide\nworld"]))
check(userFold.preview == "Hello wide world", "preview collapses whitespace")
check(userFold.outcome == "running", "a user message marks the turn running")
check(userFold.updatedAt == 1000, "updatedAt advances to the event time")
let agentFold = userFold.folding(evt("agent.message", ["text": String(repeating: "x", count: 200), "at": 2000.0]))
check(agentFold.preview == String(repeating: "x", count: 140), "preview is bounded to 140 characters")
check(agentFold.outcome == "running", "an agent message alone does not complete the turn")
let done = agentFold.folding(evt("session.status_idle", ["stopReason": "end_turn", "at": 3000.0]))
check(done.outcome == "complete" && done.status == "idle", "end_turn establishes complete")
let older = done.folding(evt("agent.message", ["text": "stale", "at": 500.0]))
check(older.updatedAt == 3000, "updatedAt never rewinds")
let inconclusive = done.folding(evt("session.status_idle", ["at": 4000.0]))
check(inconclusive.outcome == "complete", "an inconclusive idle never demotes an established outcome")
check(agentFold.folding(evt("session.status_idle", ["stopReason": "requires_action"])).outcome == "waiting", "requires_action establishes waiting")
check(agentFold.folding(evt("session.status_idle", ["stopReason": "error"])).outcome == "failed", "error stop reason establishes failed")
check(agentFold.folding(evt("session.status_idle", ["stopReason": "cancelled"])).outcome == "cancelled", "cancelled stop reason establishes cancelled")
let terminated = done.folding(evt("session.status_terminated"))
check(terminated.outcome == "unavailable" && terminated.status == "terminated", "terminated is unavailable")
check(agentFold.folding(evt("session.error", ["retrying": true])).outcome == "running", "a retrying session.error stays running")
check(agentFold.folding(evt("session.error")).outcome == "failed", "a final session.error is failed")
let delta = done.folding(evt("event_delta", ["delta": ["eventId": "evt_x", "text": "partial"], "text": "partial"]))
check(delta.preview == done.preview && delta.outcome == done.outcome, "delta frames never rewrite the summary")
check(done.folding(evt("agent.message", ["text": ""])).preview == done.preview, "an empty message keeps the established preview")

let fileNotice = "\n\nFile path: /data/workspace/flybots-5303d5e8-02c7-4efe-a8bd-1cb54ad68285-notes.md"
let fileEvent = QcaEventNormalizer.normalize(["id": "evt_file", "session_id": "sess_a",
    "type": "user.message", "content": [["type": "text", "text": fileNotice]]])
check((fileEvent?["text"] as? String) == "\n\nFile: notes.md", "mounted files display without native or sandbox paths")

let tinyPNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aO9sAAAAASUVORK5CYII="
let imageSource: [String: Any] = ["type": "base64", "media_type": "image/png", "data": tinyPNG]
let previews = QcaImagePreviews()
let messageWithImage: [String: Any] = [
    "id": "evt_image", "session_id": "sess_a", "type": "user.message", "processed_at": "2026-06-22T11:00:00Z",
    "content": [["type": "image", "source": imageSource]]
]
let imageEvent = QcaEventNormalizer.normalize(messageWithImage, session: "sess_a", previews: previews, region: .global)
let image = (imageEvent?["images"] as? [[String: Any]])?.first
let imageId = image?["id"] as? String ?? ""
check(QcaImagePreviews.isHandle(imageId) && image?["width"] as? Int == 1 && image?["height"] as? Int == 1
      && Set(image?.keys.map { $0 } ?? []) == Set(["id", "width", "height"]),
      "base64 image normalizes to a scoped handle and dimensions only")
check(previews.png(for: imageId).flatMap { QcaAttachment.sniffImage($0) } == "image/png",
      "preview cache holds a re-encoded PNG")
let imageReceipt = QcaEventNormalizer.acceptedUserMessage([messageWithImage], sessionId: "sess_a", previews: previews, region: .global)
check(((imageReceipt?["images"] as? [[String: Any]])?.first?["id"] as? String) == imageId,
      "image-only send passes receipt validation and uses the same handle")
check(previews.store(source: ["type": "url", "url": "https://example.invalid/image.png"], region: .global) == nil,
      "the native preview cache refuses remote URLs")
check(previews.store(source: ["type": "base64", "media_type": "image/jpeg", "data": tinyPNG], region: .global) == nil,
      "preview cache refuses mislabeled images")
check(previews.store(source: ["type": "base64", "media_type": "image/svg+xml", "data": tinyPNG], region: .global) == nil,
      "preview cache refuses SVG blocks from the server")
let cnImageId = previews.store(source: imageSource, region: .cn)?["id"] as? String ?? ""
check(cnImageId != imageId, "preview handles are region scoped")
previews.clear(region: .global)
check(previews.png(for: imageId) == nil && previews.png(for: cnImageId) != nil, "disconnect revokes only the region's previews")
check((previews.store(source: imageSource, region: .global)?["id"] as? String) != imageId,
      "reconnecting does not restore a revoked handle")

let selectedSVG = Data("<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 400 200\"><path d=\"M0 0h400v200H0Z\"/></svg>".utf8)
let svgDimensions = QcaSVGDocument.size(for: selectedSVG)
check(svgDimensions?.width == 768 && svgDimensions?.height == 384, "selected SVG raster bounds preserve the viewBox ratio")
check(QcaSVGDocument.size(for: Data("<html/>".utf8)) == nil, "renamed HTML cannot enter the SVG rasterizer")
check(QcaSVGDocument.size(for: Data("<!DOCTYPE svg><svg xmlns=\"http://www.w3.org/2000/svg\"/>".utf8)) == nil,
      "SVG documents with a DTD are refused before parsing")
check(QcaSVGDocument.size(for: Data("<svg xmlns=\"http://www.w3.org/2000/svg\"><script/></svg>".utf8)) == nil,
      "active SVG elements cannot enter the rasterizer")
check(QcaSVGDocument.size(for: Data("<svg xmlns=\"http://www.w3.org/2000/svg\"><image href=\"https://example.invalid/image.png\" /></svg>".utf8)) == nil,
      "remote SVG resources are refused")

if failures > 0 { print("FAILURES: \(failures)"); exit(1) }
print("ALL OK")
`

describe("the native Swift code behaves as specified", () => {
  test.skipIf(!hasSwift)("the SSE assembler and ASCII id rules pass a real Swift run", () => {
    const dir = mkdtempSync(join(tmpdir(), "flybots-swift-"))
    try {
      const app = fileURLToPath(new URL("../ios/App/App/", import.meta.url))
      const sources = ["QcaClient.swift", "KeychainStore.swift", "QcaAttachment.swift"].map(file => join(app, file))
      // Full typecheck of the real sources; no binary is produced.
      const cache = ["-module-cache-path", join(dir, "modules")]
      const typecheck = Bun.spawnSync(["swiftc", "-typecheck", ...cache, ...sources], { stdout: "pipe", stderr: "pipe" })
      expect(typecheck.exitCode, typecheck.stderr.toString()).toBe(0)
      // One module, one main.swift: the harness exercises the real declarations.
      const combined = sources.map(file => readFileSync(file, "utf8")).join("\n") + swiftHarness
      writeFileSync(join(dir, "main.swift"), combined)
      const run = Bun.spawnSync(["swift", ...cache, join(dir, "main.swift")], { stdout: "pipe", stderr: "pipe" })
      expect(run.exitCode, run.stdout.toString() + run.stderr.toString()).toBe(0)
      expect(run.stdout.toString()).toContain("ALL OK")
      expect(run.stdout.toString()).not.toContain("FAIL")
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }, 240_000)
})
