import { afterAll, describe, expect, test } from "bun:test"
import { listA2aHostCandidates, prepareA2aIdentity } from "../src/main/a2a-connection.ts"
import { BackendRegistry } from "../src/main/backends.ts"
import { BotsService } from "../src/main/a2a-bots.ts"
import { BundleService } from "../src/main/bundles.ts"
import { noDesktop } from "../src/main/desktop.ts"
import { createHandlers } from "../src/main/ipc-handlers.ts"
import { BotKeyStore } from "../src/main/key-store.ts"
import { Runs } from "../src/main/runs.ts"
import { SettingsService } from "../src/main/settings-service.ts"
import { memorySettingsIo, parseSettings, SettingsStore } from "../src/main/settings.ts"
import { CHANNELS, CHANNEL_SURFACES, parsers } from "../src/shared/ipc.ts"
import { checkA2aHost, checkA2aPort, checkProxySettings } from "../src/shared/network-settings.ts"
import type { ProxySettings } from "../src/shared/model.ts"
import { FakeBackend, FakeBot, secureDeps } from "./fakes.ts"
import { cleanup, tempDir } from "./helpers.ts"

afterAll(cleanup)

describe("network-settings validators", () => {
  test("checkProxySettings validates mode, URLs, credentials, fragments, and control chars", () => {
    expect(checkProxySettings({ mode: "system" })).toEqual({ ok: true, value: { mode: "system" } })
    expect(checkProxySettings({ mode: "direct" })).toEqual({ ok: true, value: { mode: "direct" } })
    expect(checkProxySettings({ mode: "manual", httpProxy: " http://127.0.0.1:7890 ", noProxy: "localhost,127.0.0.1" })).toEqual({
      ok: true,
      value: { mode: "manual", httpProxy: "http://127.0.0.1:7890", noProxy: "localhost,127.0.0.1" },
    })
    expect(checkProxySettings({ mode: "bogus" }).ok).toBe(false)
    expect(checkProxySettings({ mode: "manual", httpProxy: "ftp://proxy.local:21" }).ok).toBe(false)
    expect(checkProxySettings({ mode: "manual", httpsProxy: "http://user:pass@proxy.local:8080" }).ok).toBe(false)
    expect(checkProxySettings({ mode: "manual", httpProxy: "http://proxy.local:8080#frag" }).ok).toBe(false)
    expect(checkProxySettings({ mode: "manual", noProxy: "bad\nline" }).ok).toBe(false)
    expect(checkProxySettings({ mode: "manual", extra: "nope" }).ok).toBe(false)
  })

  test("checkA2aHost rejects loopback/link-local/0.0.0.0 and accepts LAN IPv4 or hostnames", () => {
    expect(checkA2aHost(undefined)).toEqual({ ok: true, value: undefined })
    expect(checkA2aHost("  ")).toEqual({ ok: true, value: undefined })
    expect(checkA2aHost("192.168.1.42")).toEqual({ ok: true, value: "192.168.1.42" })
    expect(checkA2aHost("my-mac.tailnet.ts.net")).toEqual({ ok: true, value: "my-mac.tailnet.ts.net" })
    for (const bad of ["127.0.0.1", "0.0.0.0", "169.254.1.9", "localhost", "https://192.168.1.1", "10.0.0.1:8080", "bad host"]) {
      expect(checkA2aHost(bad).ok).toBe(false)
    }
  })

  test("checkA2aPort checks integer bounds 1024..65535", () => {
    expect(checkA2aPort(null)).toEqual({ ok: true, value: undefined })
    expect(checkA2aPort(47822)).toEqual({ ok: true, value: 47822 })
    expect(checkA2aPort(80).ok).toBe(false)
    expect(checkA2aPort(70000).ok).toBe(false)
    expect(checkA2aPort(1234.5).ok).toBe(false)
  })
})

describe("settings & IPC wiring for proxy, a2aSharing, and sidecarRestart", () => {
  test("parseSettings preserves valid proxy/a2aSharing and drops invalid entries", () => {
    const ok = parseSettings(JSON.stringify({
      proxy: { mode: "manual", httpProxy: "http://127.0.0.1:7890", noProxy: "localhost" },
      a2aSharing: { enabled: true, host: "10.0.0.5", port: 48000 },
    }))
    expect(ok.proxy).toEqual({ mode: "manual", httpProxy: "http://127.0.0.1:7890", noProxy: "localhost" })
    expect(ok.a2aSharing).toEqual({ enabled: true, host: "10.0.0.5", port: 48000 })

    const invalid = parseSettings(JSON.stringify({
      proxy: { mode: "manual", httpProxy: "https://user:pass@bad:8080" },
      a2aSharing: { enabled: "yes", port: 12 },
    }))
    expect(invalid.proxy).toBeUndefined()
    expect(invalid.a2aSharing).toBeUndefined()
  })

  test("IPC validators enforce proxy, a2aSharing, and sidecarRestart rules", () => {
    expect(CHANNEL_SURFACES[CHANNELS.sidecarRestart]).toEqual(["main"])
    expect(parsers[CHANNELS.settingsUpdate]({
      proxy: { mode: "manual", httpsProxy: "https://proxy.example.com:8443" },
      a2aSharing: { enabled: true, host: "studio.ts.net", port: 49000 },
    })).toEqual({
      proxy: { mode: "manual", httpsProxy: "https://proxy.example.com:8443" },
      a2aSharing: { enabled: true, host: "studio.ts.net", port: 49000 },
    })
    expect(() => parsers[CHANNELS.settingsUpdate]({ proxy: { mode: "manual", httpProxy: "ftp://x" } })).toThrow()
    expect(() => parsers[CHANNELS.settingsUpdate]({ a2aSharing: { host: "127.0.0.1" } })).toThrow()
    expect(() => parsers[CHANNELS.settingsUpdate]({ a2aSharing: { port: 80 } })).toThrow()
  })

  test("SettingsService updates proxy/a2aSharing, calls onProxyChanged, and sidecarRestart restarts", async () => {
    const backend = new FakeBackend()
    const registry = new BackendRegistry([new FakeBot("voxloom", backend)])
    const sidecar = { view: { state: "running" }, origin: "http://127.0.0.1:4000", dataDir: undefined, retry: async () => undefined, restart: async () => ({ state: "running" }) } as never
    const keys = { login: "ok", current: () => ({ account: { accountId: "o" } }) } as never
    const store = new SettingsStore(memorySettingsIo())
    const runs = new Runs(registry)
    const keyStore = new BotKeyStore("/nonexistent/k.json", { isEncryptionAvailable: () => false, encryptString: () => { throw new Error("x") }, decryptString: () => { throw new Error("x") } })
    const bots = new BotsService({ store, keys: keyStore, registry, runs, bot: { keys: keyStore } })
    const proxyUpdates: Array<ProxySettings | undefined> = []
    let restarted = 0
    const settings = new SettingsService({
      store,
      keys: keyStore,
      desktop: { ...noDesktop, a2aSharing: { origin: "https://10.0.0.5:48000", pin: "a".repeat(64), confirm: async () => true, copy: async () => undefined } },
      defaultA2aSharingEnabled: false,
      listA2aInterfaces: () => [{ name: "en0", address: "10.0.0.5" }],
      onProxyChanged: (proxy) => { proxyUpdates.push(proxy) },
    })
    const bundles = new BundleService({ registry, files: { chooseSavePath: async () => null, chooseOpenPath: async () => null, read: () => ({ ok: false, reason: "unreadable" }), write: () => undefined } })
    const handlers = createHandlers({
      ...secureDeps(registry),
      sidecar,
      keys,
      registry,
      runs,
      bots,
      bundles,
      settings,
      store,
      clipboard: { readText: async () => "" },
      appVersion: "0.0.0",
      openExternal: () => undefined,
      restartSidecar: async () => { restarted += 1 },
    })
    const sink = { send: () => true }

    const initial = await handlers[CHANNELS.settingsGet](undefined, { sink, surface: "main" })
    expect(initial).toMatchObject({
      ok: true,
      value: {
        proxy: { mode: "system" },
        a2aSharing: { enabled: false, host: null, port: null, activeOrigin: "https://10.0.0.5:48000", interfaces: [{ name: "en0", address: "10.0.0.5" }] },
      },
    })

    const updated = await handlers[CHANNELS.settingsUpdate]({
      proxy: { mode: "manual", httpProxy: "http://127.0.0.1:7890" },
      a2aSharing: { enabled: true, host: "studio.ts.net", port: 48000 },
    }, { sink, surface: "main" })
    expect(updated).toMatchObject({
      ok: true,
      value: {
        proxy: { mode: "manual", httpProxy: "http://127.0.0.1:7890" },
        a2aSharing: { enabled: true, host: "studio.ts.net", port: 48000 },
      },
    })
    expect(proxyUpdates).toEqual([{ mode: "manual", httpProxy: "http://127.0.0.1:7890" }])

    const restartRes = await handlers[CHANNELS.sidecarRestart](undefined, { sink, surface: "main" })
    expect(restartRes).toMatchObject({ ok: true, value: { sidecar: { state: "running" } } })
    expect(restarted).toBe(1)
  })

  test("listA2aHostCandidates excludes loopback/link-local and prepareA2aIdentity supports hostnames", () => {
    const candidates = listA2aHostCandidates()
    for (const c of candidates) {
      expect(c.address.startsWith("127.")).toBe(false)
      expect(c.address.startsWith("169.254.")).toBe(false)
    }
    const dir = tempDir()
    expect(prepareA2aIdentity(dir, "127.0.0.1", 47822)).toBeNull()
    const id = prepareA2aIdentity(dir, "my-box.tailnet.ts.net", 48001)
    expect(id).not.toBeNull()
    expect(id?.origin).toBe("https://my-box.tailnet.ts.net:48001")
  })
})
