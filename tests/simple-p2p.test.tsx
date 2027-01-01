import { describe, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { A2aTransferService } from "../src/main/a2a-transfer.ts"
import { readA2aCard, wrongCardTypeError } from "../src/main/a2a-connection.ts"
import { GroupPeople } from "../src/main/group-people.ts"
import { CHANNELS, CHANNEL_SURFACES, parsers } from "../src/shared/ipc.ts"
import { detectPastedCardKind } from "../src/renderer/components/PasteCardDialog.tsx"
import { A2aShareDialog } from "../src/renderer/components/A2aShareDialog.tsx"
import { NetworkSettings } from "../src/renderer/components/NetworkSettings.tsx"
import { renderToStaticMarkup } from "react-dom/server"
import { checkRelay, relayForm, relayState } from "../src/renderer/state/network-form.ts"
import { canCreate, createPayload, newGroupDialog, newGroupReducer } from "../src/renderer/state/new-group.ts"
import { checkP2pRelayUrl } from "../src/shared/network-settings.ts"
import { AgentApiError, type AgentBackend } from "../vendor/voxloom-agent-client/src/index.ts"

const ENGINE_ID = `eng_${"a".repeat(22)}`
const BEARER_KEY = `vlu_${"b".repeat(43)}`
const PUB_KEY = "c".repeat(44)
const PIN = "d".repeat(64)

function encodeTestA2aCard(fields: Record<string, unknown>): string {
  const payload = Buffer.from(JSON.stringify(fields), "utf8").toString("base64url")
  const sum = createHash("sha256").update(payload, "utf8").digest("hex").slice(0, 8)
  return `vxa1_${payload}_${sum}`
}

describe("simple P2P relay & cards", () => {
  test("checkP2pRelayUrl allows plain http:// IP/domain and blocks disallowed addresses", () => {
    expect(checkP2pRelayUrl("http://192.168.1.10:47830")).toEqual({ ok: true, value: "http://192.168.1.10:47830" })
    expect(checkP2pRelayUrl("http://relay.example.com")).toEqual({ ok: true, value: "http://relay.example.com" })
    expect(checkP2pRelayUrl("ws://10.0.0.5:47830")).toEqual({ ok: true, value: "http://10.0.0.5:47830" })
    expect(checkP2pRelayUrl("wss://relay.example.com:443")).toEqual({ ok: true, value: "https://relay.example.com" })
    expect(checkP2pRelayUrl("http://0.0.0.0:47830").ok).toBe(false)
    expect(checkP2pRelayUrl("http://169.254.169.254:47830").ok).toBe(false)
    expect(checkP2pRelayUrl("http://224.0.0.1:47830").ok).toBe(false)
    expect(checkP2pRelayUrl("http://user:pass@relay.example.com:47830").ok).toBe(false)
    expect(checkP2pRelayUrl("http://relay.example.com:47830/path").ok).toBe(false)
    expect(checkP2pRelayUrl("http://relay.example.com:47830?foo=bar").ok).toBe(false)
  })

  test("network form relay helpers auto-prepend http:// and fall back to local relay when empty", () => {
    expect(checkRelay({ enabled: true, url: "10.0.0.2:47830", pin: "" })).toEqual({
      ok: true,
      value: { enabled: true, url: "http://10.0.0.2:47830", certPin: null },
    })
    expect(checkRelay({ enabled: false, url: "   ", pin: "" })).toEqual({
      ok: true,
      value: { enabled: false, url: null, certPin: null },
    })
    expect(checkRelay({ enabled: true, url: "relay.example.com", pin: "" })).toEqual({
      ok: true,
      value: { enabled: true, url: "http://relay.example.com", certPin: null },
    })
    expect(relayForm({ enabled: false, url: "http://192.168.1.5:47830", certPin: null, configured: true, connected: true, mode: "local" }).url).toBe("")
    expect(relayState({ enabled: false, url: "http://192.168.1.5:47830", certPin: null, configured: true, connected: true, mode: "local" }))
      .toEqual({ text: "本机中转（已自动开启）：http://192.168.1.5:47830", restart: false })
    expect(relayState({ enabled: true, url: "http://10.0.0.2:47830", certPin: null, configured: true, connected: true, mode: "local" }))
      .toEqual({ text: "重启后生效", restart: true })
    expect(relayState({ enabled: false, url: null, certPin: null, configured: true, connected: true, mode: "external" }))
      .toEqual({ text: "重启后切换为本机中转", restart: true })
  })

  test("readA2aCard round-trips valid vxa1_ cards, rejects tampering, and detects wrong card types", () => {
    const valid = encodeTestA2aCard({
      v: 1,
      n: "Helper Agent",
      a: "helper.v1",
      e: ENGINE_ID,
      k: PUB_KEY,
      r: "http://192.168.1.10:47830",
      rp: PIN.toUpperCase(),
      t: BEARER_KEY,
    })
    expect(readA2aCard(`  ${valid.slice(0, 24)}\n${valid.slice(24)}  `)).toEqual({
      name: "Helper Agent",
      agentId: "helper.v1",
      engineId: ENGINE_ID,
      publicKey: PUB_KEY,
      relayUrl: "http://192.168.1.10:47830",
      relayCertPin: PIN,
      key: BEARER_KEY,
      cardUrl: `vxp2p://${ENGINE_ID}/a2a/agents/helper.v1`,
      raw: valid,
    })

    const tampered = `${valid.slice(0, -1)}${valid.endsWith("0") ? "1" : "0"}`
    expect(() => readA2aCard(tampered)).toThrow(AgentApiError)
    expect(readA2aCard("fly.pm.v1.abc")).toBeNull()
    expect(wrongCardTypeError("vxc1_abc")?.message).toContain("好友名片")
    expect(wrongCardTypeError("vxgi1_abc")?.message).toContain("团队名片")
    expect(wrongCardTypeError(valid)).toBeNull()
  })

  test("A2aTransferService exports vxa1_ without legacy LAN sharing and imports via text without checkbox wall", async () => {
    const card = encodeTestA2aCard({
      v: 1,
      n: "Remote Helper",
      a: "remote-helper",
      e: ENGINE_ID,
      k: PUB_KEY,
      r: "http://10.0.0.9:47830",
      t: BEARER_KEY,
    })
    const copied: string[] = []
    const previewInputs: unknown[] = []
    const applyInputs: unknown[] = []
    const decideInputs: unknown[] = []
    let imported = false
    const backend: Partial<AgentBackend> = {
      meta: async () => ({
        capabilities: { a2aSharing: true, a2aImport: true, changes: true, changeFields: true },
        engine: { id: ENGINE_ID, publicKey: PUB_KEY, fingerprint: "aaaa-bbbb-cccc-dddd", relay: { configured: true, connected: true, mode: "local", url: "http://10.0.0.9:47830" } },
      }) as never,
      agents: async () => [
        {
          ref: "acct-me/remote-helper",
          ownerAccountId: "acct-me",
          agentId: "remote-helper",
          name: "Remote Helper",
          kind: "local",
          enabled: true,
          revision: 3,
        },
        ...(imported ? [{
          ref: "acct-me/imported-helper",
          ownerAccountId: "acct-me",
          agentId: "imported-helper",
          name: "Remote Helper",
          kind: "a2a",
          enabled: true,
          revision: 1,
        }] : []),
      ] as never,
      createA2aInvite: async () => ({
        tokenId: "tok_1",
        key: BEARER_KEY,
        address: `vxp2p://${ENGINE_ID}/a2a/agents/remote-helper`,
        card,
        expiresAt: 1_000_000,
      }),
      previewA2a: async (input) => {
        previewInputs.push(input)
        return {
          name: "Remote Helper",
          description: "Helps over P2P relay",
          cardUrl: `vxp2p://${ENGINE_ID}/a2a/agents/remote-helper`,
          host: "10.0.0.9:47830",
          skills: [{ id: "s1", name: "Search", description: "Finds things" }],
          streaming: true,
          auth: "bearer",
          keyVerified: true,
          isPrivateAddress: true,
        } as never
      },
      createChange: async (input) => {
        applyInputs.push(input)
        return {
          change: {
            changeId: "chg_1",
            tool: input.tool,
            state: "pending",
            digest: "d1",
            items: [{ key: "cardUrl", label: "cardUrl", value: "vxp2p://..." }],
            fields: [{ name: "bearerToken", label: "Token", secret: true }],
          },
        } as never
      },
      decideChange: async (_changeId, input) => {
        decideInputs.push(input)
        imported = true
        return {
          changeId: "chg_1",
          tool: "import_a2a_agent_with_key",
          state: "applied",
          digest: "d1",
          items: [],
          agent: { ownerAccountId: "acct-me", agentId: "imported-helper" },
          outcome: "acct-me/imported-helper",
        } as never
      },
    }
    const svc = new A2aTransferService({
      registry: { call: async <T,>(_id: string, fn: (b: AgentBackend) => Promise<T>) => await fn(backend as AgentBackend) } as never,
      sidecar: { hasChild: true, view: { state: "running" } } as never,
      keys: { current: () => ({ account: { accountId: "acct-me" } }) } as never,
      bots: {} as never,
      clipboard: { readText: async () => "", writeText: async (text: string) => { copied.push(text) } } as never,
      clock: { now: () => 1_000, setTimeout: () => null, clearTimeout: () => undefined } as never,
      newHandle: (() => {
        let n = 0
        return () => `handle_${++n}`
      })(),
    })

    const shared = await svc.startShare({ ownerAccountId: "acct-me", agentId: "remote-helper" })
    expect(shared).toMatchObject({ status: "ready", p2p: true, online: true, pinFingerprint: "P2P" })
    if (shared.status !== "ready") throw new Error("expected ready")
    await svc.copyShare(shared.handle)
    expect(copied).toEqual([card])

    const preview = await svc.previewImport({ botId: "voxloom", mode: "text", text: card })
    expect(preview.status).toBe("preview")
    if (preview.status !== "preview") throw new Error("expected preview")
    expect(preview.preview).toMatchObject({
      isPrivateAddress: false,
      allowPrivate: true,
      requiresSecureKey: false,
      keyVerified: true,
    })
    expect(previewInputs[0]).toEqual({
      cardUrl: `vxp2p://${ENGINE_ID}/a2a/agents/remote-helper`,
      token: BEARER_KEY,
      peerPublicKey: PUB_KEY,
      relayUrl: "http://10.0.0.9:47830",
      allowPrivate: true,
    })

    const confirmed = await svc.confirmImport({ handle: preview.preview.handle, name: "Remote Helper", allowPrivate: false })
    expect(confirmed).toMatchObject({ status: "imported_agent", agentRef: "acct-me/imported-helper" })
    expect(applyInputs[0]).toMatchObject({
      tool: "import_a2a_agent_with_key",
      args: {
        name: "Remote Helper",
        cardUrl: `vxp2p://${ENGINE_ID}/a2a/agents/remote-helper`,
        peerPublicKey: PUB_KEY,
        relayUrl: "http://10.0.0.9:47830",
        allowPrivate: true,
      },
    })
    expect(decideInputs[0]).toMatchObject({ decision: "approve", fields: { bearerToken: BEARER_KEY } })
  })

  test("GroupPeople.invite defaults to reusable Team Card and New group allows 0 local Agents", async () => {
    const calls: string[] = []
    const inviteCode = `vxgi1_${"A".repeat(40)}_0123abcd`
    const backend: Partial<AgentBackend> = {
      createGroupInvitation: async (_gid, input) => {
        calls.push(JSON.stringify(input))
        return { invitationId: "gi_0123456789abcdef", code: inviteCode, expiresAt: 999_999 }
      },
      groupInvitations: async () => [{
        invitationId: "gi_0123456789abcdef",
        state: "open",
        expired: false,
        createdAt: 1,
        expiresAt: 999_999,
        reusable: true,
        useCount: 3,
      } as never],
    }
    const people = new GroupPeople({
      registry: {
        call: async <T,>(_id: string, fn: (b: AgentBackend) => Promise<T>) => await fn(backend as AgentBackend),
        features: async () => ({ groupInvitations: true }) as never,
      } as never,
      groups: { routeHome: async () => "voxloom" } as never,
      links: { ownAccounts: () => ["acct-me"] } as never,
      clipboard: { readText: async () => "", writeText: async () => {} },
      localBotId: "voxloom",
      clock: { now: () => 1_000, setTimeout: () => null, clearTimeout: () => undefined } as never,
    })

    const made = await people.invite("voxloom", "grp_1", { note: "team" })
    expect(made.status).toBe("ready")
    expect(calls[0]).toBe('{"note":"team","reusable":true}')
    const list = await people.invitations("voxloom", "grp_1")
    expect(list.invitations[0]).toMatchObject({ reusable: true, useCount: 3 })

    const emptyTeam = newGroupReducer(newGroupDialog("voxloom"), { type: "name", value: "Project Team" })
    expect(canCreate(emptyTeam)).toBe(true)
    expect(createPayload(emptyTeam, [])).toEqual({ name: "Project Team", agents: [] })
  })

  test("universal PasteCardDialog classification, rotate IPC, clean P2P share dialog, and relay deploy hint", async () => {
    expect(CHANNEL_SURFACES[CHANNELS.cardsDetectClipboard]).toEqual(["main"])
    expect((parsers as Record<string, (r: unknown) => unknown>)[CHANNELS.cardsDetectClipboard]!(undefined)).toBeUndefined()
    expect((parsers as Record<string, (r: unknown) => unknown>)[CHANNELS.a2aPublish]!({ ownerAccountId: "acct-me", agentId: "a1", rotate: true }))
      .toEqual({ ownerAccountId: "acct-me", agentId: "a1", rotate: true })
    expect(() => (parsers as Record<string, (r: unknown) => unknown>)[CHANNELS.a2aPublish]!({ ownerAccountId: "acct-me", agentId: "a1", rotate: "yes" })).toThrow()

    expect(detectPastedCardKind("")).toBe("empty")
    expect(detectPastedCardKind("vxa1_abc_12345678")).toBe("a2a")
    expect(detectPastedCardKind("vxc1_abc_12345678")).toBe("contact")
    expect(detectPastedCardKind("vxgi1_abc_12345678")).toBe("group")
    expect(detectPastedCardKind("fly.pm.v1.xyz")).toBe("unknown")
    expect(detectPastedCardKind('{"format":"flybots.a2a.v1"}')).toBe("a2a")
    expect(detectPastedCardKind("random text")).toBe("unknown")

    const inviteOpts: unknown[] = []
    const backend: Partial<AgentBackend> = {
      meta: async () => ({
        capabilities: { a2aSharing: true },
        engine: { id: ENGINE_ID, publicKey: PUB_KEY, fingerprint: "aaaa-bbbb-cccc-dddd", relay: { configured: true, connected: true, mode: "local", url: "http://10.0.0.9:47830" } },
      }) as never,
      agents: async () => [{ ref: "acct-me/a1", ownerAccountId: "acct-me", agentId: "a1", name: "Helper", kind: "local", enabled: true, revision: 2 }] as never,
      createA2aInvite: async (_ref, _rev, opts) => {
        inviteOpts.push(opts)
        return {
          tokenId: "tok_2",
          key: BEARER_KEY,
          address: `vxp2p://${ENGINE_ID}/a2a/agents/a1`,
          card: encodeTestA2aCard({ v: 1, n: "Helper", a: "a1", e: ENGINE_ID, k: PUB_KEY, r: "http://10.0.0.9:47830", t: BEARER_KEY }),
          expiresAt: 1_000_000,
        }
      },
    }
    const svc = new A2aTransferService({
      registry: { call: async <T,>(_id: string, fn: (b: AgentBackend) => Promise<T>) => await fn(backend as AgentBackend) } as never,
      sidecar: { hasChild: true, view: { state: "running" } } as never,
      keys: { current: () => ({ account: { accountId: "acct-me" } }) } as never,
      bots: {} as never,
      clipboard: { readText: async () => "", writeText: async () => {} } as never,
      clock: { now: () => 1_000, setTimeout: () => null, clearTimeout: () => undefined } as never,
    })
    await svc.startShare({ ownerAccountId: "acct-me", agentId: "a1", rotate: true })
    expect(inviteOpts[0]).toEqual({ reusable: true, rotate: true })

    const shareHtml = renderToStaticMarkup(
      <A2aShareDialog
        share={{ status: "ready", handle: "h1", agentName: "Helper", automatic: false, p2p: true, pinFingerprint: "P2P", expiresAt: Date.now() + 86_400_000, revision: 1, online: true }}
        onClose={() => {}}
        onRotate={() => {}}
      />,
    )
    expect(shareHtml).toContain("复制 Agent 名片")
    expect(shareHtml).toContain("重置名片")
    expect(shareHtml).not.toContain("核对证书指纹")
    expect(shareHtml).not.toContain("跨网访问，前往联系人授权")

    const settingsHtml = renderToStaticMarkup(
      <NetworkSettings settings={null} busy={false} save={async () => null} policy={null} policyBusy={false} onDefaultMode={() => {}} />,
    )
    expect(settingsHtml).toContain("如何在固定机器上部署中转？")
    expect(settingsHtml).not.toContain("<details open")
  })
})
