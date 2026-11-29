import { MarketplaceSkills } from "../agent-settings/MarketplaceSkills.tsx"
import { useCallback, useEffect, useRef, useState } from "react"
import { AgentSettingSelect, AgentSettingsPanel, SettingsCommands, SettingsResources, type SettingsItem, type SettingsSection } from "../agent-settings/AgentSettingsPanel.tsx"
import { validQcaSecretName, type AgentSettingItem, type AgentSettingsMutation, type AgentSettingsSection, type AgentSettingsView, type QcaConnectionHelp, type QcaIdentityConnectionTarget } from "../shared/agent-settings.ts"
import { QcaSettingsError, type QcaGateway } from "./gateway.ts"
import type { SecureOpenOutcome } from "../shared/model.ts"
import type { QcaBot, QcaCatalogView } from "./model.ts"

const INHERIT = ""
const UNREPORTED = "unreported model"
const loading: SettingsSection = { state: "loading", items: [] }
const descriptions = {
  model: "Applies when a new conversation uses this bot’s default. Existing conversations keep their model.",
  webFetch: "Public URL fetching, fetch-service credentials, and browser sign-in have separate scopes.",
}
const modelSource = {
  default: "Inherits the template default.",
  override: "Set for this bot.",
  disabled: "Turned off for this bot.",
  unreported: "The backend did not report the model’s source.",
}
const readError = "Could not read this bot’s settings. Check the Qoder connection and retry."
const workspaceReadError = "Could not read workspace credentials. Check the Qoder connection and retry."
const writeError = "Could not confirm the change. Review the refreshed settings before trying again."

export function QcaAgentSettings({ bot, gateway, secureRevision }: { bot: QcaBot; gateway: QcaGateway; secureRevision: number }) {
  const [open, setOpen] = useState(false)
  return <div className="agent-settings-entry">
    <button type="button" className="qbtn" aria-expanded={open} onClick={() => setOpen(value => !value)}>Agent settings</button>
    {open && <QcaSettingsEditor key={bot.id} bot={bot} gateway={gateway} secureRevision={secureRevision} />}
  </div>
}

export function WorkspaceConnections({ catalog, gateway, secureRevision }: {
  catalog?: QcaCatalogView | undefined
  gateway: QcaGateway
  secureRevision: number
}) {
  const [open, setOpen] = useState(false)
  const [selection, setSelection] = useState("")
  const identities = catalog?.identities ?? []
  const identityId = identities.some(identity => identity.id === selection) ? selection : identities[0]?.id ?? ""

  return <div className="agent-settings">
    <div className="agent-settings-actions"><button type="button" aria-expanded={open} onClick={() => setOpen(value => !value)}>Workspace connections</button></div>
    {open && <section className="agent-settings-section" aria-label="Workspace connections">
      <h3>Workspace connections</h3>
      <p>View and manage credentials held in the selected Qoder Identity’s Vaults in this region. Manage Vault bindings for individual bots in their Agent settings.</p>
      {identities.length > 0 && <AgentSettingSelect label="Identity" field={{
        value: identityId, options: identities.map(identity => ({ value: identity.id, label: identity.name })), onPick: setSelection,
      }} />}
      {gateway.workspaceConnections === undefined
        ? <p>This platform does not expose workspace credentials. Open Flybots on desktop or manage Vaults in Qoder Cloud Agents.</p>
        : catalog === undefined || !identityId
          ? <p>No Identity is available to select. Check this region’s Identities in Qoder Cloud Agents, then refresh the workspace.</p>
          : <IdentityConnections key={JSON.stringify([catalog.region, identityId])} target={{ region: catalog.region, identityId }} gateway={gateway} secureRevision={secureRevision} />}
    </section>}
  </div>
}

function useSettingsResource<View>(read: (() => Promise<View>) | undefined, secureRevision: number, readFailure: string) {
  const [view, setView] = useState<View | null>(null)
  const [viewRevision, setViewRevision] = useState(0)
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [loadingView, setLoadingView] = useState(read !== undefined)
  const active = useRef(false)
  const inFlight = useRef(false)
  const readRequest = useRef(0)
  const refresh = useCallback(async () => {
    if (read === undefined) return false
    const request = ++readRequest.current
    setLoadingView(true)
    try {
      const result = await read()
      if (active.current && request === readRequest.current) {
        setView(result)
        setViewRevision(value => value + 1)
        return true
      }
      return false
    } catch (error) {
      if (active.current && request === readRequest.current) {
        setView(null)
        setNotice(error instanceof QcaSettingsError ? error.message : readFailure)
      }
      return false
    } finally {
      if (active.current && request === readRequest.current) setLoadingView(false)
    }
  }, [read, readFailure])
  useEffect(() => {
    active.current = true
    return () => { active.current = false; readRequest.current += 1 }
  }, [])
  useEffect(() => { void refresh() }, [refresh, secureRevision])

  async function run(work: () => Promise<void>, failure: string, reloadOnError = false) {
    if (inFlight.current) return
    inFlight.current = true
    setBusy(true)
    setNotice(null)
    try { await work() }
    catch (error) {
      if (!active.current) return
      if (reloadOnError && !(await refresh())) return
      if (active.current) setNotice(error instanceof QcaSettingsError ? error.message : failure)
    } finally {
      inFlight.current = false
      if (active.current) setBusy(false)
    }
  }

  function replace(updated: View) {
    if (!active.current) return
    readRequest.current += 1
    setLoadingView(false)
    setView(updated)
    setViewRevision(value => value + 1)
  }

  return { view, viewRevision, notice, setNotice, busy, loadingView, refresh, run, replace }
}

function IdentityConnections({ target: { region, identityId }, gateway, secureRevision }: {
  target: QcaIdentityConnectionTarget
  gateway: QcaGateway
  secureRevision: number
}) {
  const read = useCallback(() => gateway.workspaceConnections!({ region, identityId }), [gateway, region, identityId])
  const { view, viewRevision, notice, setNotice, busy, loadingView, refresh, run } = useSettingsResource(read, secureRevision, workspaceReadError)
  if (view === null) return loadingView
    ? <p role="status">Loading workspace credentials…</p>
    : <>
      <p role="alert">{notice ?? workspaceReadError}</p>
      <SettingsCommands commands={[{ label: "Retry credentials", run: () => { void refresh() } }]} />
    </>

  const scope = { region, identityId }
  const disabled = busy || loadingView
  const connections = connectionSection(view, {
    revision: viewRevision, busy: disabled, run,
    add: gateway.addConnection && ((vault, name) => gateway.addConnection!({ ...scope, vault, name })),
    openHelp: gateway.openConnectionHelp && (destination => gateway.openConnectionHelp!({ ...scope, destination })),
  })
  return <>
    {loadingView && <p role="status">Refreshing workspace credentials…</p>}
    {notice && <p role="alert">{notice}</p>}
    <SettingsResources title="Identity Vaults and credentials" empty="No Vaults or credentials reported for this Identity." section={connections} busy={disabled} />
    <SettingsCommands busy={disabled} commands={[{ label: "Refresh credentials", run: () => { setNotice(null); void refresh() } }]} />
  </>
}

function QcaSettingsEditor({ bot, gateway, secureRevision }: { bot: QcaBot; gateway: QcaGateway; secureRevision: number }) {
  const read = useCallback(() => gateway.agentSettings!(bot.id), [gateway, bot.id])
  const { view, viewRevision, notice, setNotice, busy, loadingView, refresh, run, replace } =
    useSettingsResource(gateway.agentSettings && read, secureRevision, readError)

  function save(change: AgentSettingsMutation) {
    const update = gateway.updateAgentSettings
    if (!update) return
    void run(async () => { replace(await update(bot.id, change)) }, writeError, true)
  }

  const market = gateway.searchMarketplace && gateway.applyMarketplace ? <MarketplaceSkills
    market={{
      search: (query, refresh) => gateway.searchMarketplace!(bot.id, query, refresh),
      apply: (revision, packageId, entryId, enable, importIntoQca) => gateway.applyMarketplace!(bot.id, revision, packageId, entryId, enable, importIntoQca),
    }}
    onChanged={async () => { if (!(await refresh())) throw new Error("Settings refresh failed.") }} /> : undefined

  if (view === null) {
    const unavailable = gateway.agentSettings === undefined
      ? "This platform does not expose Qoder agent settings. Open this bot in Flybots on desktop or manage it in Qoder Cloud Agents."
      : notice ?? readError
    const section: SettingsSection = loadingView ? loading : {
      state: gateway.agentSettings === undefined ? "unreported" : "failed",
      items: [], reason: gateway.agentSettings === undefined ? "Open this bot in Flybots on desktop." : "Settings were not loaded.",
    }
    return <AgentSettingsPanel name={bot.name} backend="Qoder Cloud Agents" modelNote={loadingView ? "Loading this bot’s settings…" : unavailable}
      skills={{ ...section, footer: market }} mcp={section} webFetch={section} connections={section} busy={loadingView}>
      {gateway.agentSettings !== undefined && !loadingView && <SettingsCommands commands={[{ label: "Retry settings", run: () => { void refresh() } }]} />}
    </AgentSettingsPanel>
  }

  const canWrite = gateway.updateAgentSettings !== undefined
  const disabled = busy || loadingView
  const connections = connectionSection(view.connections, {
    revision: viewRevision, busy: disabled, run,
    botBinding: { canWrite, save },
    add: gateway.addConnection && ((vault, name) => gateway.addConnection!({ botId: bot.id, vault, name })),
    openHelp: gateway.openConnectionHelp && (destination => gateway.openConnectionHelp!({ botId: bot.id, destination })),
  })

  const skills = project(view.skills, item => {
    const action = item.action ?? view.skills.action
    return { editor: action.available && canWrite && view.skills.state === "reported"
      ? <SkillEditor key={viewRevision} item={item} busy={disabled} save={save} />
      : !action.available && item.action !== undefined ? <p>{action.reason}</p> : null }
  })
  const mcp = project(view.mcp, item => {
    const action = item.action ?? view.mcp.action
    return action.available && canWrite && view.mcp.state === "reported"
      ? { actions: modeActions("mcp", item, save) }
      : { editor: !action.available && item.action !== undefined ? <p>{action.reason}</p> : null }
  })
  const webFetch: SettingsSection = {
    ...project(view.webFetch),
    note: view.webFetch.items.length === 0 ? descriptions.webFetch : undefined,
    actions: view.webFetch.action.available && canWrite && view.webFetch.state === "reported" ? [
      { label: "Enable WebFetch", run: () => save({ kind: "webFetch", mode: "set" }) },
      { label: "Disable WebFetch", run: () => save({ kind: "webFetch", mode: "off" }) },
      { label: "Use default for WebFetch", run: () => save({ kind: "webFetch", mode: "inherit" }) },
    ] : [],
  }
  return <AgentSettingsPanel name={bot.name} backend="Qoder Cloud Agents" skills={{ ...skills, footer: market }} mcp={mcp} webFetch={webFetch} connections={connections}
    busy={disabled} progress={loadingView ? "Refreshing settings…" : busy ? "Working…" : undefined} message={notice}>
    <ModelEditor key={viewRevision} model={view.model} busy={disabled} canWrite={canWrite} save={save} />
    {!canWrite && <p>This platform reads settings. Open the Bot in Flybots on desktop or manage it in Qoder Cloud Agents to make changes.</p>}
    <SettingsCommands busy={disabled} commands={[{ label: "Refresh settings", run: () => { setNotice(null); void refresh() } }]} />
  </AgentSettingsPanel>
}

function project(section: AgentSettingsSection, itemSettings: (item: AgentSettingItem) => Partial<SettingsItem> = () => ({})): SettingsSection {
  return {
    state: section.state,
    items: section.items.map(item => ({ ...projectItem(item), ...itemSettings(item) })),
    reason: section.reason,
    unavailable: section.action.available ? undefined : section.action.reason,
  }
}

function connectionSection(section: AgentSettingsSection, { revision, busy, botBinding, run, add, openHelp }: {
  revision: number
  busy: boolean
  botBinding?: { canWrite: boolean; save(change: AgentSettingsMutation): void }
  run(work: () => Promise<void>, failure: string): Promise<void>
  add?: ((vault: string, name: string) => Promise<SecureOpenOutcome>) | undefined
  openHelp?: ((destination: QcaConnectionHelp) => Promise<void>) | undefined
}): SettingsSection {
  const vaults = section.vaults ?? []
  const manage = section.state === "reported" && section.action.available && add !== undefined
  const base = project(section)
  const guides: { label: string; destination: QcaConnectionHelp }[] = [
    { label: "Qoder connection guide", destination: "qoder" },
    { label: "Cursor Origin CLI setup", destination: "cursor" },
    { label: "GitHub CLI setup", destination: "github" },
  ]
  return {
    ...base,
    unavailable: section.action.available && add === undefined
      ? "Secure credential entry is unavailable on this platform. Manage the Vault in Qoder Cloud Agents."
      : base.unavailable,
    items: [
      ...vaults.map(vault => ({
        ...projectItem(vault),
        ...(botBinding === undefined && { status: "Identity Vault", detail: undefined }),
        actions: botBinding?.canWrite && vault.action?.available && section.state === "reported" ? modeActions("vault", vault, botBinding.save) : [],
        editor: botBinding !== undefined && vault.action && !vault.action.available ? <p>{vault.action.reason}</p> : null,
      })),
      ...base.items,
    ],
    note: botBinding === undefined
      ? section.state === "reported" && section.items.length === 0 && vaults.length > 0 ? "No credentials configured for this Identity." : undefined
      : vaults.length > 0 ? "After binding a Vault, start a new conversation and ask this bot to verify that the sandbox can access the intended site or repository." : undefined,
    footer: manage && vaults.length > 0 && <ConnectionEditor key={revision} vaults={vaults} busy={busy} add={(vault, name) => {
      void run(async () => {
        const result = await add(vault, name)
        if (result.status === "busy") throw new Error("Credential window busy")
      }, "Could not open secure input. Close any other credential window and try again.")
    }} />,
    actions: openHelp === undefined ? [] : guides.map(({ label, destination }) => ({
      label, run: () => { void run(() => openHelp(destination), "Could not open the link. Open Qoder Cloud Agents in your browser and check its connection settings.") },
    })),
  }
}

function projectItem(item: AgentSettingItem): SettingsItem {
  return {
    id: item.id,
    name: item.name,
    detail: [item.detail, item.version === undefined ? undefined : `Version ${item.version}`].filter(Boolean).join(" · "),
    status: item.state ?? (item.bound === undefined ? undefined : item.bound ? "Bound" : "Available"),
  }
}

function modeActions(kind: "mcp" | "vault", item: AgentSettingItem, save: (change: AgentSettingsMutation) => void) {
  return [
    { label: `${kind === "vault" ? "Bind" : "Enable"} ${item.name}`, run: () => save({ kind, id: item.id, mode: "set" }) },
    { label: `Disable ${item.name}`, run: () => save({ kind, id: item.id, mode: "off" }) },
    { label: `Use default for ${item.name}`, run: () => save({ kind, id: item.id, mode: "inherit" }) },
  ]
}

function ModelEditor({ model, busy, canWrite, save }: {
  model: AgentSettingsView["model"]; busy: boolean; canWrite: boolean; save(change: AgentSettingsMutation): void
}) {
  const modelId = model.source === "default" ? INHERIT : model.value ?? UNREPORTED
  const [choice, setChoice] = useState(modelId)
  const currentEffort = modelId === INHERIT || model.effort?.source === "default"
    ? INHERIT : model.effort?.value ?? INHERIT
  const [effort, setEffort] = useState(currentEffort)
  const selected = model.options.find(row => row.id === choice)
  const efforts = selected?.efforts ?? (choice === modelId ? model.effort?.options : undefined) ?? []
  const effortOptions: { label: string; value: string; disabled?: boolean }[] = [
    { label: "Model default", value: INHERIT },
    ...efforts.map(level => ({ value: level.id, label: level.id === "none" ? "Off" : level.name })),
  ]
  if (choice === modelId && effort !== INHERIT && !efforts.some(option => option.id === effort)) {
    effortOptions.push({ label: `${effort === "none" ? "Off" : effort} (unavailable)`, value: effort, disabled: true })
  }
  const options = [
    { value: INHERIT, label: model.source === "default" && model.value ? `Template default (${model.options.find(row => row.id === model.value)?.name ?? model.value})` : "Template default", disabled: !model.canInherit.available },
    ...(model.canSet.available ? model.options.map(row => ({ value: row.id, label: row.name })) : []),
  ]
  if (!options.some(option => option.value === modelId)) {
    options.push({ value: modelId, label: model.options.find(row => row.id === modelId)?.name ?? model.value ?? "Unreported", disabled: true })
  }
  const mayInherit = choice === INHERIT && model.canInherit.available
  const maySet = selected !== undefined && model.canSet.available
  const canChoose = model.canSet.available || model.canInherit.available
  return <>
    <p>{modelSource[model.source]} {descriptions.model}</p>
    <AgentSettingSelect label="Model" field={{ options, value: choice, busy: busy || !canWrite || !canChoose,
      onPick: value => { setChoice(value); setEffort(value === modelId ? currentEffort : INHERIT) } }} />
    {choice !== INHERIT && (efforts.length > 0 || choice === modelId && model.effort?.value !== undefined)
      ? <AgentSettingSelect label="Thinking effort" field={{
        options: effortOptions,
        value: effort, busy: busy || !canWrite || !maySet || efforts.length === 0 && currentEffort === INHERIT,
        onPick: setEffort,
      }} />
      : <p>{choice === INHERIT ? "Thinking effort follows the template and model defaults." : "Qoder did not report thinking levels for this model."}</p>}
    {choice === modelId && model.effort?.value && <p>Current thinking effort is {model.effort.value === "none" ? "off" : model.effort.value}.</p>}
    {!model.canSet.available && <p>{model.canSet.reason}</p>}
    {!model.canInherit.available && model.canInherit.reason !== (!model.canSet.available ? model.canSet.reason : undefined) && <p>{model.canInherit.reason}</p>}
    {canWrite && <SettingsCommands busy={busy} commands={[{
      label: "Save model settings",
      disabled: !mayInherit && !maySet || choice === modelId && effort === currentEffort,
      run: () => save(choice === INHERIT ? { kind: "model", mode: "inherit" } : {
        kind: "model", mode: "set", model: choice, ...(effort === INHERIT ? {} : { effort }),
      }),
    }]} />}
  </>
}

function SkillEditor({ item, busy, save }: { item: AgentSettingItem; busy: boolean; save(change: AgentSettingsMutation): void }) {
  const [version, setVersion] = useState(item.version ?? "")
  const versions = [...new Set([...(item.versions ?? []), ...(item.version === undefined ? [] : [item.version])])]
  return <>
    {versions.length > 0 && <AgentSettingSelect label={`${item.name} version`} field={{
      value: version, options: [{ value: "", label: "Latest listed version" }, ...versions.map(value => ({ value, label: value }))], onPick: setVersion, busy,
    }} />}
    <SettingsCommands busy={busy} commands={[
      { label: `Enable ${item.name}`, run: () => save({ kind: "skill", id: item.id, mode: "set", ...(version === "" ? {} : { version }) }) },
      { label: `Disable ${item.name}`, run: () => save({ kind: "skill", id: item.id, mode: "off" }) },
      { label: `Use default for ${item.name}`, run: () => save({ kind: "skill", id: item.id, mode: "inherit" }) },
    ]} />
  </>
}

function ConnectionEditor({ vaults, busy, add }: {
  vaults: NonNullable<AgentSettingsSection["vaults"]>; busy: boolean; add(vault: string, name: string): void
}) {
  const [vault, setVault] = useState(vaults[0]?.id ?? "")
  const [name, setName] = useState("")
  return <form className="agent-settings-section" onSubmit={event => {
    event.preventDefault()
    if (!busy && vaults.some(option => option.id === vault) && validQcaSecretName(name)) add(vault, name)
  }}>
    <strong>Add an environment credential</strong>
    <p>Use this for a tool that reads authentication from an environment variable. For account sign-in, follow the tool’s setup guide. In a new Qoder conversation, ask the bot to check Cursor Origin with <code>origin auth status</code> or GitHub with <code>gh auth status</code>.</p>
    <AgentSettingSelect label="Vault" field={{ value: vault, options: vaults.map(row => ({ value: row.id, label: row.name })), busy, onPick: setVault }} />
    <label className="agent-settings-field">
      <span>Environment variable name</span>
      <input value={name} onChange={event => setName(event.target.value)} maxLength={128} pattern="[A-Za-z_][A-Za-z0-9_]{0,127}" placeholder="GH_TOKEN" required disabled={busy} />
    </label>
    <button type="submit" disabled={busy || !validQcaSecretName(name)}>Enter value in secure window</button>
  </form>
}
