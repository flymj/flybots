import { createHash, randomUUID } from "node:crypto"
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { AgentApiError, supportsMarketplaceSkills, type MarketplaceSkillSearch } from "../../vendor/voxloom-agent-client/src/index.ts"
import { loadCatalog, searchCatalogEntries, type CatalogEntry, type MarketplacePackage } from "../../vendor/vivarium-marketplace/marketplace.mjs"
import { QCA_SETTINGS_SKILL_ID, QCA_SETTINGS_SKILL_VERSION } from "../shared/agent-settings.ts"
import type { MarketplaceApplyView, MarketplaceEntryView, MarketplaceSearchInput, MarketplaceSearchView, MarketplaceSelection } from "../shared/marketplace.ts"
import type { BackendRegistry } from "./backends.ts"
import { canImportQcaPackage, stageQcaSkill } from "./qca-marketplace-package.ts"
import type { QcaShellService } from "./qca-shell.ts"

export const DEFAULT_VIVARIUM_SOURCE = "git@code.alibaba-inc.com:luoti.mj/vivarium.git"
const unavailable = "This QCA instance does not provide this version. Use Qoder Forward’s Create a Skill API to import it, then configure a Vivarium mapping for this Bot."
const targetUnavailable = "Could not confirm marketplace status for this Agent. Check its connection and refresh."
const catalogUnavailable = "Could not load Vivarium. Check the configured Git source or local mirror and try Refresh marketplace."
type Snapshot = Awaited<ReturnType<typeof loadCatalog>>
type Settings = Pick<QcaShellService, "readMarketplaceSkills" | "updateAgentSettings"> & Partial<Pick<QcaShellService, "createMarketplaceSkill">>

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
  readonly #allowQcaImport: boolean
  readonly #imports = new Map<string, Promise<MarketplaceApplyView>>()
  #snapshot: Snapshot | undefined
  #loading: { result: Promise<Snapshot>; refresh: boolean } | undefined
  #syncWarning: string | undefined
  #readAt: string | undefined

  constructor(readonly cacheDir: string, env: Readonly<Record<string, string | undefined>>, readonly registry: BackendRegistry, readonly qca: Settings) {
    this.#source = env.FLYBOTS_VIVARIUM_SOURCE || DEFAULT_VIVARIUM_SOURCE
    this.#mappings = qcaMarketplaceMappings(env.FLYBOTS_VIVARIUM_QCA_MAPPINGS)
    this.#allowQcaImport = env.FLYBOTS_VIVARIUM_QCA_IMPORT !== "0" && qca.createMarketplaceSkill !== undefined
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

  #mappingPath(qcaBotId: string, pkg: { packageId: string; entryId: string }) {
    const key = createHash("sha256").update(JSON.stringify([this.#source, qcaBotId, pkg.packageId, pkg.entryId])).digest("hex")
    return { key, path: join(this.cacheDir, "qca-imports", key + ".json") }
  }

  async #storedMapping(qcaBotId: string, entry: MarketplaceEntryView): Promise<Mapping | undefined> {
    try {
      const data = await readFile(this.#mappingPath(qcaBotId, entry).path, "utf8")
      const mapping = qcaMarketplaceMappings(data)[0]
      if (mapping?.qcaBotId === qcaBotId && mapping.packageId === entry.packageId && mapping.entryId === entry.entryId) return mapping
      throw failure("unavailable", "Flybots could not validate its Qoder import record. Check the app’s data directory and reload.")
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined
      throw failure("unavailable", "Flybots could not read its Qoder import record. Check the app’s data directory and reload.")
    }
  }

  async #qcaBinding(qcaBotId: string, mapping: Mapping): Promise<MarketplaceApplyView> {
    const result = await this.qca.updateAgentSettings(qcaBotId, { kind: "skill", id: mapping.skillId, version: mapping.skillVersion, mode: "set" })
    const confirmed = result.skills.items.some(item => item.id === mapping.skillId && item.bound && item.version === mapping.skillVersion)
    if (!confirmed) throw failure("conflict", "Qoder did not confirm this version on the selected Bot. Refresh settings before trying again.")
    return { message: "Qoder confirmed the Skill binding for this Bot." }
  }

  async #importQca(snapshot: Snapshot, qcaBotId: string, pkg: MarketplacePackage, catalogEntry: CatalogEntry, entry: MarketplaceEntryView) {
    const { key, path } = this.#mappingPath(qcaBotId, entry)
    const pending = this.#imports.get(key)
    if (pending) return pending
    const operation = this.#writeQcaImport(snapshot, qcaBotId, pkg, catalogEntry, entry, path, key)
    this.#imports.set(key, operation)
    try { return await operation } finally { this.#imports.delete(key) }
  }

  async #writeQcaImport(snapshot: Snapshot, qcaBotId: string, pkg: MarketplacePackage, catalogEntry: CatalogEntry,
    entry: MarketplaceEntryView, path: string, key: string): Promise<MarketplaceApplyView> {
    if (!this.#allowQcaImport || !this.qca.createMarketplaceSkill || !canImportQcaPackage(pkg, catalogEntry)) {
      throw failure("unsupported", unavailable)
    }
    const stored = await this.#storedMapping(qcaBotId, entry)
    if (stored?.version === entry.version) {
      await this.#qcaBinding(qcaBotId, stored)
      return { message: "Qoder confirmed the imported Skill and its binding for this Bot." }
    }
    if (stored || this.#mappings.some(mapping => mapping.qcaBotId === qcaBotId && mapping.packageId === entry.packageId && mapping.entryId === entry.entryId)) {
      throw failure("conflict", "A different Skill version is already associated with this Bot. Use Qoder to import its replacement and configure the new mapping.")
    }
    let files
    try { files = await stageQcaSkill(snapshot, pkg, catalogEntry) }
    catch (error) {
      if (error instanceof AgentApiError) throw error
      throw failure("unavailable", "Flybots could not prepare the standalone Skill from this Vivarium revision. Refresh and try again.")
    }
    const submission = createHash("sha256").update(JSON.stringify([key, entry.version])).digest("hex")
    const recordDir = join(this.cacheDir, "qca-imports")
    const tempPath = join(recordDir, key + "-" + randomUUID() + ".tmp")
    await mkdir(recordDir, { recursive: true, mode: 0o700 })
    const native = await this.qca.createMarketplaceSkill(qcaBotId, files, submission)
    const mapping = { qcaBotId, packageId: entry.packageId, entryId: entry.entryId, version: entry.version, skillId: native.id, skillVersion: native.version }
    try {
      await writeFile(tempPath, JSON.stringify([mapping]), { mode: 0o600 })
      await rename(tempPath, path)
    } catch {
      return { message: "Qoder imported the Skill for this Identity. Flybots could not save the mapping. Check the app’s data directory and retry the same import." }
    } finally {
      await rm(tempPath, { force: true }).catch(() => undefined)
    }
    try { await this.#qcaBinding(qcaBotId, mapping) }
    catch { return { message: "Qoder imported the Skill for this Identity. Flybots could not confirm the Bot binding. Refresh and retry enabling the Skill." } }
    return { message: "Qoder confirmed the imported Skill and its binding for this Bot." }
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
      const mapped = await Promise.all(entries.map(async entry => {
        const configured = mappingFor(this.#mappings, target.qcaBotId, entry)
        let stored: Mapping | undefined
        try { stored = configured ? undefined : await this.#storedMapping(target.qcaBotId, entry) }
        catch {
          entry.reason = "Could not read the saved Qoder import for this Skill. Check the app’s data directory and reload."
          return { entry, mapping: undefined, canImport: false }
        }
        const pkg = catalog.packages.find(pkg => pkg.packageId === entry.packageId)
        const catalogEntry = pkg?.entries.find(candidate => candidate.entryId === entry.entryId)
        const mappedVersion = this.#mappings.some(mapping => mapping.qcaBotId === target.qcaBotId
          && mapping.packageId === entry.packageId && mapping.entryId === entry.entryId)
        return {
          entry, mapping: configured ?? (stored?.version === entry.version ? stored : undefined),
          canImport: this.#allowQcaImport && !stored && !mappedVersion && pkg && catalogEntry && canImportQcaPackage(pkg, catalogEntry),
        }
      }))
      const wanted = mapped.flatMap(({ mapping }) => mapping ? [{ id: mapping.skillId, version: mapping.skillVersion }] : [])
      let view: Awaited<ReturnType<Settings["readMarketplaceSkills"]>> | undefined
      if (wanted.length || mapped.some(item => item.canImport)) {
        try { view = await this.qca.readMarketplaceSkills(target.qcaBotId, wanted) } catch { targetWarning = targetUnavailable }
      }
      for (const { entry, mapping, canImport } of mapped) {
        if (!mapping) {
          if (canImport && view?.skills.state === "reported" && view.skills.action.available) {
            entry.installed = false
            entry.action = "Import to Qoder and enable"
            entry.reason = "Uploads this standalone Skill to the selected Qoder Identity and binds it to this Bot."
          } else entry.reason ??= canImport && targetWarning ? targetWarning : unavailable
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
      const fetchRemote = (doRefresh: boolean | undefined) => this.registry.call(target.botId, async backend => {
        if (!backend.searchMarketplaceSkills || !supportsMarketplaceSkills(await backend.meta())) return undefined
        return backend.searchMarketplaceSkills({ ref: target.ref, query, ...(doRefresh !== undefined && { refresh: doRefresh }) })
      })
      try {
        remote = await fetchRemote(refresh)
      } catch {
        targetWarning = targetUnavailable
      }
      // If Flybots' and VoxLoom's independent Vivarium clones are on different commits, auto-sync both once instead of locking out every package.
      if (remote !== undefined && remote.revision !== revision && !remote.stale) {
        try {
          const [freshLocal, freshRemote] = await Promise.all([
            this.#load(true).catch(() => snapshot),
            fetchRemote(true).catch(() => remote),
          ])
          if (freshLocal.revision === freshRemote?.revision) {
            snapshot = freshLocal
            remote = freshRemote
            const resyncedEntries = searchCatalogEntries(snapshot.catalog, query).flatMap(({ pkg, entry }): MarketplaceEntryView[] =>
              entry.kind === "skill" && pkg.version !== null ? [{
                packageId: pkg.packageId, entryId: entry.entryId, kind: pkg.kind, version: pkg.version,
                description: entry.description, components: pkg.components,
                ...(pkg.source?.revision && { upstreamRevision: pkg.source.revision }),
                ...(pkg.entries.length > 1 && { packageEntries: pkg.entries.filter(item => item.kind === "skill").map(item => item.entryId) }),
              }] : [],
            ).slice(0, 30)
            entries.splice(0, entries.length, ...resyncedEntries)
          }
        } catch { /* fall through to warning below */ }
      }
      if (remote?.stale) targetWarning = "This VoxLoom target could not refresh Vivarium. Its catalog may be stale."
      const activeRevision = snapshot.revision
      const isLibrary = target.ref === "library"
      const states = new Map(remote?.packages.map(pkg => [pkg.packageId, pkg]))
      for (const entry of entries) {
        const state = states.get(entry.packageId)
        if (remote?.revision !== activeRevision || !state || state.version !== entry.version) {
          entry.reason = targetWarning ?? (remote ? "This VoxLoom target has a different Vivarium revision. Refresh and check its marketplace source." : "This VoxLoom target does not expose the Vivarium marketplace. Check the engine version and configuration.")
          continue
        }
        entry.installed = state.installedVersion !== undefined
        if (state.installedVersion !== undefined) entry.installedVersion = state.installedVersion
        entry.enabled = state.enabled
        if (!state.installable) {
          entry.reason = state.reason ?? "This package cannot be installed on this VoxLoom target."
        } else if (!state.installedVersion) entry.action = isLibrary ? "Install to skill library" : "Install and enable package"
        else if (state.updateAvailable === true) entry.action = "Update package"
        else if (state.installedVersion === entry.version && !state.enabled && !isLibrary) entry.action = "Enable for this Agent"
      }
    }
    return { revision: snapshot.revision, entries, ...(this.#readAt && { readAt: this.#readAt }),
      ...(this.#syncWarning && { syncWarning: this.#syncWarning }), ...(targetWarning && { targetWarning }) }
  }

  async apply({ target, revision, packageId, entryId, enable, importIntoQca }: MarketplaceSelection): Promise<MarketplaceApplyView> {
    const snapshot = this.#snapshot
    const pkg = snapshot?.catalog.packages.find(pkg => pkg.packageId === packageId)
    const catalogEntry = pkg?.entries.find(entry => entry.kind === "skill" && entry.entryId === entryId)
    if (!snapshot || snapshot.revision !== revision || !pkg || pkg.version === null || !catalogEntry) {
      throw failure("conflict", "The marketplace selection changed. Refresh and select the Skill again.")
    }
    if ("qcaBotId" in target) {
      if (!enable) throw failure("unsupported", "Qoder marketplace actions enable an imported Skill version for the selected Bot.")
      const entry = { packageId, entryId, kind: pkg.kind, version: pkg.version, description: "" }
      const configured = mappingFor(this.#mappings, target.qcaBotId, entry)
      if (configured) return this.#qcaBinding(target.qcaBotId, configured)
      const stored = importIntoQca ? undefined : await this.#storedMapping(target.qcaBotId, entry)
      if (importIntoQca) return this.#importQca(snapshot, target.qcaBotId, pkg, catalogEntry, entry)
      if (stored?.version === entry.version) return this.#qcaBinding(target.qcaBotId, stored)
      throw failure("unsupported", unavailable)
    }
    if (importIntoQca) throw failure("unsupported", "Select a Qoder Bot to import a skill into Qoder.")
    if (this.registry.get(target.botId)?.kind !== "voxloom") throw failure("unsupported", "Select a VoxLoom Agent to install a Vivarium package.")
    return this.registry.call(target.botId, async backend => {
      if (!backend.installMarketplaceSkill || !supportsMarketplaceSkills(await backend.meta())) throw failure("unsupported", "This VoxLoom target cannot install Vivarium packages. Check its engine version and configuration.")
      const result = await backend.installMarketplaceSkill({ ref: target.ref, packageId, revision, enable })
      if (target.ref === "library") {
        return { message: `VoxLoom installed package version ${result.installedVersion} into your skill library (active on all your Agents).` }
      }
      return { message: result.bindingError
        ? `VoxLoom reports package version ${result.installedVersion} installed. The Agent binding needs attention. Refresh and retry enabling it.`
        : `VoxLoom reports package version ${result.installedVersion} installed${result.enabled ? " and enabled for this Agent" : ""}.` }
    })
  }
}
