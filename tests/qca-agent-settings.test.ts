import { afterEach, expect, test } from "bun:test"
import { qcaApi } from "../src/main/qca.ts"

const before = globalThis.fetch
afterEach(() => { globalThis.fetch = before })

const target = { identityId: "idn_alice", templateId: "tmpl_help" }
const scope = { identity_id: target.identityId, template_id: target.templateId }
const path = "/identities/idn_alice/templates/tmpl_help"
const builtin = "agent_toolset_20260401"
const builtinToolset = { type: builtin, configs: [{ name: "Bash", permission_policy: { type: "always_ask" } }] }
const server = { name: "crm", type: "http", url: "https://private.example/mcp?key=secret", headers: { authorization: "Bearer private" } }
const raw = {
  model: { id: "ultimate", effort: "high", speed: "high" },
  skills: { skill_other: { enabled: true, version: "1" } },
  mcp_servers: { crm: { enabled: true, url: server.url, headers: server.headers } },
  tools: { Bash: { enabled: true, permission_policy: { type: "always_ask" } } },
  environment_variables: { SECRET: { op: "set", value: "private" } },
}

function merge(current: Record<string, unknown>, patch: Record<string, unknown>): Record<string, unknown> {
  const next = { ...current }
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete next[key]
    else if (value && typeof value === "object" && !Array.isArray(value)) {
      const previous = next[key]
      next[key] = merge(previous && typeof previous === "object" && !Array.isArray(previous)
        ? previous as Record<string, unknown> : {}, value as Record<string, unknown>)
    } else next[key] = value
  }
  return next
}

function setup(options: { stored?: Record<string, unknown>; status?: number; absent?: boolean; timeout?: boolean; ignoreWrite?: boolean; denyIdentitySkills?: boolean; denyUpload?: boolean } = {}) {
  const requests: Array<{ url: URL; init: RequestInit | undefined; body: unknown }> = []
  let stored = options.stored ?? raw
  let imported = false
  globalThis.fetch = (async (req: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(req))
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined
    requests.push({ url, init, body })
    const endpoint = url.pathname.replace("/api/v1/forward", "")
    if (endpoint === "/templates/tmpl_help") return Response.json({
      id: "tmpl_help", model: "ultimate", skills: [], mcp_servers: [server], tools: [builtinToolset],
    })
    if (endpoint === path + "/effective") return Response.json({
      ...scope, agent: { model: stored.model ?? "ultimate", skills: [{ type: "custom", skill_id: "skill_other", version: "1" }],
        tools: [builtinToolset], mcp_servers: [server], system: "private system prompt" },
      session: { environment_variables: { SECRET: "private" } },
    })
    if (endpoint === path + "/config") {
      if (init?.method === "POST") {
        if (options.status) return Response.json({ error: { message: "Bearer secret" } }, { status: options.status })
        if (!options.ignoreWrite) stored = merge(stored, body.identity_config)
        if (options.timeout) throw new DOMException("private", "TimeoutError")
      }
      if (options.absent && init?.method !== "POST") return new Response(null, { status: 404 })
      return Response.json({ ...scope, identity_config: stored })
    }
    if (endpoint === "/models") return Response.json({ data: [
      { id: "ultimate", display_name: "Ultimate", efforts: ["high", "max"], default_effort: "high", speed: ["high"], support_disable_reasoning: true },
      { id: "swift", display_name: "Swift", efforts: ["low"], default_effort: "low", speed: ["standard"] },
    ] })
    if (endpoint === "/skills" && init?.method === "POST") {
      expect(url.searchParams.get("identity_id")).toBe("idn_alice")
      expect(new Headers(init.headers).get("idempotency-key")).toBe("flybots-stable-submission")
      expect(new Headers(init.headers).has("content-type")).toBe(false)
      expect(init.body).toBeInstanceOf(FormData)
      const upload = init.body as FormData
      expect(upload.get("type")).toBe("custom")
      const part = upload.get("files") as File
      expect(part.name).toBe("demo/SKILL.md")
      expect(await part.text()).toBe("source bytes")
      const wire = new Request(url.href, init)
      expect(wire.headers.get("content-type")).toMatch(/^multipart\/form-data; boundary=/u)
      expect(await wire.text()).toContain('filename="demo/SKILL.md"')
      if (options.denyUpload) return new Response(null, { status: 403 })
      imported = true
      return Response.json({ id: "skill_uploaded", identity_id: "idn_alice", source: "custom", latest_version: "7" }, { status: 201 })
    }
    if (endpoint === "/skills" && url.searchParams.has("identity_id") && options.denyIdentitySkills) return new Response(null, { status: 403 })
    if (endpoint === "/skills") return Response.json({ data: url.searchParams.has("identity_id") ? [
      ...(imported ? [{ id: "skill_uploaded", identity_id: "idn_alice", display_title: "Imported", source: "custom", latest_version: "7" }] : []),
      { id: "skill_owned", identity_id: "idn_alice", display_title: "Owned", source: "custom", latest_version: "2" },
      { id: "skill_wrong", identity_id: "idn_bob", display_title: "Wrong owner", source: "custom", latest_version: "1" },
    ] : [{ id: "skill_account", identity_id: null, display_title: "Account", source: "qoder", latest_version: "8" }] })
    if (endpoint === "/skills/skill_owned/versions/2" && url.searchParams.get("identity_id") === "idn_alice") {
      return Response.json({ skill_id: "skill_owned", version: "2" })
    }
    if (endpoint === "/skills/skill_owned/versions/1" && url.searchParams.get("identity_id") === "idn_alice") {
      return Response.json({ skill_id: "skill_owned", version: "1" })
    }
    if (endpoint === "/skills/skill_owned/versions/4") return Response.json({ skill_id: "skill_owned", version: "2" })
    return new Response(null, { status: 404 })
  }) as typeof fetch
  return {
    api: qcaApi("https://api.qoder.com.cn", "demo-pat"),
    requests,
    writes: () => requests.filter(request => request.init?.method === "POST"),
  }
}

test("reads the QCA identity/template, implicit WebFetch and only public fields", async () => {
  const { api, requests } = setup()
  const view = await api.agentSettings(target)
  expect(view.model.value).toBe("ultimate")
  expect(view.model.source).toBe("override")
  expect(view.model.effort?.value).toBe("high")
  expect(view.model.options[0]?.efforts?.map(item => item.id)).toEqual(["high", "max", "none"])
  expect(view.skills.items.find(item => item.id === "skill_owned")).toMatchObject({ versions: ["2"], bound: false })
  expect(view.skills.items.some(item => item.id === "skill_wrong")).toBe(false)
  expect(view.mcp.items[0]).toMatchObject({ name: "crm", bound: true })
  expect(view.webFetch.items[0]).toMatchObject({ bound: true })
  expect(JSON.stringify(view)).not.toMatch(/private|authorization|SECRET|demo-pat|https:/u)
  expect(requests.every(request => request.url.origin === "https://api.qoder.com.cn" && request.init?.redirect === "error")).toBe(true)
})

test("a missing stored Identity Config inherits the confirmed effective config", async () => {
  const { api } = setup({ absent: true })
  const view = await api.agentSettings(target)
  expect(view.model.source).toBe("default")
  expect(view.model.canInherit.available).toBe(false)
})

test("model mutations validate the selected model and send an Identity-only patch", async () => {
  const { api, writes } = setup()
  await expect(api.updateAgentSettings(target, { kind: "model", mode: "set", model: "swift", effort: "max" })).rejects.toThrow("reasoning level")
  await expect(api.updateAgentSettings(target, { kind: "model", mode: "set", model: "swift", effort: "low" })).rejects.toThrow("model-specific options")
  expect(writes()).toHaveLength(0)
  await api.updateAgentSettings(target, { kind: "model", mode: "set", model: "ultimate", effort: "max" })
  await api.updateAgentSettings(target, { kind: "model", mode: "inherit" })
  expect(writes().map(request => request.body)).toEqual([
    { identity_config: { model: { id: "ultimate", effort: "max" } } },
    { identity_config: { model: null } },
  ])
  expect(writes().every(request => request.url.pathname.endsWith(path + "/config") && new Headers(request.init?.headers).has("idempotency-key"))).toBe(true)
})

test("Skill binds only a known version in the owning catalog", async () => {
  const { api, writes } = setup()
  await expect(api.updateAgentSettings(target, { kind: "skill", mode: "set", id: "skill_owned", version: "999" })).rejects.toThrow()
  await expect(api.updateAgentSettings(target, { kind: "skill", mode: "set", id: "skill_wrong" })).rejects.toThrow()
  await api.updateAgentSettings(target, { kind: "skill", mode: "set", id: "skill_owned" })
  expect(writes().map(request => request.body)).toEqual([
    { identity_config: { skills: { skill_owned: { type: "custom", enabled: true, version: "2" } } } },
  ])
})

test("Marketplace validates older versions and excludes inaccessible mappings", async () => {
  const { api, writes } = setup()
  const versions = await api.readMarketplaceSkills(target, [
    { id: "skill_owned", version: "1" }, { id: "skill_owned", version: "999" }, { id: "skill_wrong", version: "1" },
  ])
  expect(versions.available).toEqual([{ id: "skill_owned", version: "1" }])
  await expect(api.updateAgentSettings(target, { kind: "skill", mode: "set", id: "skill_owned", version: "4" })).rejects.toThrow("unreadable")
  expect(writes()).toHaveLength(0)
})

test("QCA uploads multipart only to the authorized Identity and reads back the native version", async () => {
  const { api, writes } = setup()
  const files = [{ path: "demo/SKILL.md", bytes: new TextEncoder().encode("source bytes") }]
  await expect(api.createMarketplaceSkill(target, files, "stable-submission")).resolves.toEqual({ id: "skill_uploaded", version: "7" })
  expect(writes()).toHaveLength(1)
  const denied = setup({ denyIdentitySkills: true })
  await expect(denied.api.createMarketplaceSkill(target, files, "stable-submission")).rejects.toMatchObject({ status: 403 })
  expect(denied.writes()).toHaveLength(0)
  const readOnly = setup({ denyUpload: true })
  await expect(readOnly.api.createMarketplaceSkill(target, files, "stable-submission")).rejects.toMatchObject({
    code: "not_granted", message: expect.stringContaining("denied uploads to this Identity"),
  })
  expect(readOnly.writes()).toHaveLength(1)
})

test("MCP and WebFetch edits preserve definitions, credentials and unrelated tools", async () => {
  const { api, writes } = setup()
  await api.updateAgentSettings(target, { kind: "mcp", mode: "off", id: "crm" })
  await api.updateAgentSettings(target, { kind: "mcp", mode: "inherit", id: "crm" })
  await api.updateAgentSettings(target, { kind: "webFetch", mode: "off" })
  expect(writes().map(request => request.body)).toEqual([
    { identity_config: { mcp_servers: { crm: { enabled: false } } } },
    { identity_config: { mcp_servers: { crm: { enabled: null } } } },
    { identity_config: { toolsets: { [builtin]: { tools: { WebFetch: { enabled: false } } } } } },
  ])
})

test("WebFetch editing refuses a stored full-array tool override", async () => {
  const { api, writes } = setup({ stored: { tools: [builtinToolset] } })
  const view = await api.agentSettings(target)
  expect(view.webFetch.action.available).toBe(false)
  await expect(api.updateAgentSettings(target, { kind: "webFetch", mode: "off" })).rejects.toThrow("entire tool list")
  expect(writes()).toHaveLength(0)
})

test("config conflicts are recoverable and upstream errors never reach the settings view", async () => {
  const { api, writes } = setup({ status: 409 })
  await expect(api.updateAgentSettings(target, { kind: "model", mode: "inherit" })).rejects.toThrow("Reload the current settings")
  expect(writes()).toHaveLength(1)
})

test("an uncertain write is read back before any retry", async () => {
  const { api, writes } = setup({ timeout: true })
  const view = await api.updateAgentSettings(target, { kind: "model", mode: "set", model: "ultimate", effort: "max" })
  expect(view.model.effort?.value).toBe("max")
  expect(writes()).toHaveLength(1)
})

test("a successful response does not hide a readback mismatch", async () => {
  const { api, writes } = setup({ ignoreWrite: true })
  await expect(api.updateAgentSettings(target, { kind: "model", mode: "inherit" })).rejects.toThrow("did not report the requested settings")
  expect(writes()).toHaveLength(1)
})
