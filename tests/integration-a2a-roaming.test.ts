// The opt-in check uses real multicast and two isolated engines. The portable
// restart check simulates only discovery and TCP routing above loopback.
import { afterAll, describe, expect, test } from "bun:test"
import { existsSync, mkdirSync } from "node:fs"
import { join } from "node:path"
import { connect, type ConnectionOptions } from "node:tls"
import { defaultVoxloomBinary } from "../scripts/lib/package-lib.ts"
import { testAgent } from "../src/main/a2a-bots.ts"
import { resolveA2aPort } from "../src/main/a2a-connection.ts"
import { createPinnedFetch } from "../src/main/a2a-dial.ts"
import { prepareHosting, type A2aHosting } from "../src/main/a2a-hosting.ts"
import { A2aLanPublisher, lookupA2aLan, primaryLan } from "../src/main/a2a-lan.ts"
import { createCore } from "../src/main/core.ts"
import { CHANNELS } from "../src/shared/ipc.ts"
import type { A2aImportPreviewOutcome, Result } from "../src/shared/model.ts"
import { SidecarManager } from "../src/main/sidecar.ts"
import { KeyHolder } from "../src/main/voxloom-key.ts"
import { createA2aBackend } from "../vendor/voxloom-agent-client/src/a2a.ts"
import { createAgentClient, type AgentBackend } from "../vendor/voxloom-agent-client/src/index.ts"
import { cleanup, tempDir, waitFor } from "./helpers.ts"

afterAll(cleanup)
const bin = defaultVoxloomBinary(join(import.meta.dir, ".."))
const suite = existsSync(bin) ? describe : describe.skip

async function publish<T>(dir: string, identity: A2aHosting, run: (owner: AgentBackend) => Promise<T>): Promise<T> {
  const env = {
    HOME: join(dir, "home"), TMPDIR: dir, PATH: process.env.PATH,
    VOXLOOM_NO_WEB_UI: "1", VOXLOOM_VIVARIUM_SOURCE: "", VOXLOOM_SHELL_ENV_RESOLVED: "1",
    VOXLOOM_PERSONAL_A2A_ORIGIN: identity.origin,
    VOXLOOM_PERSONAL_A2A_CERT: identity.cert, VOXLOOM_PERSONAL_A2A_KEY: identity.key,
  }
  const sidecar = new SidecarManager({ binSetting: bin, dataDir: join(dir, "d"), env })
  const keys = new KeyHolder({ command: words => sidecar.cliCommand(words), envOf: () => sidecar.childEnv() })
  try {
    await sidecar.start()
    expect(sidecar.view.state).toBe("running")
    const login = await keys.refresh()
    if (!login.ok) throw new Error(login.message)
    const { origin, token } = login.key
    return await run(createAgentClient({ origin, token }))
  } finally {
    keys.clear()
    await sidecar.stop()
  }
}

suite("A2A roaming against the packaged VoxLoom build", () => {
  // Opt in on an mDNS-capable LAN. This opens a short-lived listener with a throwaway identity.
  test.skipIf(process.env.FLYBOTS_TEST_MDNS !== "1")("parallel lookup, pinned requests and engine preview use real mDNS", async () => {
    const dir = tempDir()
    mkdirSync(join(dir, "home"))
    const lan = primaryLan()!
    const port = await resolveA2aPort(0)
    const identity = prepareHosting(join(dir, "identity"), undefined, port)!
    const publisher = new A2aLanPublisher()
    await publish(dir, identity, async owner => {
      const agent = (await owner.agents()).find(item => item.name === "Assistant")!
      const invite = await owner.createA2aInvite!(agent, agent.revision)
      try {
        publisher.publish(identity.pin)
        await waitFor(() => publisher.status === "active", 3000, "mDNS binding")
        const controller = new AbortController()
        const aborted = lookupA2aLan(identity.pin, controller.signal)
        const routes = Promise.all(Array.from({ length: 8 }, () => lookupA2aLan(identity.pin, AbortSignal.timeout(1800))))
        controller.abort()
        expect(await aborted).toEqual([])
        for (const result of await routes) expect(result).toContain(lan.address)
        const transport = createPinnedFetch(identity.pin, lookupA2aLan)
        const agentUrl = identity.liveOrigin!() + new URL(invite.address).pathname
        const card = await transport(agentUrl + "/.well-known/agent-card.json")
        expect(card.ok).toBe(true)
        await card.body?.cancel()
        expect(transport.verifiedAddress()).toBe(lan.address)
        const probe = (key: string) => testAgent({ agentUrl, key, pin: identity.pin, lookup: lookupA2aLan })
        expect(await probe(invite.key)).toMatchObject({ ok: true, keyVerified: true })
        expect(await probe("invalid-key")).toMatchObject({ ok: false, code: "unauthorized" })
        const preview = await owner.previewA2a!({ cardUrl: invite.address, token: invite.key, certPin: identity.pin, allowPrivate: true })
        expect(preview.keyVerified).toBe(true)
        expect(new URL(preview.cardUrl).origin).toBe(identity.origin)

        // Import on an independent recipient through the actual Flybots handlers.
        const other = tempDir()
        mkdirSync(join(other, "home"))
        const receiver = createCore({
          appVersion: "test", openExternal: () => {}, a2a: { lookup: lookupA2aLan },
          sidecar: { binSetting: bin, dataDir: join(other, "d"), env: {
            HOME: join(other, "home"), TMPDIR: other, PATH: process.env.PATH,
            VOXLOOM_NO_WEB_UI: "1", VOXLOOM_VIVARIUM_SOURCE: "", VOXLOOM_SHELL_ENV_RESOLVED: "1",
          } },
          clipboard: { readText: async () => JSON.stringify({
            format: "flybots.a2a.v1", name: "Test peer", agentUrl, key: invite.key, pin: identity.pin,
          }) },
        })
        const context = { surface: "main" as const, sink: { send: () => true } }
        try {
          await receiver.start()
          await waitFor(() => receiver.keys.login === "ok", 15_000, "second engine login")
          const proposal = await receiver.handlers[CHANNELS.a2aImportPreview]({ mode: "clipboard", botId: "voxloom" }, context) as Result<A2aImportPreviewOutcome>
          if (!proposal.ok) throw new Error(proposal.error.code)
          if (proposal.value.status !== "preview") throw new Error("missing preview")
          const view = proposal.value.preview
          expect(view).toMatchObject({ backendMode: "first_class", keyVerified: true, isPrivateAddress: true, roaming: true })
          const imported = await receiver.handlers[CHANNELS.a2aImportConfirm]({ handle: view.handle, name: "Test peer", allowPrivate: true }, context)
          expect(imported).toMatchObject({ ok: true, value: { status: "imported_agent" } })
          const importedAgent = await receiver.registry.call("voxloom", async backend => (await backend.agents()).find(item => item.kind === "a2a"))
          expect(importedAgent?.a2aSummary).toMatchObject({ host: new URL(identity.origin).host, pinned: true, allowPrivate: true })
        } finally { await receiver.stop() }
      } finally {
        publisher.publish(null)
        await owner.revokeA2aInvite!(invite.tokenId!)
      }
    })
  }, 90_000)

  test("a peer keeps its invitation after a move and restart, until revoked", async () => {
    const dir = tempDir()
    mkdirSync(join(dir, "home"))
    const port = await resolveA2aPort(0)
    let address = "192.0.2.10"
    const prepare = () => prepareHosting(join(dir, "identity"), undefined, port, () => address)!
    const before = prepare()
    expect(new URL(before.origin).hostname).toEndWith(".local")
    const open = (options: ConnectionOptions) => {
      if (options.host !== address || options.port !== port) throw new Error("No route to the old address")
      return connect({ ...options, host: "127.0.0.1", port })
    }
    const transport = createPinnedFetch(before.pin, async pin => pin === before.pin ? [address] : [], open)
    const statuses: number[] = []
    const send = async (input: string | URL | Request, init?: RequestInit) => {
      const response = await transport(input, init)
      if (init?.method === "POST") statuses.push(response.status)
      return response
    }
    // ListTasks succeeds without running a model. An empty result becomes SDK not_found.
    const list = (client: AgentBackend) => client.conversationRuns("roaming-proof", { limit: 1 })
    const { peer, tokenId, canonical } = await publish(dir, before, async owner => {
      const agent = (await owner.agents()).find(item => item.name === "Assistant")!
      const invite = await owner.createA2aInvite!(agent, agent.revision)
      expect(new URL(invite.address).origin).toBe(before.origin)
      expect(invite.certPin === before.pin).toBe(true)
      const agentUrl = before.liveOrigin!() + new URL(invite.address).pathname
      const client = (token: string) => createA2aBackend({ agentUrl, token, fetch: send as typeof fetch })
      const peer = client(invite.key)
      await expect(list(peer)).rejects.toMatchObject({ code: "not_found" })
      expect(transport.verifiedAddress()).toBe(address)
      await expect(list(client("invalid-key"))).rejects.toMatchObject({ code: "unauthorized" })
      expect(statuses).toEqual([200, 401])
      return { peer, tokenId: invite.tokenId!, canonical: invite.address }
    })
    address = "192.0.2.20"
    const after = prepare()
    expect(after.origin).toBe(before.origin)
    expect(after.pin === before.pin).toBe(true)
    expect(before.liveOrigin!()).toBe(`https://${address}:${port}`)
    await publish(dir, after, async owner => {
      await expect(list(peer)).rejects.toMatchObject({ code: "not_found" })
      expect(transport.verifiedAddress()).toBe(address)
      // Even a fresh card fetched at the new IP must still advertise the canonical RPC URL.
      const cardUrl = after.liveOrigin!() + new URL(canonical).pathname + "/.well-known/agent-card.json"
      const wrongPin = createPinnedFetch("0".repeat(64), undefined, open)
      await expect(wrongPin(cardUrl)).rejects.toThrow("certificate")
      const card = await (await transport(cardUrl)).json()
      expect(card).toMatchObject({ supportedInterfaces: [{ protocolBinding: "JSONRPC", url: canonical }] })
      const invites = await owner.listA2aInvites!()
      expect(invites).toMatchObject([{ tokenId, audience: before.origin, revokedAt: null, lastUsedAt: expect.any(Number) }])
      expect((await owner.revokeA2aInvite!(tokenId)).revoked).toBe(true)
      await expect(list(peer)).rejects.toMatchObject({ code: "unauthorized" })
      expect(statuses).toEqual([200, 401, 200, 401])
    })
  }, 120_000)
})
