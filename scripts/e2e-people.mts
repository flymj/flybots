// Copies of the built app on this machine, each a computer of its own with a real `voxloom up` from the sibling checkout and a scripted model.
// Used by e2e-teams.mts, e2e-server.mts, e2e-merge.mts, e2e-away.mts and e2e-upgrade.mts, which run with NODE after `bun run build` (see scripts/e2e-smoke.mts).
import { spawnSync } from "node:child_process"
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { join, resolve } from "node:path"
import { _electron as electron, type ElectronApplication, type Page } from "playwright-core"
import type { FlybotsApi } from "../src/shared/ipc.ts"
import { openLocalAgents } from "./e2e-local.mts"

const root = resolve(import.meta.dirname, "..")
if (process.platform === "linux" && process.env.DISPLAY === undefined && process.env.FLYBOTS_E2E_XVFB !== "1") {
  const result = spawnSync("xvfb-run", ["-a", process.execPath, ...process.argv.slice(1)], { stdio: "inherit", env: { ...process.env, FLYBOTS_E2E_XVFB: "1" } })
  process.exit(result.status ?? 1)
}
const engine = resolve(process.env.FLYBOTS_E2E_VOXLOOM ?? join(root, "..", "voxloom"))
if (!existsSync(join(root, "dist", "main.cjs")) || !existsSync(join(engine, "src", "main.ts"))) { console.error("this needs `bun run build` and the sibling voxloom checkout"); process.exit(2) }

export const REPLY = "这是测试模型的回答。"
export const base = mkdtempSync("/tmp/fbt-")
const shots = process.env.FLYBOTS_E2E_SHOTS
const bin = join(base, "voxloom")
writeFileSync(bin, `#!/bin/sh\nexec bun ${JSON.stringify(join(engine, "src", "main.ts"))} "$@"\n`)
chmodSync(bin, 0o755)
export const check = (condition: boolean, what: string): void => { if (!condition) throw new Error(`FAILED: ${what}`); console.log(`ok: ${what}`) }

/** Installed plugins are read-only folders. */
function writable(path: string): void { if (!lstatSync(path).isDirectory()) return; chmodSync(path, 0o700); for (const name of readdirSync(path)) writable(join(path, name)) }

// A model that answers everything with one sentence, and keeps what it was sent.
export const asks: Array<{ text: string; tools: string[] }> = []
/** What the model does instead when it returns something: a sentence, or a call of `voxloom_admin.invoke`. */
export type Said = string | { tool: string; args: Record<string, unknown> }
export const script: { answer?: (messages: Array<{ role: string; content?: unknown }>) => Said | undefined } = {}
const model = createServer((request, response) => {
  let text = ""
  request.on("data", (chunk) => { text += chunk }).on("end", () => {
    const asked = JSON.parse(text || "{}") as { stream?: boolean; tools?: Array<{ function?: { name?: string } }>; messages?: Array<{ role: string; content?: unknown }> }
    asks.push({ text, tools: (asked.tools ?? []).map((tool) => tool.function?.name ?? "") })
    const invoke = asked.tools?.find((tool) => /^voxloom_admin_invoke(_[0-9a-f]+)?$/u.test(tool.function?.name ?? ""))?.function?.name
    const said = invoke === undefined ? undefined : script.answer?.(asked.messages ?? [])
    const message = said === undefined || typeof said === "string" ? { role: "assistant", content: said ?? REPLY }
      : { role: "assistant", content: null, tool_calls: [{ index: 0, id: `call_${asks.length}`, type: "function", function: { name: invoke, arguments: JSON.stringify(said) } }] }
    const reason = "tool_calls" in message ? "tool_calls" : "stop"
    const streamed = asked.stream !== false
    const choice = (key: string, reason: string | null, message: object) => ({ id: "u", created: 1, model: "m", object: streamed ? "chat.completion.chunk" : "chat.completion", choices: [{ index: 0, [key]: message, finish_reason: reason }] })
    response.writeHead(200, { "content-type": streamed ? "text/event-stream" : "application/json" })
    response.end(streamed ? `data: ${JSON.stringify(choice("delta", null, message))}\n\ndata: ${JSON.stringify(choice("delta", reason, {}))}\n\ndata: [DONE]\n\n` : JSON.stringify(choice("message", reason, message)))
  })
})
await new Promise<void>((done) => model.listen(0, "127.0.0.1", done))
export const modelUrl = `http://127.0.0.1:${(model.address() as AddressInfo).port}`

const apps: ElectronApplication[] = []
export const refs = async (page: Page): Promise<string[]> => await page.evaluate(async () => { const agents = await (globalThis as unknown as { flybots: FlybotsApi }).flybots.agents("voxloom"); return agents.ok ? agents.value.map((agent) => agent.ref) : [] })
export interface Person { app: ElectronApplication; page: Page; shot(what: string): Promise<void> }
/** A computer that was on before and was closed (`app.close()`) starts again with what it has. With `old`, the computer has the data in that file, which an earlier version left (voxloom tests/fixtures/old-data). */
export async function person(name: string, old?: string): Promise<Person> {
  const dir = join(base, name), data = join(dir, "data"), again = existsSync(data)
  mkdirSync(data, { recursive: true })
  mkdirSync(join(dir, "home"), { recursive: true })
  // As in the installed app: the engine takes calls from the network, at a .local name that other computers need not find.
  mkdirSync(join(dir, "ud"), { recursive: true })
  if (!again) writeFileSync(join(dir, "ud", "settings.json"), JSON.stringify({ a2aSharing: { enabled: true } }))
  const port = (model.address() as AddressInfo).port
  const provisions = { schemaVersion: 1, revision: 1, channels: [], defaultModel: { providerId: "fixture", model: "model" }, providers: [{ providerId: "fixture", label: "Fixture", baseUrl: `http://127.0.0.1:${port}`, apiKey: "fixture-key-0123456789", apiFormat: "openai", models: ["model"], sharedModels: ["model"] }] }
  const made = again ? { status: 0, stderr: "" } : spawnSync("bun", ["-e", old === undefined
    ? `(await import(${JSON.stringify(join(engine, "src/config/provisions.ts"))})).writeProvisionsRoot(${JSON.stringify(data)}, ${JSON.stringify(provisions)})`
    : `(await import(${JSON.stringify(join(engine, "tests/helpers/old-data.ts"))})).unpackOldData(${JSON.stringify(join(engine, "tests/fixtures/old-data", old))}, ${JSON.stringify(data)}, ${port})`], { encoding: "utf8" })
  if (made.status !== 0) throw new Error(made.stderr)
  const app = await electron.launch({ executablePath: join(root, "node_modules", "electron", "dist", process.platform === "darwin" ? "Electron.app/Contents/MacOS/Electron" : "electron"), args: [root, "--no-sandbox", "--password-store=basic"],
    env: { ...process.env, FLYBOTS_USER_DATA: join(dir, "ud"), FLYBOTS_E2E: "1", HOME: join(dir, "home"), FLYBOTS_VOXLOOM_BIN: bin, FLYBOTS_VOXLOOM_DATA_DIR: data, BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0", VOXLOOM_DATA_DIR: "" } as Record<string, string> })
  apps.push(app)
  // Every native question is answered with its first button, which is the one that goes on.
  // A machine for tests has no keyring, without which nobody can sign in, so Electron's plain storage stands in for it.
  await app.evaluate(({ dialog, safeStorage }) => {
    if (process.platform === "linux") { safeStorage.setUsePlainTextEncryption(true); safeStorage.getSelectedStorageBackend = () => "gnome_libsecret" }
    dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as never
  })
  const page = await openLocalAgents(app)
  app.context().setDefaultTimeout(15_000)
  await page.setViewportSize({ width: 1180, height: 780 })
  for (let left = 90; (await refs(page)).length === 0; left -= 1) { if (left === 0) throw new Error(`FAILED: ${name}'s engine did not start`); await new Promise((done) => setTimeout(done, 1_000)) }
  return { app, page, shot: async (what) => { if (shots !== undefined) await page.screenshot({ path: join(shots, `${what}.png`) }) } }
}

/** Types into the window for passwords once it is open, and sends it. `code`: the invitation code of a new account. */
export async function enterPassword(who: Person, password: string, shot?: string, code?: string): Promise<void> {
  let secure: Page | undefined
  for (let left = 100; left > 0 && secure === undefined; left -= 1) { secure = who.app.windows().find((item) => item.url().endsWith("secure.html")); await new Promise((done) => setTimeout(done, 100)) }
  if (secure === undefined) throw new Error("FAILED: the password window did not open")
  await secure.locator("input[type=password]").first().waitFor()
  for (const field of await secure.locator("input[type=password]").all()) await field.fill(password)
  if (code !== undefined) await secure.locator("input[name=code]").fill(code)
  if (shots !== undefined && shot !== undefined) await secure.screenshot({ path: join(shots, `${shot}.png`) })
  await secure.locator("button.primary, button[type=submit]").first().click()
}

/** Runs what happens between the apps, and takes everything down again. */
export async function play(scene: () => Promise<void>): Promise<void> {
  try { await scene() } catch (error) {
    for (const [index, app] of apps.entries()) if (shots !== undefined) for (const [at, page] of app.windows().entries()) await page.screenshot({ path: join(shots, `failed-${index}-${at}.png`), timeout: 3_000 }).catch(() => undefined)
    if (shots !== undefined) writeFileSync(join(shots, "failed-asks.json"), JSON.stringify(asks.slice(-6), null, 1))
    console.error(error)
    process.exitCode = 1
  } finally {
    await Promise.all(apps.map((app) => app.close().catch(() => undefined)))
    model.close()
    writable(base)
    rmSync(base, { recursive: true, force: true })
  }
}
