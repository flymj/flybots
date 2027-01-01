// Copy, reply and the models page in a real browser (skipped without Chrome).
import { expect, test } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { chromium, type Page } from "playwright-core"

const chrome = process.platform === "darwin" ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : "/usr/bin/google-chrome"
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
  ?? (existsSync(chromium.executablePath()) ? chromium.executablePath() : chrome)
const browserTest = existsSync(executablePath) ? test : test.skip
const styles = ["styles", "settings"].map((name) => readFileSync(new URL(`../src/renderer/${name}.css`, import.meta.url), "utf8")).join("\n")

async function withPage(entrySource: string, scenario: (page: Page) => Promise<void>): Promise<void> {
  const result = await Bun.build({
    entrypoints: [import.meta.path],
    plugins: [{ name: "settings-test-app", setup(build) {
      build.onLoad({ filter: /settings-browser\.test\.tsx$/ }, () => ({ loader: "tsx", contents: entrySource }))
    } }],
  })
  const script = await result.outputs[0]!.text()
  const browser = await chromium.launch({ executablePath })
  try {
    const context = await browser.newContext({ viewport: { width: 700, height: 600 }, permissions: ["clipboard-read", "clipboard-write"] })
    const page = await context.newPage()
    page.setDefaultTimeout(2500)
    await page.route("http://localhost/**", (route) => route.request().url().endsWith("/app.js")
      ? route.fulfill({ contentType: "text/javascript", body: script })
      : route.fulfill({ contentType: "text/html", body: `<!doctype html><html><head><style>${styles}</style></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>` }))
    await page.goto("http://localhost/")
    await scenario(page)
  } finally {
    await browser.close()
  }
}

const chat = `
  import { useReducer } from "react"
  import { createRoot } from "react-dom/client"
  import { Chat } from "../src/renderer/components/Chat.tsx"
  import { Composer } from "../src/renderer/components/Composer.tsx"
  import { ComposerDraft } from "../src/renderer/state/composer-drafts.ts"
  import { chatReducer, emptyChat } from "../src/renderer/state/chat.ts"
  const draft = new ComposerDraft()
  window.sent = []
  const run = { runId: "r", status: "completed", revision: 1, title: "t", input: "What first?", question: null, resultText: "Check **the version**.", approvals: [], cancellationRequested: false, conversation: "c", createdAt: 1000, completedAt: 2000, changes: [] }
  function App() {
    const [chat, dispatch] = useReducer(chatReducer, emptyChat)
    window.dispatch = dispatch
    window.run = run
    return <div style={{ display: "flex", flexDirection: "column", height: "100vh" }}>
      <Chat chat={chat} agentName="Helper" agentIcon="indigo-orbit" status={null} busyKeys={new Set()} actions={{}} onQuote={(quote) => draft.answer(quote)} />
      <Composer draft={draft} gate={{ enabled: true, reason: null, canCancel: false }} agentName="Helper" notice={null} onCancel={() => {}} onSend={async (text) => { window.sent.push(text); return true }} />
    </div>
  }
  createRoot(document.getElementById("root")).render(<App />)
`

browserTest("a message is copied as it was written; a reply takes the focus to the composer and is sent with its quote", async () => {
  await withPage(chat, async (page) => {
    await page.evaluate(() => (window as any).dispatch({ type: "history", turns: [{ input: "What first?", progress: [], run: (window as any).run }] }))
    const answer = page.locator(".agent-answer")
    await answer.getByRole("button", { name: "复制" }).click()
    await answer.getByRole("status").getByText("已复制").waitFor()
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("Check **the version**.")
    await answer.getByRole("button", { name: "回复" }).click()
    await page.getByRole("group", { name: "回复 Helper" }).waitFor()
    expect(await page.evaluate(() => document.activeElement?.tagName)).toBe("TEXTAREA")
    await page.getByRole("button", { name: "取消回复" }).click()
    expect(await page.getByRole("group", { name: "回复 Helper" }).count()).toBe(0)
    await page.locator(".user-message").getByRole("button", { name: "回复" }).click()
    await page.keyboard.type("And then?")
    await page.keyboard.press("Enter")
    await page.waitForFunction(() => (window as any).sent.length === 1)
    expect(await page.evaluate(() => (window as any).sent[0])).toMatch(/^> .+：What first\?\n\nAnd then\?$/u)
    expect(await page.locator(".quote-chip").count()).toBe(0)
  })
})

const models = `
  import { createRoot } from "react-dom/client"
  import { ModelsPage } from "../src/renderer/components/ModelsPage.tsx"
  const ok = (value) => Promise.resolve({ ok: true, value })
  let providers = [
    { providerId: "one", label: "One", baseUrl: "https://one.example/v1", apiFormat: "openai", apiKeyConfigured: true, models: Array.from({ length: 12 }, (_, i) => "a" + (i + 1)), sharedModels: [] },
    { providerId: "two", label: "Two", baseUrl: "https://two.example/v1", apiFormat: "openai", apiKeyConfigured: true, models: ["b"], sharedModels: [] },
  ]
  window.updates = []
  window.flybots = {
    listModels: () => ok({ status: "listed", models: providers.flatMap((p) => p.models.map((id) => ({ id: p.providerId + "." + id, label: id, isDefault: id === "a1" }))) }),
    listProviders: () => ok({ status: "ok", revision: 7, providers }),
    listImagegenProviders: () => ok({ status: "unsupported", reason: "none" }),
    updateProvider: (update) => { window.updates.push(update); providers = providers.map((p) => p.providerId === update.providerId ? { ...p, ...update } : p); return ok({ status: "ok", revision: 8, providers }) },
  }
  const bot = { id: "voxloom", kind: "voxloom", name: "VoxLoom", capabilities: {} }
  const noop = () => {}
  createRoot(document.getElementById("root")).render(<div style={{ display: "flex", height: "100vh" }}><ModelsPage bot={bot} status={{ sidecar: { state: "running" } }} onAddModel={noop} onConnectTOne={noop} onAddImagegen={noop} onModelChanged={noop} /></div>)
`

browserTest("providers stand left of a paged model table, and changes wait while another provider is looked at", async () => {
  await withPage(models, async (page) => {
    await page.setViewportSize({ width: 1000, height: 700 })
    const sources = page.getByRole("navigation", { name: "服务商" })
    const one = sources.getByRole("button", { name: /^One/ })
    const table = page.getByRole("table", { name: "One 的模型" })
    await table.waitFor()
    expect(await one.getAttribute("aria-current")).toBe("true")
    const [left, right] = [await sources.boundingBox(), await table.boundingBox()]
    expect(left!.x + left!.width).toBeLessThanOrEqual(right!.x)
    expect(await table.locator("tbody tr").count()).toBe(10)
    await page.getByRole("button", { name: "下一页" }).click()
    expect(await table.locator("tbody tr").count()).toBe(2)
    await page.getByRole("combobox", { name: "a12 的多模态" }).selectOption("image")
    await page.getByRole("textbox", { name: "模型 ID" }).fill("new-model")
    await page.keyboard.press("Enter")
    await page.getByRole("checkbox", { name: "new-model" }).waitFor()
    await sources.getByRole("button", { name: /^Two/ }).click()
    await page.getByRole("table", { name: "Two 的模型" }).waitFor()
    await sources.getByRole("button", { name: "One 未保存" }).click()
    await page.getByRole("button", { name: "保存", exact: true }).click()
    await page.waitForFunction(() => (window as any).updates.length === 1)
    const update = await page.evaluate(() => (window as any).updates[0])
    expect(update).toMatchObject({ providerId: "one", revision: 7, modelCapabilities: { a12: { imageInput: true, pdfInput: false } } })
    expect(update.models).toHaveLength(13)
    await sources.getByRole("button", { name: "One 13" }).waitFor()
    // A small window puts the providers above the table; nothing is cut off sideways.
    await page.setViewportSize({ width: 540, height: 700 })
    expect(await page.locator(".settings-page").evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
    expect(await page.locator(".settings-pane").evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
  })
})

browserTest("the models page lists every model an Agent can be given, or says what it could not read", async () => {
  const other = models
    .replace("listModels: () =>", 'listModels: (id) => id === "bare" ? ok({ status: "listed", models: [{ id: "acp:codex", label: "Codex", isDefault: false }] }) : id === "broken" ? Promise.resolve({ ok: false, error: { code: "unavailable", message: "No answer" } }) :')
    .replace("listProviders: () =>", 'listProviders: (id) => id === "bare" ? ok({ status: "ok", revision: 1, providers: [] }) :')
    .replace('models: ["b"]', 'models: ["vendor/b"]').replace("id: p.providerId + \".\" + id", 'id: p.providerId + "." + id.replace("/", "-")')
    .replace("listed\", models: providers.flatMap((p) => p.models.map((id) => ({", "listed\", models: [{ id: \"old.kept\", label: \"Kept\", isDefault: false }].concat(providers.flatMap((p) => p.models.map((id) => ({")
    .replace("isDefault: id === \"a1\" }))) })", "isDefault: id === \"a1\" })))) })")
    .replace('import { createRoot }', 'import { useState } from "react"\n  import { createRoot }')
    .replace(/createRoot\(document[^]*$/u, `const engines = [bot, { ...bot, id: "bare", name: "devbox" }, { ...bot, id: "broken", name: "studio" }]
  function App() { const [id, setId] = useState("voxloom"); return <ModelsPage key={id} bot={engines.find((e) => e.id === id)} engines={engines} onEngine={setId} status={null} onAddModel={noop} onModelChanged={noop} /> }
  createRoot(document.getElementById("root")).render(<App />)`)
  await withPage(other, async (page) => {
    const options = page.getByRole("combobox", { name: "默认模型" }).locator("option")
    await options.first().waitFor({ state: "attached" })
    expect(await options.count()).toBe(14)
    expect(await options.allTextContents()).toEqual(expect.arrayContaining(["Kept", "vendor/b", "a12"]))
    await page.getByRole("button", { name: "其他 1" }).click()
    await page.getByRole("rowheader", { name: "Kept" }).waitFor()
    const engine = page.getByRole("combobox", { name: "哪台电脑" })
    await engine.selectOption("bare")
    await page.getByText("Codex", { exact: true }).waitFor()
    await page.getByText(/还没有添加服务商/).waitFor()
    await engine.selectOption("broken")
    await page.getByText("No answer (unavailable)").waitFor()
    await page.getByRole("table", { name: "One 的模型" }).waitFor()
    await page.getByRole("button", { name: "重试" }).waitFor()
  })
})

const network = `
  import { createRoot } from "react-dom/client"
  import { NetworkPage } from "../src/renderer/components/NetworkPage.tsx"
  const ok = (value) => Promise.resolve({ ok: true, value })
  const later = Date.now() + 86_400_000
  const invite = (tokenId, label, extra) => ({ tokenId, agentRef: "u/a", agentName: "Ada", label, wakeOnInbound: false, createdAt: later - 172_800_000, expiresAt: later, lastUsedAt: null, revokedAt: null, ...extra })
  let invites = [invite("t1", "Laptop"), invite("t2", null), invite("t3", "Old", { expiresAt: 1 })]
  let settings = { keyStorage: "available", proxy: { mode: "system" }, p2pRelay: { enabled: false, url: null, certPin: null, configured: false, connected: false },
    a2aSharing: { enabled: true, host: null, port: null, activePort: 47822, discovery: "active", interfaces: [{ name: "en0", address: "192.168.1.20" }] } }
  window.calls = []
  const call = (name, value) => (...args) => { window.calls.push([name, ...args]); return ok(typeof value === "function" ? value(...args) : value) }
  window.setDiscovery = (discovery) => { settings = { ...settings, a2aSharing: { ...settings.a2aSharing, discovery } }; document.dispatchEvent(new Event("visibilitychange")) }
  window.flybots = {
    getSettings: () => ok(settings),
    updateSettings: call("settings", (patch) => settings = { ...settings, ...patch }),
    restartSidecar: call("restart", null),
    listA2aInvites: () => ok({ status: "ok", invites }),
    getA2aInboundPolicy: () => ok({ status: "ok", policy: { defaultMode: "context", overrides: {} } }),
    setA2aInboundPolicy: call("policy", (_bot, patch) => ({ defaultMode: patch.defaultMode ?? "context", overrides: patch.agentId ? { [patch.agentId]: patch.mode } : {} })),
    updateA2aInvite: call("invite", (_bot, id, patch) => ({ ...invites.find((item) => item.tokenId === id), ...patch })),
    revokeA2aInvite: call("revoke", null),
    listA2aGrants: () => ok({ status: "ok", grants: [] }), listMcpServers: () => ok({ status: "ok", servers: [] }),
  }
  const agents = [["b", "Bob"], ["a", "Ada"]].map(([id, name]) => ({ ref: "u/" + id, ownerAccountId: "u", agentId: id, name, enabled: true, owned: true, kind: "local", callable: true }))
  createRoot(document.getElementById("root")).render(<div style={{ display: "flex", height: "100vh" }}><NetworkPage status={null} bots={[]} agents={agents} readBots={() => ok([])} onShareAgent={() => {}} /></div>)
`

browserTest("an Agent's invitations are managed in its table", async () => {
  await withPage(network, async (page) => {
    await page.setViewportSize({ width: 1000, height: 800 })
    const table = page.getByRole("table", { name: "Ada 的邀请" })
    await table.waitFor()
    expect(await table.locator("tbody tr").count()).toBe(2)
    await page.getByRole("button", { name: "显示 1 个失效的邀请" }).click()
    expect(await table.locator("tbody tr").count()).toBe(3)
    await page.getByRole("checkbox", { name: "Laptop 发来消息时唤醒 Agent" }).check()
    await page.getByRole("button", { name: "管理 没有备注" }).click()
    await page.getByRole("textbox", { name: "备注" }).fill("Phone")
    await page.keyboard.press("Enter")
    await table.getByRole("rowheader", { name: "Phone" }).waitFor()
    // Revoking asks once more, and the row then counts as an ended one.
    await page.getByRole("button", { name: "撤销邀请" }).click()
    expect(await page.evaluate(() => (window as any).calls.some(([name]: string[]) => name === "revoke"))).toBe(false)
    await page.getByRole("button", { name: "确认撤销" }).click()
    await table.getByText("已撤销").waitFor()
    await page.getByRole("combobox", { name: "Ada 收到外部消息时" }).selectOption("thread")
    // With every message waking the Agent, there is nothing left to choose per caller.
    await table.getByRole("columnheader", { name: "唤醒 Agent" }).waitFor({ state: "detached" })
    expect(await page.evaluate(() => (window as any).calls)).toEqual([
      ["invite", "voxloom", "t1", { wakeOnInbound: true }], ["invite", "voxloom", "t2", { label: "Phone" }], ["revoke", "voxloom", "t2"], ["policy", "voxloom", { agentId: "a", mode: "thread" }],
    ])
    await page.setViewportSize({ width: 540, height: 700 })
    expect(await page.locator(".settings-page").evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
  })
})

browserTest("a half-typed network form survives a new status and another tab, and is saved on its own", async () => {
  await withPage(network, async (page) => {
    const tab = (name: string) => page.getByRole("group", { name: "分享与网络" }).getByRole("button", { name, exact: true }).click()
    await tab("网络设置")
    await page.getByRole("button", { name: /局域网共享（旧版直连）/u }).click()
    const lan = page.getByRole("form", { name: "局域网共享" })
    await lan.getByRole("spinbutton", { name: "端口" }).fill("80")
    await page.evaluate(() => (window as any).setDiscovery("offline"))
    await lan.getByText("等待连接局域网").waitFor()
    await tab("我的分享")
    await tab("网络设置")
    expect(await lan.getByRole("spinbutton", { name: "端口" }).inputValue()).toBe("80")
    await lan.getByRole("button", { name: "保存", exact: true }).click()
    await lan.getByRole("alert").filter({ hasText: "端口要填" }).waitFor()
    await lan.getByRole("spinbutton", { name: "端口" }).fill("47900")
    const proxy = page.getByRole("form", { name: "代理" })
    await proxy.getByRole("combobox", { name: "代理方式" }).selectOption("manual")
    await proxy.getByLabel("HTTP 代理", { exact: true }).fill("http://127.0.0.1:7890")
    await lan.getByRole("button", { name: "保存", exact: true }).click()
    await lan.getByRole("button", { name: "保存", exact: true }).waitFor({ state: "detached" })
    // Saving one form leaves the other as it was typed.
    expect(await proxy.getByLabel("HTTP 代理", { exact: true }).inputValue()).toBe("http://127.0.0.1:7890")
    await proxy.getByRole("button", { name: "放弃更改" }).click()
    expect(await proxy.getByRole("combobox", { name: "代理方式" }).inputValue()).toBe("system")
    await page.getByRole("button", { name: "重启", exact: true }).click()
    await page.getByText("VoxLoom 已重启").waitFor()
    expect(await page.evaluate(() => (window as any).calls)).toEqual([["settings", { a2aSharing: { enabled: true, host: null, port: 47900 } }], ["restart"]])
  })
})

browserTest("adding a provider: models are read from the endpoint and ticked", async () => {
  await withPage(`
    import { useEffect } from "react"
    import { createRoot } from "react-dom/client"
    import { AddModelDialogView } from "../src/renderer/components/AddModelDialog.tsx"
    import { useAddModel } from "../src/renderer/hooks/use-add-model.ts"
    const ok = (value) => Promise.resolve({ ok: true, value })
    const field = (name, kind, required, extra) => ({ name, label: name, kind, required, description: "", ...extra })
    window.calls = []
    window.flybots = {
      modelSpec: () => ok({ status: "ready", secretLabel: "API key", fields: [field("providerId", "text", true), field("label", "text", true), field("baseUrl", "text", true), field("apiFormat", "choice", false, { choices: ["openai", "anthropic"] }), field("models", "list", true)] }),
      discoverProviderModels: (...args) => { window.calls.push(args); return ok({ status: "listed", models: Array.from({ length: 40 }, (_, i) => "m" + i) }) },
      addModel: (_bot, values) => { window.calls.push(values); return ok({ status: "awaiting_key", changeId: "c" }) },
    }
    function App() {
      const state = useAddModel({ onAdded() {} })
      useEffect(() => { void state.open("voxloom", "status") }, [])
      return <AddModelDialogView state={state} />
    }
    createRoot(document.getElementById("root")).render(<App />)
  `, async (page) => {
    await page.getByLabel("名称").fill("Gateway")
    await page.getByLabel("编号").fill("gateway")
    await page.getByLabel("接口地址").fill("https://gateway.example/v1")
    const next = page.getByRole("button", { name: "下一步：输入密钥…" })
    expect(await next.isDisabled()).toBe(true)
    await page.getByLabel("从接口获取模型").fill("sk-list")
    await page.getByRole("button", { name: "获取模型", exact: true }).click()
    await page.getByText("模型（已选 32，最多 32）").waitFor()
    expect(await page.getByRole("checkbox", { name: "m39" }).isDisabled()).toBe(true)
    await page.getByRole("button", { name: "清空" }).click()
    await page.getByRole("checkbox", { name: "m39" }).check()
    await next.click()
    await page.getByText("请在弹出的安全窗口里输入密钥").waitFor()
    // The key typed to read the list is used for that alone.
    expect(await page.evaluate(() => (window as any).calls)).toEqual([["https://gateway.example/v1", "openai", "sk-list"],
      { providerId: "gateway", label: "Gateway", baseUrl: "https://gateway.example/v1", apiFormat: "openai", models: ["m39"] }])
  })
})

const voiceModels = models
  .replace('import { ModelsPage }', 'import { useState } from "react"\n  import { AddVoiceDialog } from "../src/renderer/components/AddVoiceDialog.tsx"\n  import { ModelsPage }')
  .replace("createRoot(document", `
  const voiceStart = { providers: [{ id: "v1", label: "阿里云百炼", protocol: "qwen", url: "wss://dashscope.aliyuncs.com/api-ws/v1/realtime", models: ["qwen3.5-omni-flash-realtime"], voice: "Tina", hasKey: true }], current: { id: "v1", model: "qwen3.5-omni-flash-realtime" } }
  Object.assign(window.flybots, {
    saveVoiceProvider: (input) => { window.updates.push(input); return input.id === undefined ? ok({ status: "awaiting_key", changeId: "k1" }) : ok({ status: "saved", settings: { ...voiceStart, providers: [{ ...voiceStart.providers[0], ...input }] } }) },
    setDefaultVoice: (current) => { window.updates.push(current); return ok({ ...voiceStart, providers: [{ ...voiceStart.providers[0], models: ["qwen3.5-omni-flash-realtime", "qwen3.5-omni-plus-realtime"] }], current }) },
    onSecureEnded: (listener) => { window.secureEnded = listener; return () => {} },
  })
  function Page() {
    const [voice, setVoice] = useState(voiceStart)
    const [adding, setAdding] = useState(false)
    return <div style={{ display: "flex", height: "100vh" }}>
      <ModelsPage bot={bot} status={{ sidecar: { state: "running" } }} onAddModel={noop} onConnectTOne={noop} onAddImagegen={noop} onModelChanged={noop} voice={voice} onVoice={setVoice} onAddVoice={() => setAdding(true)} />
      {adding && <AddVoiceDialog onClose={() => setAdding(false)} onAdded={() => setAdding(false)} />}
    </div>
  }
  const unused = () => createRoot(document`) + "\n  createRoot(document.getElementById(\"root\")).render(<Page />)"

browserTest("realtime voice stands beside the chat providers: models, the default, and adding one", async () => {
  await withPage(voiceModels, async (page) => {
    await page.setViewportSize({ width: 1000, height: 800 })
    await page.getByRole("navigation", { name: "服务商" }).getByRole("button", { name: /^阿里云百炼/ }).click()
    const table = page.getByRole("table", { name: "阿里云百炼 的模型" })
    await table.getByRole("checkbox", { name: "qwen3.5-omni-plus-realtime" }).check()
    await page.getByRole("button", { name: "保存", exact: true }).click()
    await page.waitForFunction(() => (window as any).updates.length === 1)
    expect(await page.evaluate(() => (window as any).updates[0])).toMatchObject({ id: "v1", protocol: "qwen", models: ["qwen3.5-omni-flash-realtime", "qwen3.5-omni-plus-realtime"], voice: "Tina" })
    await page.getByRole("combobox", { name: "默认语音模型" }).selectOption({ label: "qwen3.5-omni-plus-realtime" })
    await page.waitForFunction(() => (window as any).updates.length === 2)
    await table.getByRole("row", { name: /plus-realtime.*默认/ }).waitFor()


    await page.locator(".settings-item", { hasText: "实时语音" }).getByRole("button", { name: "添加…" }).click()
    const dialog = page.getByRole("dialog", { name: "添加实时语音模型" })
    await dialog.getByRole("button", { name: "OpenAI" }).click()
    await dialog.getByRole("button", { name: "下一步：输入密钥" }).click()
    await dialog.getByText("请在弹出的安全窗口里输入 API 密钥。").waitFor()
    expect(await page.evaluate(() => (window as any).updates[2])).toMatchObject({ protocol: "openai", url: "wss://api.openai.com/v1/realtime" })
    await page.evaluate(() => (window as any).secureEnded({ changeId: "k1", status: "cancelled", message: "已取消，没有保存。" }))
    await dialog.getByRole("alert").getByText("已取消").waitFor()
    await dialog.getByRole("button", { name: "下一步：输入密钥" }).click()
    await dialog.getByText("请在弹出的安全窗口里输入 API 密钥。").waitFor()
    await page.evaluate(() => (window as any).secureEnded({ changeId: "k1", status: "applied", message: "" }))
    await dialog.waitFor({ state: "detached" })
  })
})

const sharedKeys = voiceModels
  .replace('import { AddVoiceDialog }', 'import { AddImagegenDialog } from "../src/renderer/components/AddImagegenDialog.tsx"\n  import { AddVoiceDialog }')
  .replace('let providers = [', `let images = [{ providerId: "old", label: "旧的生图", adapter: "bailian", baseUrl: "https://dashscope.aliyuncs.com", apiKeyConfigured: true, models: ["qwen-image-3.0"], defaultModel: "qwen-image-3.0", defaults: { size: "1024x1024", quality: "standard" } }]
  const imageList = () => ok({ status: "ok", revision: 7, defaultImagegen: null, providers: images, canManage: true })
  let providers = [
    { providerId: "plan", label: "编程套餐", baseUrl: "https://coding.dashscope.aliyuncs.com/v1", apiFormat: "openai", apiKeyConfigured: true, models: ["qwen-coder"], sharedModels: [] },
    { providerId: "bailian", label: "我的百炼", baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1", apiFormat: "openai", apiKeyConfigured: true, models: ["qwen-max"], sharedModels: [] },`)
  .replace('listImagegenProviders: () => ok({ status: "unsupported", reason: "none" }),', `listImagegenProviders: imageList,
    discoverStoredProvider: () => ok({ status: "listed", models: ["b", "gpt-image-9", "gpt-realtime-9"] }),
    updateImagegenProvider: (input) => { window.updates.push(input); images = [...images.filter((p) => p.providerId !== input.providerId), { ...images.find((p) => p.providerId === input.providerId), ...input, apiKeyConfigured: true, defaults: { size: "1024x1024", quality: "standard" } }]; return imageList() },`)
  .replace("capabilities: {}", "capabilities: { imagegen: true, providerKeyReuse: true }")
  .replace('return input.id === undefined ? ok({ status: "awaiting_key", changeId: "k1" })', 'return input.id === undefined && input.from === undefined ? ok({ status: "awaiting_key", changeId: "k1" })')
  .replace("const [adding, setAdding] = useState(false)", "const [adding, setAdding] = useState(false)\n    const [picture, setPicture] = useState(false)\n    const [refresh, setRefresh] = useState(0)")
  .replace(/onAddImagegen=\{noop\} (?=onModelChanged=\{noop\} voice)/u, "refreshKey={refresh} onAddImagegen={() => setPicture(true)} ")
  .replace("{adding && <AddVoiceDialog ", '<AddImagegenDialog open={picture} botId="voxloom" shareKeys onClose={() => setPicture(false)} onConfigured={() => setRefresh((n) => n + 1)} />\n      {adding && <AddVoiceDialog botId="voxloom" ')

browserTest("pictures and voice use the key a chat provider already has, and nobody types it again", async () => {
  await withPage(sharedKeys, async (page) => {
    const updates = () => page.evaluate(() => (window as any).updates)
    const shot = async (name: string): Promise<void> => { if (process.env.FLYBOTS_SHOTS) await page.screenshot({ path: `${process.env.FLYBOTS_SHOTS}/${name}.png` }) }
    await page.setViewportSize({ width: 1000, height: 860 })
    await page.locator(".settings-item", { hasText: "生图服务商" }).getByRole("button", { name: "添加…" }).click()
    const picture = page.getByRole("dialog", { name: "添加生图服务商" })
    const key = picture.getByLabel("密钥")
    expect(await key.locator("option").allTextContents()).toEqual(["用“我的百炼”的密钥", "用“One”的密钥", "用“Two”的密钥", "另外输入一个密钥"])
    await picture.getByText("编程套餐（Coding Plan）的密钥只能用于编程模型").waitFor()
    await picture.getByRole("checkbox", { name: "qwen-image-3.0-pro" }).waitFor()
    await shot("add-image")
    // Another server says itself which models it has.
    await key.selectOption({ label: "用“One”的密钥" })
    await picture.getByRole("checkbox", { name: "gpt-image-9" }).waitFor()
    expect(await picture.getByRole("checkbox", { name: "gpt-realtime-9" }).count()).toBe(0)
    await key.selectOption({ label: "用“我的百炼”的密钥" })
    await picture.getByRole("checkbox", { name: "qwen-image-3.0-pro" }).waitFor()
    await picture.getByRole("button", { name: "添加", exact: true }).last().click()
    await picture.getByText("用的是“我的百炼”的密钥").waitFor()
    expect((await updates())[0]).toMatchObject({ providerId: "bailian-image", keyProviderId: "bailian", adapter: "bailian", baseUrl: "https://dashscope.aliyuncs.com" })
    await picture.getByRole("button", { name: "完成" }).click()

    // One that was set up with a key of its own can change over.
    const sources = page.getByRole("navigation", { name: "服务商" })
    await sources.getByRole("button", { name: /^旧的生图/ }).click()
    await page.getByRole("button", { name: "图片和连接" }).click()
    await page.getByRole("button", { name: "改用“我的百炼”的密钥" }).click()
    await page.locator(".settings-foot").getByText("用的是“我的百炼”的密钥").waitFor()
    expect((await updates())[1]).toEqual({ botId: "voxloom", providerId: "old", keyProviderId: "bailian", revision: 7 })
    await shot("shared-key")

    await page.locator(".settings-item", { hasText: "实时语音" }).getByRole("button", { name: "添加…" }).click()
    const voice = page.getByRole("dialog", { name: "添加实时语音模型" })
    const voiceModel = voice.getByRole("combobox", { name: /^模型/ })
    // The stored providers arrive after the dialog renders its standalone preset.
    await voiceModel.getByRole("option", { name: "qwen3.5-omni-flash-realtime", exact: true }).waitFor({ state: "attached" })
    expect(await voiceModel.inputValue()).toBe("qwen3.5-omni-flash-realtime")
    await shot("add-voice")
    await voice.getByRole("button", { name: "添加", exact: true }).click()
    await voice.waitFor({ state: "detached" })
    expect((await updates())[2]).toMatchObject({ protocol: "qwen", models: ["qwen3.5-omni-flash-realtime"], from: { botId: "voxloom", providerId: "bailian" } })
  })
})
