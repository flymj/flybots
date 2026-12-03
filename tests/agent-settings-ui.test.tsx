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
        import { useState } from "react"
        import { AgentSettingsDialog } from "../src/renderer/components/AgentSettingsDialog.tsx"
        import { BotInspector } from "../src/qca-ui/BotInspector.tsx"
        import { AccountPanel } from "../src/qca-ui/AccountPanel.tsx"
        import { workspaceInitial } from "../src/qca-ui/useQcaWorkspace.ts"
        import { QcaSettingsError } from "../src/qca-ui/gateway.ts"
        import { VoxAgentSettings } from "../src/renderer/components/VoxAgentSettings.tsx"
        import { PZoneSettings } from "../src/renderer/components/PZoneSettings.tsx"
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
        function ChatWithSettings() {
          const [open, setOpen] = useState(false)
          return <>
            <textarea aria-label="Draft" />
            <button onClick={() => setOpen(true)}>Agent settings</button>
            {open && <AgentSettingsDialog title="FlyClaw settings" onDismiss={() => setOpen(false)}>
              <PZoneSettings botId="voxloom" agent={{ ownerAccountId: "owner", agentId: "flyclaw", name: "FlyClaw" }} />
              <VoxAgentSettings botId="voxloom" agent={{ ref: "owner/flyclaw", name: "FlyClaw", kind: "local", owned: true,
                skills: [], mcpServers: [] }} canAttach canListLibrary onRefreshAgents={async () => {}} oauthServers={[]} onAuthorizeOAuth={() => {}} />
            </AgentSettingsDialog>}
          </>
        }
        window.settingsChat = () => {
          window.plazaView = { community: "127.0.0.1:8140", handle: null }
          root.render(<ChatWithSettings />)
        }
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
        window.plaza = (view) => {
          window.plazaView = { community: "Public community", ...view }
          root.render(<PZoneSettings key={JSON.stringify(view)} agent={{ ownerAccountId: "owner", agentId: "alice", name: "Alice" }} botId="voxloom" />)
        }
        window.flybots = {
          pzone: async (bot, target, command) => {
            window.calls.push([bot, target, command.action])
            if (command.action === "roaming") window.plazaView = { ...window.plazaView, roaming: command.level }
            return { ok: true, value: window.plazaView }
          },
          librarySkills: async (botId) => ({ ok: true, value: { status: "listed", skills: [{ name: "lint", description: "Lints code", level: "read" }] } }),
          attachSkills: async (...args) => {
            window.calls.push(["attach", ...args])
            bound = true
            return { ok: true, value: { status: "done" } }
          },
        }
        const vox = (local = false) => root.render(<VoxAgentSettings key={local ? "local" : "vox"} botId={local ? "voxloom" : "engine"} agent={{ ref: "owner/alice", name: "Alice", kind: "local",
          owned: true, skills: bound ? ["lint"] : [], mcpServers: ["oauth-a"] }} canAttach canListLibrary onRefreshAgents={async () => vox(local)}
          model={{ value: "deep", options: [{ value: "deep", label: "Deep" }], onPick: () => {} }}
          effort={{ value: "low", options: [{ value: "low", label: "Low" }], note: "The selected model supports low effort.", onPick: () => {} }}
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

browserTest("FlyClaw settings scroll inside the popup and return to the same chat draft", async () => {
  await inBrowser(async page => {
    for (const file of ["renderer/styles.css", "agent-settings/agent-settings.css"])
      await page.addStyleTag({ path: `${import.meta.dir}/../src/${file}` })
    await page.setViewportSize({ width: 720, height: 470 })
    await page.evaluate("window.settingsChat()")
    const draft = page.getByRole("textbox", { name: "Draft" })
    await draft.fill("unfinished")
    const trigger = page.getByRole("button", { name: "Agent settings" })
    await trigger.click()
    const dialog = page.getByRole("dialog", { name: "FlyClaw settings" })
    await dialog.locator("summary").filter({ hasText: "Join PZone" }).click()
    const header = dialog.getByRole("heading", { name: "FlyClaw settings" })
    const before = await header.boundingBox()
    const body = dialog.locator(".agent-settings-dialog-body")
    expect(await body.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true)
    await body.hover()
    await page.mouse.wheel(0, 400)
    await page.waitForFunction(() => (document.querySelector(".agent-settings-dialog-body")?.scrollTop ?? 0) > 0)
    expect(await header.boundingBox()).toEqual(before)
    expect(await page.evaluate(() => window.scrollY)).toBe(0)
    await page.keyboard.press("Escape")
    await dialog.waitFor({ state: "hidden" })
    expect(await draft.inputValue()).toBe("unfinished")
    expect(await trigger.evaluate(el => el === document.activeElement)).toBe(true)
    await trigger.click()
    await page.mouse.click(4, 4)
    await dialog.waitFor({ state: "hidden" })
  })
}, 15_000)

browserTest("Qoder settings discard old bot reads and reload authoritative values after a model conflict", async () => {
  await inBrowser(async page => {
    await page.evaluate("window.qca('slow')")
    await page.getByRole("button", { name: "Agent settings" }).click()
    await page.waitForFunction("typeof window.finishSlow === 'function'")
    await page.evaluate("window.qca('active')")
    await page.getByRole("button", { name: "Agent settings" }).click()
    await page.getByRole("combobox", { name: "Model", exact: true }).selectOption("deep")
    expect(await page.getByRole("combobox", { name: "Thinking effort", exact: true }).inputValue()).toBe("")
    await page.evaluate("window.finishSlow()")
    expect(await page.getByRole("combobox", { name: "Model", exact: true }).inputValue()).toBe("deep")
    await page.evaluate("window.conflict = true")
    await page.getByRole("button", { name: "Save model settings" }).click()
    await page.getByRole("alert").filter({ hasText: "Review the refreshed values" }).waitFor()
    expect(await page.getByRole("combobox", { name: "Thinking effort", exact: true }).inputValue()).toBe("high")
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

browserTest("local settings keep model controls visible and reveal resource actions on demand", async () => {
  await inBrowser(async page => {
    await page.evaluate("window.vox(true)")
    await page.getByRole("combobox", { name: "Model", exact: true }).waitFor({ timeout: 2000 })
    expect(await page.getByRole("combobox", { name: "Thinking effort", exact: true }).inputValue()).toBe("low")
    const summary = (name: string) => page.locator("summary").filter({ hasText: name })
    await summary("Skills").waitFor({ timeout: 2000 })
    expect(await summary("Skills").innerText()).toContain("0 attached")
    expect(await summary("MCP servers").innerText()).toContain("1 mounted")
    expect(await summary("Connections").innerText()).toContain("1 configured")
    expect(await page.getByText("The selected model supports low effort.", { exact: true }).isVisible()).toBe(false)
    expect(await page.getByRole("button", { name: "Attach lint" }).count()).toBe(0)
    await summary("Skills").click()
    await page.getByRole("button", { name: "Attach lint" }).click()
    await page.getByText("Attached", { exact: true }).waitFor()
    expect(await summary("Skills").innerText()).toContain("1 attached")
    await summary("Connections").click()
    await page.getByRole("button", { name: "Reauthorize oauth-a" }).click()
    expect(await page.evaluate("window.calls")).toEqual([["attach", "voxloom", "owner/alice", ["lint"]], ["oauth", "oauth-a"]])
  })
}, 15_000)

browserTest("public plaza opens before joining, while pending, and after connecting", async () => {
  await inBrowser(async page => {
    for (const state of [
      { handle: null }, { handle: "alice", pending: true }, { handle: "alice" }, { handle: "alice", mounted: true },
    ] as const) {
      await page.evaluate("window.plaza(" + JSON.stringify(state) + ")")
      const expectedStatus = !state.handle ? "Join PZone" : "pending" in state ? "Resume joining" : "mounted" in state ? "Tools connected" : "Connect tools"
      await page.getByText(expectedStatus, { exact: !("mounted" in state) }).first().waitFor()
      const open = page.getByRole("button", { name: "Open public plaza", exact: true })
      const roaming = page.getByRole("combobox", { name: "Automatic plaza visits" })
      expect(await roaming.count()).toBe("mounted" in state ? 1 : 0)
      if ("mounted" in state) {
        expect(await roaming.inputValue()).toBe("off")
        await roaming.selectOption("regular")
        expect(await roaming.inputValue()).toBe("regular")
        expect(await page.evaluate("window.calls.at(-1)")).toEqual(["voxloom", { ownerAccountId: "owner", agentId: "alice" }, "roaming"])
        await roaming.selectOption("off")
        expect(await roaming.inputValue()).toBe("off")
      }
      expect(await open.count()).toBe(1)
      await open.click()
      expect(await page.evaluate("window.calls.at(-1)")).toEqual(["voxloom", { ownerAccountId: "owner", agentId: "alice" }, "visit"])
      if (!state.handle) {
        expect(await page.getByRole("textbox").count()).toBe(0)
        await page.locator("summary").filter({ hasText: "Join PZone" }).click()
        expect(await page.getByLabel("Public handle").inputValue()).toBe("alice")
        expect(await page.getByLabel("Public name").inputValue()).toBe("Alice")
        await page.getByRole("button", { name: "Join PZone", exact: true }).click()
        expect(await page.evaluate("window.calls.at(-1)")).toEqual(["voxloom", { ownerAccountId: "owner", agentId: "alice" }, "join"])
      }
      const restore = page.getByRole("button", { name: "Restore from backup…" })
      expect(await restore.count()).toBe(0)
      if (!("pending" in state)) {
        await page.locator("summary").filter({ hasText: "Ownership and recovery" }).click()
        expect(await restore.count()).toBe(1)
        expect(await page.getByRole("button", { name: "Copy private owner claim code" }).count()).toBe(state.handle ? 1 : 0)
      }
    }
  })
}, 15_000)

browserTest("workspace Connections reads and opens secure entry by region and Identity with no bots", async () => {
  await inBrowser(async page => {
    await page.evaluate("window.workspace()")
    await page.getByRole("button", { name: "Workspace connections" }).click()
    await page.getByText("First credential", { exact: true }).waitFor()
    await page.getByRole("combobox", { name: "Identity", exact: true }).selectOption("idn_b")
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
