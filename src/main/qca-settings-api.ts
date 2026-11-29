import { randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"
import { AgentApiError } from "../../vendor/voxloom-agent-client/src/index.ts"
import {
  QCA_SETTINGS_EFFORT_ID, QCA_SETTINGS_MCP_ID as mcpName, QCA_SETTINGS_MODEL_ID as modelId,
  QCA_SETTINGS_SKILL_ID as skillId, QCA_SETTINGS_SKILL_VERSION as versionId,
} from "../shared/agent-settings.ts"
import type {
  AgentModelOption, AgentSessionModelOverride, AgentSettingItem, AgentSettingsAction,
  AgentSettingsMutation, AgentSettingsSection, AgentSettingsView,
} from "../shared/agent-settings.ts"

type Row = Record<string, unknown>
type Request = (path: string, init?: { body?: unknown; submission: string }) => Promise<Row>
type Target = { identityId: string; templateId: string }
type Snapshot = { template: Row; raw: Row; effective: Row; session: Row | undefined }
type Skill = { id: string; name: string; type: "custom" | "qoder"; latest?: string; identity: boolean }

const available = { available: true } as const
const blocked = (reason: string): AgentSettingsAction => ({ available: false, reason })
const archivedReason = "This Qoder template is archived. Choose an active Bot in Qoder."
const invalid = (message: string) => new AgentApiError("invalid_request", message, 0)
const unreadable = () => invalid("Qoder returned unreadable settings. Reload and check this Bot in Qoder.")
const row = (value: unknown): Row | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as Row : undefined
const rows = (value: unknown): Row[] => Array.isArray(value) ? value.map(row).filter(item => item !== undefined) : []
const own = (map: Row | undefined, key: string): unknown => map && Object.hasOwn(map, key) ? map[key] : undefined
const vaultIdPattern = /^vault_[\w-]{1,128}$/u
const builtin = "agent_toolset_20260401"
const safeId = (value: unknown, pattern: RegExp): value is string => typeof value === "string" && pattern.test(value)
const safeMcpName = (value: unknown): value is string =>
  safeId(value, mcpName) && !["__proto__", "constructor", "prototype"].includes(value)

function targetPath(target: Target) {
  if (!safeId(target.identityId, /^idn_[\w-]{1,128}$/u) || !safeId(target.templateId, /^tmpl_[\w-]{1,128}$/u)) {
    throw invalid("Choose a Qoder Bot with a valid identity and template.")
  }
  return "/identities/" + target.identityId + "/templates/" + target.templateId
}

function displayName(value: unknown, fallback: string): string {
  if (typeof value !== "string") return fallback
  const name = value.trim()
  return name && !/[:/@?=\x00-\x1f\x7f]/u.test(name) ? name.slice(0, 160) : fallback
}

function section(state: AgentSettingsSection["state"], items: AgentSettingItem[], action: AgentSettingsAction): AgentSettingsSection {
  return { state, items, action, ...(!action.available && { reason: action.reason }) }
}

function modelSpec(input: unknown): Row {
  return typeof input === "string" ? { id: input } : row(input) ?? {}
}

function modelOptions(catalog: Row[]): AgentModelOption[] {
  return catalog.flatMap(item => {
    if (!safeId(item.id, modelId) || item.is_enabled === false) return []
    const levels = new Set(Array.isArray(item.efforts)
      ? item.efforts.filter((value): value is string => safeId(value, QCA_SETTINGS_EFFORT_ID)) : [])
    if (item.support_disable_reasoning === true) levels.add("none")
    if (item.support_disable_reasoning === false) levels.delete("none")
    return [{
      id: item.id, name: displayName(item.display_name, item.id),
      efforts: [...levels].map(id => ({ id, name: id })),
    }]
  })
}

function chooseModel(catalog: Row[], input: AgentSessionModelOverride) {
  const option = modelOptions(catalog).find(item => item.id === input.model)
  if (!option) throw invalid("Qoder no longer offers that model. Reload and select an available model.")
  if (input.effort !== undefined && !option.efforts?.some(item => item.id === input.effort)) {
    throw invalid("That reasoning level is unavailable for the selected Qoder model. Choose one of its supported levels.")
  }
  return { id: option.id, ...(input.effort !== undefined && { effort: input.effort }) }
}

function webFetchState(snapshot: Snapshot) {
  const toolsets = rows(snapshot.effective.tools).filter(item => item.type === builtin)
  const configured = toolsets.length === 1 ? toolsets[0] : undefined
  const matches = rows(configured?.configs).filter(item => item.name === "WebFetch")
  const denied = Array.isArray(configured?.disallowed_tools) && configured.disallowed_tools.includes("WebFetch")
    || Array.isArray(configured?.enabled_tools) && configured.enabled_tools.length > 0 && !configured.enabled_tools.includes("WebFetch")
    || row(matches[0]?.permission_policy)?.type === "always_deny"
  const enabled = !Array.isArray(snapshot.effective.tools) || toolsets.length > 1 ? undefined
    : !configured ? false
    : denied ? false
    : matches.length > 1 ? undefined
    : matches[0]?.enabled !== false
  const { direct, nested } = webFetchOverrides(snapshot)
  const source = direct?.enabled !== undefined || nested?.enabled !== undefined
    ? "Identity override" : matches.length === 0 && enabled ? "Built-in default" : "Template"
  const action = Array.isArray(snapshot.raw.tools)
    ? blocked("This Identity replaces its entire tool list. Manage WebFetch in Qoder to preserve the other tools and limits.")
    : !configured || enabled === undefined
      ? blocked("Qoder does not report one active built-in toolset. Configure WebFetch in Qoder and reload.")
      : available
  const state = enabled ? "Enabled · " + source : denied ? "Unavailable · tool policy"
    : configured ? "Disabled · " + source : "Unavailable · built-in toolset absent"
  return { enabled, action, denied, state }
}

function webFetchOverrides(snapshot: Snapshot) {
  const direct = row(own(row(snapshot.raw.tools), "WebFetch"))
  const builtinOverride = row(own(row(snapshot.raw.toolsets), builtin))
  const nested = row(own(row(builtinOverride?.tools), "WebFetch"))
  return { direct, nested }
}

function webFetchPatch(snapshot: Snapshot, mode: "set" | "off" | "inherit"): Row {
  const { action, denied } = webFetchState(snapshot)
  if (!action.available) throw invalid(action.reason)
  if (mode === "set" && denied) throw invalid("An existing tool allowlist or policy excludes WebFetch. Adjust that policy in Qoder, then reload.")
  const { direct, nested } = webFetchOverrides(snapshot)
  const nestedPatch = (value: Row | null) => ({
    toolsets: { [builtin]: { tools: { WebFetch: value } } },
  })
  if (mode !== "inherit") {
    const value = { enabled: mode === "set" }
    return direct ? { tools: { WebFetch: value } } : nestedPatch(value)
  }
  // An empty per-tool override implicitly enables it. Remove the key when
  // possible and preserve any independently configured permission policy.
  const clear = (current: Row): Row | null => Object.keys(current).some(key => key !== "enabled") ? { enabled: null } : null
  return {
    ...(direct?.enabled !== undefined && { tools: { WebFetch: clear(direct) } }),
    ...(nested?.enabled !== undefined && nestedPatch(clear(nested))),
  }
}

function mcpItems(snapshot: Snapshot): AgentSettingItem[] {
  const inherited = rows(snapshot.template.mcp_servers)
  const effective = rows(snapshot.effective.mcp_servers)
  const toolsets = rows(snapshot.effective.tools)
  const local = row(snapshot.raw.mcp_servers)
  const names = new Set([...inherited.map(item => item.name), ...effective.map(item => item.name), ...Object.keys(local ?? {})])
  return [...names].flatMap(name => {
    if (!safeMcpName(name)) return []
    const bound = effective.some(item => item.name === name)
    const state = bound ? own(local, name) === undefined ? "Template" : "Identity override"
      : row(own(local, name))?.enabled === false ? "Disabled" : "Unbound"
    const toolset = toolsets.some(tool => tool.type === "mcp_toolset" && tool.mcp_server_name === name)
    const tools = toolset ? "An MCP toolset is configured." : "Qoder did not report an active MCP toolset."
    return [{
      id: name, name, state, bound,
      detail: bound
        ? tools + " Credential status and runtime access remain unverified."
        : "Server is outside this Bot’s effective configuration.",
      action: mcpAction(snapshot, name),
    }]
  })
}

function mcpAction(snapshot: Snapshot, name: string): AgentSettingsAction {
  const declared = rows(snapshot.template.mcp_servers).some(item => item.name === name)
    || typeof row(own(row(snapshot.raw.mcp_servers), name))?.url === "string"
  if (!declared) return blocked("Qoder did not report a reusable server definition. Manage this service in Qoder.")
  const tools = snapshot.raw.tools
  if (Array.isArray(tools) && rows(tools).some(item => item.type === "mcp_toolset" && item.mcp_server_name === name)) {
    return blocked("This Identity replaces its MCP tool list. Manage this service in Qoder to preserve its tool policies.")
  }
  return available
}

function mcpPatch(snapshot: Snapshot, name: string, mode: "set" | "off" | "inherit"): Row {
  if (!mcpItems(snapshot).some(item => item.id === name)) throw invalid("Reload and select a known Qoder MCP server.")
  const action = mcpAction(snapshot, name)
  if (!action.available) throw invalid(action.reason)
  const current = row(own(row(snapshot.raw.mcp_servers), name))
  const value = mode === "inherit"
    ? Object.keys(current ?? {}).some(key => key !== "enabled") ? { enabled: null } : null
    : { enabled: mode === "set" }
  const toolsets = row(snapshot.raw.toolsets)
  const knownToolsets = Object.entries(toolsets ?? {}).filter(([key, value]) => {
    const config = row(value)
    return (config?.type === "mcp_toolset" || config?.type === undefined) && (config?.mcp_server_name ?? key) === name && safeMcpName(key)
  })
  if (knownToolsets.length === 0 && rows(snapshot.template.tools).some(tool => tool.type === "mcp_toolset" && tool.mcp_server_name === name)) {
    if (own(toolsets, name) !== undefined) throw invalid("This MCP server has an ambiguous toolset binding. Review it in Qoder before editing.")
    knownToolsets.push([name, undefined])
  }
  const toolsetPatch = Object.fromEntries(knownToolsets.flatMap<[string, Row]>(([key, current]) => {
    if (mode === "inherit") return row(current)?.enabled === undefined ? [] : [[key, { enabled: null }]]
    const enabled = mode === "set"
    return [[key, current === undefined ? { type: "mcp_toolset", mcp_server_name: name, enabled } : { enabled }]]
  }))
  return {
    mcp_servers: { [name]: value },
    ...(Object.keys(toolsetPatch).length > 0 && { toolsets: toolsetPatch }),
  }
}

function preservedModelTuning(snapshot: Snapshot, next: string, catalog: Row[]): void {
  const previous = modelSpec(snapshot.raw.model)
  if (previous.id === next) return
  const offered = catalog.find(item => item.id === next)
  const speed = previous.speed
  const window = previous.context_window
  if (Object.keys(previous).some(key => !["id", "effort", "speed", "context_window"].includes(key)) ||
      (speed !== undefined && (!Array.isArray(offered?.speed) || !offered.speed.includes(speed))) ||
      (window !== undefined && (!Array.isArray(offered?.available_context_windows) || !offered.available_context_windows.includes(window)))) {
    throw invalid("This Identity pins model-specific options the new model may not support. Review those options in Qoder before changing models.")
  }
}

function matchesPatch(current: Row, patch: Row): boolean {
  return Object.entries(patch).every(([key, expected]) => {
    const value = own(current, key)
    const fields = row(expected)
    if (expected === null) return value == null
    if (fields) return matchesPatch(row(value) ?? {}, fields)
    return isDeepStrictEqual(value, expected)
  })
}

export function forwardAgentSettings(request: Request) {
  async function snapshot(target: Target): Promise<Snapshot> {
    const path = targetPath(target)
    const template = await request("/templates/" + target.templateId)
    const compiled = await request(path + "/effective")
    const effective = row(compiled.agent)
    const session = row(compiled.session)
    if (!effective || template.id !== target.templateId || compiled.identity_id !== target.identityId || compiled.template_id !== target.templateId) {
      throw unreadable()
    }
    let stored: Row
    try {
      stored = await request(path + "/config")
    } catch (error) {
      if (error instanceof AgentApiError && error.status === 404) return { template, raw: {}, effective, session }
      throw error
    }
    const raw = row(stored.identity_config)
    if (!raw || stored.identity_id !== target.identityId || stored.template_id !== target.templateId) throw unreadable()
    return { template, raw, effective, session }
  }

  async function models(): Promise<Row[]> {
    const response = await request("/models")
    if (!Array.isArray(response.data)) throw unreadable()
    return rows(response.data)
  }

  const sessionModels = async () => modelOptions(await models())

  async function validateModelChoice(input: AgentSessionModelOverride) {
    return chooseModel(await models(), input)
  }

  async function skills(target: Target): Promise<Skill[]> {
    const choices: Skill[] = []
    for (const identity of [false, true]) {
      const seen = new Set<string>()
      let page: string | undefined
      for (let count = 0; count < 10; count++) {
        const query = new URLSearchParams({ limit: "100" })
        if (identity) query.set("identity_id", target.identityId)
        if (page) query.set("page", page)
        const response = await request("/skills?" + query)
        if (!Array.isArray(response.data)) throw unreadable()
        for (const item of rows(response.data)) {
          if (!safeId(item.id, skillId) || (item.source !== "custom" && item.source !== "qoder")) continue
          if (identity ? item.identity_id !== target.identityId : item.identity_id != null) continue
          choices.push({
            id: item.id, name: displayName(item.display_title, item.id),
            type: item.source, identity,
            ...(safeId(item.latest_version, versionId) && { latest: item.latest_version }),
          })
        }
        if (response.has_more !== true) break
        if (typeof response.next_page !== "string" || !response.next_page || response.next_page.length > 2048 || seen.has(response.next_page) || count === 9) {
          throw invalid("Qoder returned an incomplete skill catalog. Reload or manage Skills in Qoder.")
        }
        page = response.next_page
        seen.add(page)
      }
    }
    return choices
  }

  async function verifySkillVersion(target: Target, skill: Skill, version: string) {
    if (!safeId(version, versionId)) throw invalid("Choose a valid Skill version from Qoder.")
    const query = skill.identity ? "?identity_id=" + target.identityId : ""
    const found = await request("/skills/" + skill.id + "/versions/" + version + query)
    if (found.skill_id !== skill.id || found.version !== version) throw unreadable()
  }

  async function readMarketplaceSkills(target: Target, wanted: readonly { id: string; version: string }[]) {
    const state = await snapshot(target)
    if (!Array.isArray(state.effective.skills)) {
      return { skills: section("unreported", [], blocked("Qoder did not report Skill bindings. Check the Bot in Qoder and reload.")), available: [] }
    }
    const choices = await skills(target)
    const verified: { id: string; version: string }[] = []
    for (const pair of wanted) {
      if (verified.some(item => item.id === pair.id && item.version === pair.version)) continue
      const choice = choices.find(item => item.id === pair.id)
      if (!choice) continue
      if (choice.latest !== pair.version) {
        try { await verifySkillVersion(target, choice, pair.version) }
        catch (error) {
          if (error instanceof AgentApiError && (error.status === 404 || error.status === 403)) continue
          throw error
        }
      }
      verified.push(pair)
    }
    const action = state.template.status === "archived" ? blocked(archivedReason) : available
    return { skills: section("reported", skillItems(state, choices), action), available: verified }
  }

  function skillItems(state: Snapshot, choices: Skill[]): AgentSettingItem[] {
    const local = row(state.raw.skills)
    const current = new Map(rows(state.effective.skills).map(item => [item.skill_id, item]))
    const baseline = new Set(rows(state.template.skills).map(item => item.skill_id))
    const choicesById = new Map(choices.map(item => [item.id, item]))
    const ids = new Set([...current.keys(), ...baseline, ...Object.keys(local ?? {}), ...choicesById.keys()])
    return [...ids].flatMap(id => {
      if (!safeId(id, skillId)) return []
      const choice = choicesById.get(id)
      const override = row(own(local, id))
      const active = current.get(id)
      const version = active?.version ?? override?.version
      return [{
        id, name: choice?.name ?? id, bound: !!active,
        state: active ? override ? "Identity override" : "Template" : override?.enabled === false ? "Disabled" : "Unbound",
        ...(safeId(version, versionId) && { version }),
        versions: [...new Set([version, choice?.latest].filter((value): value is string => safeId(value, versionId)))],
        action: choice || active || baseline.has(id) || override ? available : blocked("Review this Skill in Qoder."),
      }]
    })
  }

  async function projectSettings(target: Target, state: Snapshot): Promise<AgentSettingsView> {
    let catalog: Row[] = []
    let modelAction: AgentSettingsAction = available
    let skillState: AgentSettingsSection
    try {
      catalog = await models()
    } catch (error) {
      if (error instanceof AgentApiError && error.status === 401) throw error
      modelAction = blocked("The model catalog could not be read. Check access in Qoder and reload.")
    }
    try {
      skillState = Array.isArray(state.effective.skills)
        ? section("reported", skillItems(state, await skills(target)), available)
        : section("unreported", [], blocked("Qoder did not report Skill bindings. Check the Bot in Qoder and reload."))
    } catch (error) {
      if (error instanceof AgentApiError && error.status === 401) throw error
      skillState = section("failed", skillItems(state, []), blocked("The Skill catalog could not be read. Check access in Qoder and reload."))
    }
    const options = modelOptions(catalog)
    if (options.length === 0 && modelAction.available) modelAction = blocked("Qoder reports no available models. Check this account’s model access and reload.")
    const model = modelSpec(state.effective.model)
    const selected = safeId(model.id, modelId) ? model.id : undefined
    const selectedOptions = options.find(option => option.id === selected)?.efforts ?? []
    const configuredEffort = model.effort
    const defaultEffort = catalog.find(item => item.id === selected)?.default_effort
    const effort = safeId(configuredEffort, QCA_SETTINGS_EFFORT_ID) ? configuredEffort
      : typeof defaultEffort === "string" && selectedOptions.some(option => option.id === defaultEffort) ? defaultEffort : undefined
    const fetch = webFetchState(state)
    const mcpReported = Array.isArray(state.effective.mcp_servers)
    const archived = state.template.status === "archived" ? blocked(archivedReason) : undefined
    return {
      model: {
        ...(selected && { value: selected }), source: selected ? state.raw.model != null ? "override" : "default" : "unreported",
        options, canSet: archived ?? modelAction,
        canInherit: archived ?? (state.raw.model != null ? available : blocked("This Bot already uses the Qoder template model.")),
        ...(selected && {
          effort: {
            ...(effort && { value: effort }), options: selectedOptions,
            source: effort === undefined ? "unreported" : effort === "none" ? "disabled" : row(state.raw.model)?.effort != null ? "override" : "default",
            canSet: archived ?? (selectedOptions.length > 0 ? available : blocked("Qoder does not report adjustable reasoning levels for this model.")),
          },
        }),
      },
      skills: archived ? section(skillState.state, skillState.items, archived) : skillState,
      mcp: mcpReported ? section("reported", mcpItems(state), archived ?? available)
        : section("unreported", [], blocked("Qoder did not report MCP bindings. Check the Bot in Qoder and reload.")),
      webFetch: section(fetch.enabled === undefined ? "unreported" : "reported", fetch.enabled === undefined ? [] : [{
        id: "WebFetch", name: "WebFetch", bound: fetch.enabled,
        state: fetch.state,
        detail: "Fetches public pages. Website browser logins and provider credentials are managed separately.",
      }], archived ?? fetch.action),
      connections: section("unreported", [], blocked("Manage this Identity’s connections in the Qoder workspace.")),
    }
  }

  async function settingsPatch(target: Target, state: Snapshot, mutation: AgentSettingsMutation): Promise<Row> {
    switch (mutation.kind) {
      case "model": {
        if (mutation.mode === "inherit") return { model: null }
        const catalog = await models()
        const next = chooseModel(catalog, mutation)
        preservedModelTuning(state, next.id, catalog)
        return { model: { ...next, ...(next.effort === undefined && row(state.raw.model)?.effort != null && { effort: null }) } }
      }
      case "skill": {
        if (!safeId(mutation.id, skillId) || !Array.isArray(state.effective.skills)) throw invalid("Reload the Bot’s Skill bindings in Qoder before editing them.")
        const choices = mutation.mode === "set" ? await skills(target) : []
        const skill = choices.find(item => item.id === mutation.id)
        if (!skillItems(state, choices).some(item => item.id === mutation.id)) throw invalid("Reload and select a Skill available to this Qoder Identity.")
        if (mutation.mode !== "set") {
          return { skills: { [mutation.id]: mutation.mode === "inherit" ? null : { enabled: false } } }
        }
        if (!skill) throw invalid("This Skill is missing from the accessible Qoder catalog. Check its ownership or version in Qoder.")
        const version = mutation.version ?? skill.latest
        if (version !== undefined) await verifySkillVersion(target, skill, version)
        return { skills: { [skill.id]: { type: skill.type, enabled: true, ...(version === undefined ? {} : { version }) } } }
      }
      case "mcp":
        if (!Array.isArray(state.effective.mcp_servers)) throw invalid("Reload this Bot’s MCP bindings in Qoder before editing them.")
        return mcpPatch(state, mutation.id, mutation.mode)
      case "webFetch":
        return webFetchPatch(state, mutation.mode)
      default:
        throw invalid("Choose a settings change supported by this Qoder adapter.")
    }
  }

  async function writePatch(target: Target, before: Snapshot, patch: Row): Promise<Snapshot> {
    if (Object.keys(patch).length === 0) return before
    let failure: AgentApiError | undefined
    // Upsert recursively merges submitted keys. Forward exposes no conditional
    // update on this resource, so never replace a whole tool array.
    try {
      const saved = await request(targetPath(target) + "/config", {
        submission: randomUUID(), body: { identity_config: patch },
      })
      if (saved.identity_id !== target.identityId || saved.template_id !== target.templateId) throw unreadable()
    } catch (error) {
      if (!(error instanceof AgentApiError) || error.status !== 0 || error.code !== "unavailable") throw error
      failure = error
    }
    // Read back the requested fields after either a successful or uncertain
    // write. A dropped response never causes a second submission.
    const after = await snapshot(target).catch(error => {
      if (error instanceof AgentApiError && error.status === 401) throw error
      throw failure ?? error
    })
    if (!matchesPatch(after.raw, patch)) {
      throw failure ?? new AgentApiError("conflict", "Qoder did not report the requested settings after saving. Reload and review before trying again.", 409)
    }
    return after
  }

  async function update(target: Target, mutation: AgentSettingsMutation): Promise<Snapshot> {
    const state = await snapshot(target)
    if (state.template.status === "archived") throw invalid(archivedReason)
    return writePatch(target, state, await settingsPatch(target, state, mutation))
  }

  function vaultBindings(state: Snapshot) {
    const vaults = state.session?.vault_ids
    const raw = row(state.raw.vaults) ?? {}
    const overrideIds = Object.keys(raw).filter(id => safeId(id, vaultIdPattern))
    return {
      reported: Array.isArray(vaults),
      boundIds: Array.isArray(vaults) ? vaults.filter((id): id is string => safeId(id, vaultIdPattern)) : [],
      overrideIds,
      excludedIds: overrideIds.filter(id => row(own(raw, id))?.enabled === false),
    }
  }

  async function updateVaultBinding(target: Target, id: string, mode: "set" | "off" | "inherit"): Promise<void> {
    if (!safeId(id, vaultIdPattern)) throw invalid("Select a known Qoder Vault.")
    const state = await snapshot(target)
    if (state.template.status === "archived") throw invalid(archivedReason)
    await writePatch(target, state, { vaults: { [id]: mode === "inherit" ? null : { enabled: mode === "set" } } })
  }

  async function settingsWithVaults(target: Target, state: Snapshot) {
    return { view: await projectSettings(target, state), vaults: vaultBindings(state) }
  }

  return {
    agentSettings: async (target: Target) => projectSettings(target, await snapshot(target)),
    updateAgentSettings: async (target: Target, mutation: AgentSettingsMutation) => projectSettings(target, await update(target, mutation)),
    agentSettingsWithVaults: async (target: Target) => settingsWithVaults(target, await snapshot(target)),
    updateAgentSettingsWithVaults: async (target: Target, mutation: AgentSettingsMutation) => settingsWithVaults(target, await update(target, mutation)),
    vaultBindingState: async (target: Target) => vaultBindings(await snapshot(target)),
    sessionModels, validateModelChoice, updateVaultBinding, readMarketplaceSkills,
  }
}
