// A started run's machines note through the real handlers, for an engine that does (or does not) report `agentPlacement`.
import { BackendRegistry } from "../src/main/backends.ts"
import { BotsService } from "../src/main/a2a-bots.ts"
import { noDesktop } from "../src/main/desktop.ts"
import { createHandlers } from "../src/main/ipc-handlers.ts"
import { BundleService } from "../src/main/bundles.ts"
import { BotKeyStore } from "../src/main/key-store.ts"
import { Runs } from "../src/main/runs.ts"
import { memorySettingsIo, SettingsStore } from "../src/main/settings.ts"
import { SettingsService } from "../src/main/settings-service.ts"
import { CHANNELS } from "../src/shared/ipc.ts"
import { MACHINES_LABEL } from "../src/shared/house-rules.ts"
import { FakeBackend, FakeBot, secureDeps } from "./fakes.ts"

export async function setup(placement: boolean): Promise<string> {
  const backend = new FakeBackend()
  backend.metaValue = { ...backend.metaValue, capabilities: { ...backend.metaValue.capabilities, ...(placement ? { agentPlacement: true } : {}) } }
  const registry = new BackendRegistry([new FakeBot("voxloom", backend)])
  const store = new SettingsStore(memorySettingsIo(JSON.stringify({ servers: [{ id: "srv-1", name: "devbox", host: "dev@box" }] })))
  const runs = new Runs(registry)
  const keyStore = new BotKeyStore("/nonexistent/k.json", { isEncryptionAvailable: () => false, encryptString: () => { throw new Error("x") }, decryptString: () => { throw new Error("x") } })
  const handlers = createHandlers({
    ...secureDeps(registry), sidecar: { view: { state: "running" }, origin: "http://127.0.0.1:4000", dataDir: undefined, retry: async () => undefined } as never,
    keys: { login: "ok", current: () => ({ account: { accountId: "o" } }) } as never, registry, runs,
    bots: new BotsService({ store, keys: keyStore, registry, runs, bot: { keys: keyStore } }),
    bundles: new BundleService({ registry, files: { chooseSavePath: async () => null, chooseOpenPath: async () => null, read: () => ({ ok: false, reason: "unreadable" }), write: () => undefined } }),
    settings: new SettingsService({ store, keys: keyStore, desktop: noDesktop }), store, clipboard: { readText: async () => "" }, appVersion: "0.0.0", openExternal: () => undefined,
  })
  const started = await handlers[CHANNELS.runsStart]({ botId: "voxloom", agent: { ownerAccountId: "o", agentId: "a" }, input: "hi", conversation: "c1" }, { sink: { send: () => true }, surface: "main" })
  if (!(started as { ok: boolean }).ok) throw new Error(`run did not start: ${JSON.stringify(started)}`)
  const item = backend.starts[0]?.context?.find((entry) => entry.kind === "note" && entry.label === MACHINES_LABEL)
  if (item === undefined || item.kind !== "note") throw new Error("no machines note was attached")
  return item.text
}
