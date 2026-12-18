import { describe, expect, test } from "bun:test"
import { checkAccelerator, DEFAULT_SHORTCUT } from "../src/shared/accelerator.ts"
import { checkAgentUrl } from "../src/shared/agent-url.ts"
import { CHANNELS, IpcValidationError, parsers } from "../src/shared/ipc.ts"

describe("A2A address policy", () => {
  test("https is accepted, normalised without a trailing slash, with the host reported", () => {
    expect(checkAgentUrl("https://agents.example.com/a2a/agents/abc/")).toEqual({ ok: true, url: "https://agents.example.com/a2a/agents/abc", host: "agents.example.com" })
    expect(checkAgentUrl("  https://example.com:8443/x  ")).toMatchObject({ ok: true, url: "https://example.com:8443/x", host: "example.com:8443" })
  })

  test("http only for loopback hosts", () => {
    for (const ok of ["http://localhost:3000/a", "http://127.0.0.1:8080", "http://127.5.6.7/a", "http://[::1]:9/a"]) expect(checkAgentUrl(ok)).toMatchObject({ ok: true })
    for (const bad of ["http://example.com/a", "http://192.168.1.5/a", "http://10.0.0.1", "http://localhost.evil.com/a", "http://127.0.0.1.evil.com/a"]) expect(checkAgentUrl(bad)).toMatchObject({ ok: false })
  })

  test("private-network and IP-literal hosts over https are the user's choice and are accepted", () => {
    for (const ok of ["https://10.0.0.8/a2a", "https://192.168.1.20:8443/a", "https://intranet/a", "https://[fd00::1]/a"]) expect(checkAgentUrl(ok)).toMatchObject({ ok: true })
  })

  test("credentials, query, fragment, other schemes, spaces and non-text are refused", () => {
    for (const bad of ["https://user:pw@example.com/a", "https://user@example.com/a", "https://example.com/a?x=1", "https://example.com/a#f", "ftp://example.com/a", "file:///etc/passwd", "javascript:alert(1)", "https://exa mple.com", "example.com/a", "", "   ", "https://"]) {
      expect(checkAgentUrl(bad)).toMatchObject({ ok: false })
    }
    expect(checkAgentUrl(5)).toMatchObject({ ok: false })
    expect(checkAgentUrl(`https://example.com/${"a".repeat(3000)}`)).toMatchObject({ ok: false })
    const refused = checkAgentUrl("https://user:secret@example.com/a")
    expect(JSON.stringify(refused)).not.toContain("secret")
  })

  test("the IPC validator applies the same rule", () => {
    expect(parsers[CHANNELS.botsAdd]({ name: " Ops ", agentUrl: "https://example.com/a/", key: " k " })).toEqual({ name: "Ops", agentUrl: "https://example.com/a", key: "k" })
    expect(parsers[CHANNELS.botsAdd]({ name: "Ops", agentUrl: "https://example.com/a", key: "   " })).toEqual({ name: "Ops", agentUrl: "https://example.com/a" })
    expect(() => parsers[CHANNELS.botsAdd]({ name: "Ops", agentUrl: "http://example.com/a" })).toThrow(IpcValidationError)
    expect(() => parsers[CHANNELS.botsAdd]({ name: "", agentUrl: "https://example.com/a" })).toThrow(IpcValidationError)
    expect(() => parsers[CHANNELS.botsAdd]({ name: "a\nb", agentUrl: "https://example.com/a" })).toThrow(IpcValidationError)
    expect(() => parsers[CHANNELS.botsAdd]({ name: "x", agentUrl: "https://example.com/a", key: "a\r\nX-Evil: 1" })).toThrow(IpcValidationError)
    expect(() => parsers[CHANNELS.botsAdd]({ name: "x", agentUrl: "https://example.com/a", extra: 1 })).toThrow(IpcValidationError)
    expect(parsers[CHANNELS.botsTest]({ botId: "a2a-1" })).toEqual({ botId: "a2a-1" })
    expect(parsers[CHANNELS.botsTest]({ agentUrl: "http://localhost:1/a" })).toEqual({ agentUrl: "http://localhost:1/a" })
    expect(() => parsers[CHANNELS.botsTest]({ agentUrl: "http://example.com/a" })).toThrow(IpcValidationError)
  })

  test("a validation error never echoes the key", () => {
    try { parsers[CHANNELS.botsAdd]({ name: "x", agentUrl: "http://example.com/a", key: "SECRETKEYVALUE" }) } catch (error) { expect(String((error as Error).message)).not.toContain("SECRETKEYVALUE") }
    try { parsers[CHANNELS.botsAdd]({ name: "x", agentUrl: "https://example.com/a", key: "SECRET\nKEYVALUE" }) } catch (error) { expect(String((error as Error).message)).not.toContain("SECRET") }
  })
})

describe("accelerators", () => {
  test("the default and ordinary shortcuts are valid; typos are explained", () => {
    expect(checkAccelerator(DEFAULT_SHORTCUT)).toEqual({ ok: true, accelerator: DEFAULT_SHORTCUT })
    expect(checkAccelerator("Alt + Shift + K")).toEqual({ ok: true, accelerator: "Alt+Shift+K" })
    expect(checkAccelerator("Control+F12")).toMatchObject({ ok: true })
    for (const bad of ["", "Space", "Ctrl+", "Ctrl+Ctrl+K", "Hyper+K", "Ctrl+Foo", "Ctrl+Shift+Space+K", "Ctrl+F25"]) expect(checkAccelerator(bad)).toMatchObject({ ok: false })
  })

  test("settings.update validation: shortcut, binary path, data directory, dws binary", () => {
    expect(parsers[CHANNELS.settingsUpdate]({ shortcut: "", voxloomBin: "  ", dataDir: null, dwsBin: "  " })).toEqual({ shortcut: "", voxloomBin: null, dataDir: null, dwsBin: null })
    expect(parsers[CHANNELS.settingsUpdate]({ dataDir: "/srv/voxloom", dwsBin: "/Users/alice/scripts/my-dws.sh" })).toEqual({ dataDir: "/srv/voxloom", dwsBin: "/Users/alice/scripts/my-dws.sh" })
    expect(() => parsers[CHANNELS.settingsUpdate]({ dataDir: "relative/dir" })).toThrow(IpcValidationError)
    expect(() => parsers[CHANNELS.settingsUpdate]({ dwsBin: "scripts/my-dws.sh" })).toThrow(IpcValidationError)
    expect(() => parsers[CHANNELS.settingsUpdate]({ shortcut: "oops" })).toThrow(IpcValidationError)
    expect(() => parsers[CHANNELS.settingsUpdate]({ voxloomBin: "a\0b" })).toThrow(IpcValidationError)
    expect(() => parsers[CHANNELS.settingsUpdate]({ dwsBin: "/tmp/a\0b" })).toThrow(IpcValidationError)
  })
})
