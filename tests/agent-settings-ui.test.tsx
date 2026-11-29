import { expect, test } from "bun:test"
import { existsSync } from "node:fs"
import { chromium, type Page } from "playwright-core"
import { renderToStaticMarkup } from "react-dom/server"
import { AccountPanel } from "../src/qca-ui/AccountPanel.tsx"
import { workspaceInitial, type WorkspaceApi } from "../src/qca-ui/useQcaWorkspace.ts"
import type { QcaGateway } from "../src/qca-ui/gateway.ts"
import { AgentSettingsPanel } from "../src/agent-settings/AgentSettingsPanel.tsx"
import type { SettingsSection } from "../src/agent-settings/AgentSettingsPanel.tsx"

const chrome = process.platform === "darwin" ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : "/usr/bin/google-chrome"
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
  ?? (existsSync(chromium.executablePath()) ? chromium.executablePath() : chrome)
const browserTest = existsSync(executablePath) ? test : test.skip

test("settings markup distinguishes partial results, empty lists and unreported capabilities", () => {
  const empty: SettingsSection = { state: "reported", items: [] }
  const failed: SettingsSection = { state: "failed", items: [{ id: "lint", name: "Lint", status: "Attached" }], reason: "Could not read the catalog." }
  const unreported: SettingsSection = { state: "unreported", items: [], reason: "The engine did not report a WebFetch setting." }
  const markup = renderToStaticMarkup(<AgentSettingsPanel name="Review assistant" backend="VoxLoom" skills={failed} mcp={empty} webFetch={unreported} connections={empty} />)
  expect(markup).toContain("Review assistant settings")
  expect(markup).toContain("Could not read the catalog.")
  expect(markup).toContain("Attached")
  expect(markup).toContain("No MCP servers configured.")
  expect(markup).toContain("The engine did not report a WebFetch setting.")
  expect(markup).toContain("No connections configured.")
})

test("a connected QCA account offers workspace Connections", () => {
  const state = { ...workspaceInitial(1000), credentials: { global: { region: "global", state: "connected" } } }
  const markup = renderToStaticMarkup(<AccountPanel api={{ state } as WorkspaceApi} gateway={{} as QcaGateway} secureRevision={0} onClose={() => {}} />)
  expect(markup).toContain("Workspace connections")
  expect(markup).toContain('aria-expanded="false"')
})

async function inBrowser(scenario: (page: Page) => Promise<void>) {
  const bundle = await Bun.build({
    entrypoints: [import.meta.path],
    plugins: [{ name: "agent-settings-test-app", setup(build) {
      build.onLoad({ filter: /agent-settings-ui\.test\.tsx$/ }, () => ({ loader: "tsx", contents: `
        import { createRoot } from "react-dom/client"
        import { BotInspector } from "../src/qca-ui/BotInspector.tsx"
        import { AccountPanel } from "../src/qca-ui/AccountPanel.tsx"
        import { workspaceInitial } from "../src/qca-ui/useQcaWorkspace.ts"
        import { QcaSettingsError } from "../src/qca-ui/gateway.ts"
        import { VoxAgentSettings } from "../src/renderer/components/VoxAgentSettings.tsx"
        const available = { available: true }
        const empty = { state: "reported", action: available, items: [] }
        const state = { sessionsByBot: {}, sessionCreations: {} }
        const options = [
          { id: "fast", name: "Fast", efforts: [{ id: "low", name: "Low" }] },
          { id: "deep", name: "Deep", efforts: [{ id: "high", name: "High" }] },
        ]
        const settings = (id) => ({
          model: { value: id, source: "override", options, canSet: available, canInherit: available,
            effort: { value: id === "fast" ? "low" : "high", source: "override", canSet: available } },
          skills: empty, mcp: empty, webFetch: empty, connections: empty,
        })
        const root = createRoot(document.getElementById("root"))
        window.calls = []
        let readId = "fast"
        const gateway = {
          agentSettings: async (botId) => {
            window.calls.push(["read", botId])
            if (botId === "slow") return new Promise(resolve => { window.finishSlow = () => resolve(settings("fast")) })
            return settings(readId)
          },
          updateAgentSettings: async (botId, change) => {
            window.calls.push(["update", botId, change])
            readId = "deep"
            if (window.conflict) throw new QcaSettingsError("conflict", "Qoder changed these settings. Review the refreshed values.")
            return settings(readId)
          },
        }
        window.workspace = () => root.render(<AccountPanel key="account" secureRevision={0} onClose={() => {}} api={{
          state: { ...workspaceInitial(1000), region: "cn", credentials: { cn: { state: "connected" } }, catalog: { load: "ready", view: {
            region: "cn", bots: [], identities: [{ id: "idn_a", name: "First Identity" }, { id: "idn_b", name: "Second Identity" }], environments: [], fetchedAt: 1,
          } } },
        }} gateway={{
          workspaceConnections: async (target) => {
            window.calls.push(["read workspace", target])
            return { ...empty, items: [{ id: "credential", name: target.identityId === "idn_a" ? "First credential" : "Second credential", state: "Access unverified" }],
              vaults: [{ id: "vault_handle", name: "Git", action: available }] }
          },
          addConnection: async (input) => {
            window.calls.push(["native input", input])
            return { status: "opened" }
          },
        }} />)
        window.qca = (id) => root.render(<BotInspector key={id} gateway={gateway} secureRevision={0} bot={{ id, region: "global", name: id, description: "", accent: "#000" }}
          api={{ state, dispatch() {} }} layout="desktop" onClose={() => {}} />)
        let bound = false
        window.flybots = {
          librarySkills: async (botId) => ({ ok: true, value: { status: "listed", skills: [{ name: "lint", description: "Lints code", level: "read" }] } }),
          attachSkills: async (...args) => {
            window.calls.push(["attach", ...args])
            bound = true
            return { ok: true, value: { status: "done" } }
          },
        }
        const vox = () => root.render(<VoxAgentSettings key="vox" botId="engine" agent={{ ref: "owner/alice", name: "Alice",
          owned: true, skills: bound ? ["lint"] : [], mcpServers: ["oauth-a"] }} canAttach canListLibrary onRefreshAgents={async () => vox()}
          oauthServers={[{ serverId: "oauth-a", entry: { status: { configured: true }, busy: false, error: null } }, { serverId: "oauth-b" }]}
          onAuthorizeOAuth={id => window.calls.push(["oauth", id])} />)
        window.vox = vox
      ` }))
    } }],
  })
  const script = await bundle.outputs[0]!.text()
  const browser = await chromium.launch({ executablePath })
  try {
    const page = await browser.newPage()
    await page.route("http://localhost/**", route => route.request().url().endsWith("/app.js")
      ? route.fulfill({ contentType: "text/javascript", body: script })
      : route.fulfill({ contentType: "text/html", body: '<div id="root"></div><script type="module" src="/app.js"></script>' }))
    await page.goto("http://localhost/")
    await page.waitForFunction("typeof window.qca === 'function'")
    await scenario(page)
  } finally { await browser.close() }
}

browserTest("Qoder settings discard old bot reads and reload authoritative values after a model conflict", async () => {
  await inBrowser(async page => {
    await page.evaluate("window.qca('slow')")
    await page.getByRole("button", { name: "Agent settings" }).click()
    await page.waitForFunction("typeof window.finishSlow === 'function'")
    await page.evaluate("window.qca('active')")
    await page.getByRole("button", { name: "Agent settings" }).click()
    await page.getByLabel("Model", { exact: true }).selectOption("deep")
    expect(await page.getByLabel("Thinking effort", { exact: true }).inputValue()).toBe("")
    await page.evaluate("window.finishSlow()")
    expect(await page.getByLabel("Model", { exact: true }).inputValue()).toBe("deep")
    await page.evaluate("window.conflict = true")
    await page.getByRole("button", { name: "Save model settings" }).click()
    await page.getByRole("alert").filter({ hasText: "Review the refreshed values" }).waitFor()
    expect(await page.getByLabel("Thinking effort", { exact: true }).inputValue()).toBe("high")
    expect(await page.evaluate("window.calls")).toEqual([
      ["read", "slow"], ["read", "active"], ["update", "active", { kind: "model", mode: "set", model: "deep" }], ["read", "active"],
    ])
  })
}, 15_000)

browserTest("VoxLoom attaches from the owner library and scopes OAuth status to the Agent", async () => {
  await inBrowser(async page => {
    await page.evaluate("window.vox()")
    await page.getByRole("button", { name: "Attach lint" }).click()
    await page.getByText("Attached", { exact: true }).waitFor()
    await page.getByText("Credential configured · tool access unverified", { exact: true }).waitFor()
    expect(await page.getByText("oauth-b", { exact: true }).count()).toBe(0)
    expect(await page.evaluate("window.calls")).toEqual([["attach", "engine", "owner/alice", ["lint"]]])
  })
}, 15_000)

browserTest("workspace Connections reads and opens secure entry by region and Identity with no bots", async () => {
  await inBrowser(async page => {
    await page.evaluate("window.workspace()")
    await page.getByRole("button", { name: "Workspace connections" }).click()
    await page.getByText("First credential", { exact: true }).waitFor()
    await page.getByLabel("Identity", { exact: true }).selectOption("idn_b")
    await page.getByText("Second credential", { exact: true }).waitFor()
    expect(await page.getByText("First credential", { exact: true }).count()).toBe(0)
    expect(await page.getByRole("button", { name: "Bind Git" }).count()).toBe(0)
    await page.getByLabel("Environment variable name").fill("GH_TOKEN")
    await page.getByRole("button", { name: "Enter value in secure window" }).click()
    expect(await page.evaluate("window.calls")).toEqual([
      ["read workspace", { region: "cn", identityId: "idn_a" }],
      ["read workspace", { region: "cn", identityId: "idn_b" }],
      ["native input", { region: "cn", identityId: "idn_b", vault: "vault_handle", name: "GH_TOKEN" }],
    ])
  })
}, 15_000)
