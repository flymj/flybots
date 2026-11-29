import { AgentApiError, supportsMarketplaceSkills, type MarketplaceSkillSearch } from "../../vendor/voxloom-agent-client/src/index.ts"
import { loadCatalog, searchCatalogEntries } from "../../vendor/vivarium-marketplace/marketplace.mjs"
import { QCA_SETTINGS_SKILL_ID, QCA_SETTINGS_SKILL_VERSION } from "../shared/agent-settings.ts"
import type { MarketplaceApplyView, MarketplaceEntryView, MarketplaceSearchInput, MarketplaceSearchView, MarketplaceSelection } from "../shared/marketplace.ts"
import type { BackendRegistry } from "./backends.ts"
import type { QcaShellService } from "./qca-shell.ts"

export const DEFAULT_VIVARIUM_SOURCE = "git@code.alibaba-inc.com:luoti.mj/vivarium.git"
const unavailable = "This QCA instance does not provide this version. Use Qoder Forward’s Create a Skill API to import it, then configure a Vivarium mapping for this Bot."
const targetUnavailable = "Could not confirm marketplace status for this Agent. Check its connection and refresh."
const catalogUnavailable = "Could not load Vivarium. Check the configured Git source or local mirror and try Refresh marketplace."
type Snapshot = Awaited<ReturnType<typeof loadCatalog>>
type Settings = Pick<QcaShellService, "readMarketplaceSkills" | "updateAgentSettings">

function failure(code: string, message: string) {
  return new AgentApiError(code, message, 0)
}

interface Mapping {
  qcaBotId: string
  packageId: string
  entryId: string
  version: string
  skillId: string
  skillVersion: string
}

export function qcaMarketplaceMappings(json: string | undefined): Mapping[] {
  if (!json) return []
  try {
    const rows: unknown = JSON.parse(json)
    if (!Array.isArray(rows)) return []
    return rows.slice(0, 1000).filter((row): row is Mapping => row !== null && typeof row === "object"
      && typeof row.qcaBotId === "string" && /^qca-[0-9a-f]{32}$/u.test(row.qcaBotId)
      && typeof row.packageId === "string" && typeof row.entryId === "string" && typeof row.version === "string"
      && typeof row.skillId === "string" && QCA_SETTINGS_SKILL_ID.test(row.skillId)
      && typeof row.skillVersion === "string" && QCA_SETTINGS_SKILL_VERSION.test(row.skillVersion))
  } catch {
    return []
  }
}

function mappingFor(mappings: readonly Mapping[], qcaBotId: string, entry: MarketplaceEntryView) {
  const matches = mappings.filter(mapping => mapping.qcaBotId === qcaBotId && mapping.packageId === entry.packageId
    && mapping.entryId === entry.entryId && mapping.version === entry.version)
  return matches.length === 1 ? matches[0] : undefined
}

export class VivariumMarketplace {
  readonly #source: string
  readonly #mappings: Mapping[]
  #snapshot: Snapshot | undefined
  #loading: { result: Promise<Snapshot>; refresh: boolean } | undefined
  #syncWarning: string | undefined
  #readAt: string | undefined

  constructor(readonly cacheDir: string, env: Readonly<Record<string, string | undefined>>, readonly registry: BackendRegistry, readonly qca: Settings) {
    this.#source = env.FLYBOTS_VIVARIUM_SOURCE || DEFAULT_VIVARIUM_SOURCE
    this.#mappings = qcaMarketplaceMappings(env.FLYBOTS_VIVARIUM_QCA_MAPPINGS)
  }

  async #load(refresh = false): Promise<Snapshot> {
    if (this.#loading) {
      if (!refresh || this.#loading.refresh) return this.#loading.result
      await this.#loading.result.catch(() => undefined)
      return this.#load(true)
    }
    if (this.#snapshot && !refresh) return this.#snapshot
    const loading = loadCatalog(this.#source, { cacheDir: this.cacheDir, refresh })
    this.#loading = { result: loading, refresh }
    try {
      const snapshot = await loading
      this.#snapshot = snapshot
      if (refresh || this.#readAt === undefined) this.#readAt = new Date().toISOString()
      return snapshot
    } finally {
      this.#loading = undefined
    }
  }

  async search({ target, query, refresh }: MarketplaceSearchInput): Promise<MarketplaceSearchView> {
    let snapshot: Snapshot
    try {
      snapshot = await this.#load(refresh)
      if (refresh) this.#syncWarning = undefined
    } catch {
      try { snapshot = this.#snapshot ?? await this.#load() }
      catch { throw failure("unavailable", catalogUnavailable) }
      this.#syncWarning = "Vivarium refresh failed. Showing the last synchronized catalog."
    }
    const { revision, catalog } = snapshot
    const entries = searchCatalogEntries(catalog, query).flatMap(({ pkg, entry }): MarketplaceEntryView[] =>
      entry.kind === "skill" && pkg.version !== null ? [{
        packageId: pkg.packageId, entryId: entry.entryId, kind: pkg.kind, version: pkg.version,
        description: entry.description, components: pkg.components,
        ...(pkg.source?.revision && { upstreamRevision: pkg.source.revision }),
        ...(pkg.entries.length > 1 && { packageEntries: pkg.entries.filter(item => item.kind === "skill").map(item => item.entryId) }),
      }] : [],
    ).slice(0, 30)

    let targetWarning: string | undefined
    if ("qcaBotId" in target) {
      const mapped = entries.map(entry => ({ entry, mapping: mappingFor(this.#mappings, target.qcaBotId, entry) }))
      const wanted = mapped.flatMap(({ mapping }) => mapping ? [{ id: mapping.skillId, version: mapping.skillVersion }] : [])
      let view: Awaited<ReturnType<Settings["readMarketplaceSkills"]>> | undefined
      if (wanted.length) {
        try { view = await this.qca.readMarketplaceSkills(target.qcaBotId, wanted) } catch { targetWarning = targetUnavailable }
      }
      for (const { entry, mapping } of mapped) {
        if (!mapping) {
          entry.reason = unavailable
          continue
        }
        if (!view || view.skills.state !== "reported") {
          entry.reason = targetUnavailable
          continue
        }
        const item = view.skills.items.find(item => item.id === mapping.skillId)
        if (!view.available.some(candidate => candidate.id === mapping.skillId && candidate.version === mapping.skillVersion)) {
          entry.installed = false
          entry.reason = unavailable
          continue
        }
        entry.installed = true
        entry.installedVersion = mapping.skillVersion
        entry.enabled = item?.bound === true && item.version === mapping.skillVersion
        if (!view.skills.action.available) entry.reason = view.skills.action.reason
        else if (!entry.enabled && item?.action?.available !== false) entry.action = item?.bound ? "Switch Agent skill version" : "Enable for this Agent"
      }
    } else if (entries.length && this.registry.get(target.botId)?.kind === "voxloom") {
      let remote: MarketplaceSkillSearch | undefined
      try {
        remote = await this.registry.call(target.botId, async backend => {
          if (!backend.searchMarketplaceSkills || !supportsMarketplaceSkills(await backend.meta())) return undefined
          return backend.searchMarketplaceSkills({ ref: target.ref, query, ...(refresh !== undefined && { refresh }) })
        })
      } catch {
        targetWarning = targetUnavailable
      }
      if (remote?.stale) targetWarning = "This VoxLoom target could not refresh Vivarium. Its catalog may be stale."
      const states = new Map(remote?.packages.map(pkg => [pkg.packageId, pkg]))
      for (const entry of entries) {
        const state = states.get(entry.packageId)
        if (remote?.revision !== revision || !state || state.version !== entry.version) {
          entry.reason = targetWarning ?? (remote ? "This VoxLoom target has a different Vivarium revision. Refresh and check its marketplace source." : "This VoxLoom target does not expose the Vivarium marketplace. Check the engine version and configuration.")
          continue
        }
        entry.installed = state.installedVersion !== undefined
        if (state.installedVersion !== undefined) entry.installedVersion = state.installedVersion
        entry.enabled = state.enabled
        if (!state.installable) {
          entry.reason = state.reason ?? "This package cannot be installed on this VoxLoom target."
        } else if (!state.installedVersion) entry.action = "Install and enable package"
        else if (state.updateAvailable === true) entry.action = "Update package"
        else if (state.installedVersion === entry.version && !state.enabled) entry.action = "Enable for this Agent"
      }
    }
    return { revision, entries, ...(this.#readAt && { readAt: this.#readAt }),
      ...(this.#syncWarning && { syncWarning: this.#syncWarning }), ...(targetWarning && { targetWarning }) }
  }

  async apply({ target, revision, packageId, entryId, enable }: MarketplaceSelection): Promise<MarketplaceApplyView> {
    const snapshot = this.#snapshot
    const pkg = snapshot?.catalog.packages.find(pkg => pkg.packageId === packageId)
    if (!snapshot || snapshot.revision !== revision || !pkg || pkg.version === null || !pkg.entries.some(entry => entry.kind === "skill" && entry.entryId === entryId)) {
      throw failure("conflict", "The marketplace selection changed. Refresh and select the Skill again.")
    }
    if ("qcaBotId" in target) {
      if (!enable) throw failure("unsupported", "Qoder marketplace actions enable an imported Skill version for the selected Bot.")
      const mapping = mappingFor(this.#mappings, target.qcaBotId, { packageId, entryId, kind: pkg.kind, version: pkg.version, description: "" })
      if (!mapping) throw failure("unsupported", unavailable)
      const result = await this.qca.updateAgentSettings(target.qcaBotId, { kind: "skill", id: mapping.skillId, version: mapping.skillVersion, mode: "set" })
      const confirmed = result.skills.items.some(item => item.id === mapping.skillId && item.bound && item.version === mapping.skillVersion)
      if (!confirmed) throw failure("conflict", "Qoder did not confirm this version on the selected Bot. Refresh settings before trying again.")
      return { message: "Qoder confirmed the Skill binding for this Bot." }
    }
    if (this.registry.get(target.botId)?.kind !== "voxloom") throw failure("unsupported", "Select a VoxLoom Agent to install a Vivarium package.")
    return this.registry.call(target.botId, async backend => {
      if (!backend.installMarketplaceSkill || !supportsMarketplaceSkills(await backend.meta())) throw failure("unsupported", "This VoxLoom target cannot install Vivarium packages. Check its engine version and configuration.")
      const result = await backend.installMarketplaceSkill({ ref: target.ref, packageId, revision, enable })
      return { message: result.bindingError
        ? `VoxLoom reports package version ${result.installedVersion} installed. The Agent binding needs attention. Refresh and retry enabling it.`
        : `VoxLoom reports package version ${result.installedVersion} installed${result.enabled ? " and enabled for this Agent" : ""}.` }
    })
  }
}
