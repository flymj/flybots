import { expect, test } from "bun:test"
import { AgentApiError } from "../vendor/voxloom-agent-client/src/index.ts"
import { qcaConnectionApi, readQcaConnections } from "../src/main/qca-connections.ts"
import { CHANNELS, parsers } from "../src/shared/ipc.ts"

const scoped = { id: "vault_private", type: "vault", identity_id: "idn_owner", display_name: "Developer tools" }
const credential = {
  id: "vcred_qca", type: "vault_credential", vault_id: scoped.id,
  auth: { type: "environment_variable", secret_name: "CURSOR_API_KEY", secret_value: "canary-value" },
}

test("only the selected Identity’s active credentials are projected, without ids or secrets", async () => {
  const paths: string[] = []
  const api = qcaConnectionApi(async path => {
    paths.push(path)
    if (path.includes("/credentials")) return {
      has_more: false,
      data: [credential, { ...credential, id: "vcred_mcp", auth: { type: "static_bearer", mcp_server_url: "https://example.com/private?key=canary-value" } }],
    }
    if (path.includes("&page=")) return { has_more: false, data: [scoped] }
    return { has_more: true, next_page: "opaque+/&", data: [
      { ...scoped, id: "vault_other", identity_id: "idn_other" },
      { ...scoped, id: "vault_account", identity_id: null },
      { ...scoped, id: "vault_archived", archived_at: "..."},
    ] }
  })
  const result = await readQcaConnections(api, "idn_owner", { reported: true, boundIds: [scoped.id], overrideIds: [scoped.id], excludedIds: [] })
  expect(paths).toEqual([
    "/vaults?identity_id=idn_owner&limit=100",
    "/vaults?identity_id=idn_owner&limit=100&page=opaque%2B%2F%26",
    "/vaults/vault_private/credentials?identity_id=idn_owner&limit=100",
  ])
  expect(result.action).toEqual({ available: true })
  expect(result.vaults).toHaveLength(1)
  expect(result.vaults?.[0]).toMatchObject({ bound: true, state: "Identity override" })
  expect(result.items[0]?.bound).toBe(true)
  expect(result.items.map(item => item.name)).toEqual(["CURSOR_API_KEY", "MCP bearer credential"])
  expect(JSON.stringify(result)).not.toMatch(/vault_private|vcred_qca|canary-value|example\.com/u)
})

test("keeps incomplete listing distinct from an empty Vault and propagates rejected authorization", async () => {
  const empty = qcaConnectionApi(async () => ({ data: [], has_more: false }))
  expect((await readQcaConnections(empty, "idn_owner")).state).toBe("reported")
  const incomplete = qcaConnectionApi(async () => ({ data: [], has_more: true, next_page: "reused" }))
  expect((await readQcaConnections(incomplete, "idn_owner")).state).toBe("failed")
  const unauthorized = qcaConnectionApi(async () => { throw new AgentApiError("qca_credential_required", "Reconnect", 401) })
  await expect(readQcaConnections(unauthorized, "idn_owner")).rejects.toMatchObject({ status: 401 })
})

test("only a trusted Forward request receives credential bytes and only for the selected Identity", async () => {
  const api = qcaConnectionApi(async (path, init) => {
    if (!init) return { data: [scoped], has_more: false }
    expect(path).toBe("/vaults/vault_private/credentials?identity_id=idn_owner")
    expect(init).toEqual({ submission: "same-key", body: {
      auth: { type: "environment_variable", secret_name: "CURSOR_API_KEY", secret_value: "canary-value" },
    } })
    return credential
  })
  const [vault] = await api.connectionVaults("idn_owner")
  await expect(api.createConnectionCredential("idn_owner", vault!, "CURSOR_API_KEY", "canary-value", "same-key")).resolves.toBeUndefined()
  const request = { botId: "qca-" + "a".repeat(32), vault: "0".repeat(32), name: "CURSOR_API_KEY" }
  expect(parsers[CHANNELS.qcaShellAddConnection](request)).toEqual(request)
  const workspace = { region: "cn", identityId: "idn_owner" } as const
  expect(parsers[CHANNELS.qcaShellWorkspaceConnections](workspace)).toEqual(workspace)
  const workspaceAdd = { ...workspace, vault: request.vault, name: request.name }
  expect(parsers[CHANNELS.qcaShellAddConnection](workspaceAdd)).toEqual(workspaceAdd)
  expect(() => parsers[CHANNELS.qcaShellAddConnection]({ ...workspaceAdd, botId: request.botId })).toThrow()
  expect(() => parsers[CHANNELS.qcaShellWorkspaceConnections]({ ...workspace, identityId: "idn_owner/other" })).toThrow()
  expect(() => parsers[CHANNELS.qcaShellAddConnection]({ ...request, secret_value: "not-for-this-window" })).toThrow()
  expect(() => parsers[CHANNELS.qcaShellConnectionHelp]({ botId: "qca-" + "a".repeat(32), destination: "https://example.com" })).toThrow()
})
