import { afterEach, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { BackendRegistry, type Bot } from "../src/main/backends.ts"
import { VivariumMarketplace } from "../src/main/marketplace.ts"
import type { AgentSettingsView, AgentSettingsSection } from "../src/shared/agent-settings.ts"
import type { AgentBackend, MarketplaceSkillInstallInput, Meta } from "../vendor/voxloom-agent-client/src/index.ts"

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})
const botA = "qca-" + "a".repeat(32)
const botB = "qca-" + "b".repeat(32)
const qcaA = { qcaBotId: botA }
const qcaB = { qcaBotId: botB }
const entry = { entryId: "ce-plan", kind: "skill", description: "Plan work", aliases: [], taskWords: ["规划"] }
const selection = { packageId: "compound-engineering", entryId: entry.entryId }

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "flybots-marketplace-"))
  roots.push(root)
  const source = join(root, "source")
  mkdirSync(source)
  const git = (...args: string[]) => execFileSync("git", ["-C", source, ...args], { stdio: ["ignore", "pipe", "pipe"] }).toString().trim()
  git("init", "--quiet")
  function publish(version: string, executable = false) {
    mkdirSync(join(source, "packages/slides/skills/slides"), { recursive: true })
    writeFileSync(join(source, "packages/slides/skills/slides/SKILL.md"), "---\nname: slides\ndescription: Make slides\n---\nCreate a deck.\n")
    writeFileSync(join(source, "packages/slides/skills/slides/reference.txt"), "Helpful context.\n")
    writeFileSync(join(source, "catalog.json"), JSON.stringify({
      schemaVersion: 1,
      packages: [{
        packageId: selection.packageId, kind: "plugin", version, path: "plugins/ce",
        entries: [{ ...entry, entryId: "ce-work", taskWords: [] }, entry], components: ["skills"], source: {},
      }, {
        packageId: "slides", kind: "standalone-skill", version, path: "packages/slides",
        entries: [{ ...entry, entryId: "slides", installPath: "skills/slides/SKILL.md", taskWords: ["PPT"] }], components: ["skills"], source: {},
      }],
    }))
    git("add", "catalog.json", "packages")
    if (executable) git("update-index", "--chmod=+x", "packages/slides/skills/slides/reference.txt")
    git("-c", "user.name=Flybots", "-c", "user.email=fixture@example.invalid", "commit", "--quiet", "-m", version)
    return git("rev-parse", "HEAD")
  }
  const revision = publish("1.0")
  return { root, source, publish, revision, cache: join(root, "cache") }
}

const section = (items: AgentSettingsSection["items"] = []): AgentSettingsSection => ({
  state: "reported", items, action: { available: true },
})

test("QCA discovers entries directly and binds an exact native version only for the mapped Bot", async () => {
  const { source, cache, revision } = fixture()
  const native = { id: "skill_native", version: "3" }
  const writes: unknown[] = []
  const market = new VivariumMarketplace(cache, {
    FLYBOTS_VIVARIUM_SOURCE: source,
    FLYBOTS_VIVARIUM_QCA_MAPPINGS: JSON.stringify([{ qcaBotId: botA, ...selection, version: "1.0", skillId: native.id, skillVersion: native.version }]),
  }, new BackendRegistry([]), {
    async readMarketplaceSkills(botId, wanted) {
      expect(botId).toBe(botA)
      expect(wanted).toEqual([native])
      return { available: [native], skills: section([{ ...native, name: "CE", bound: writes.length > 0 }]) }
    },
    async updateAgentSettings(botId, change) {
      writes.push([botId, change])
      return { skills: section([{ ...native, name: "CE", bound: true }]) } as AgentSettingsView
    },
  })
  const match = await market.search({ target: qcaA, query: "规划" })
  expect(match.entries).toEqual([expect.objectContaining({ entryId: entry.entryId, installedVersion: "3", enabled: false, action: "Enable for this Agent" })])
  const missing = await market.search({ target: qcaB, query: "ce-plan" })
  expect(missing.entries[0]).toEqual(expect.objectContaining({ reason: expect.stringContaining("Create a Skill API") }))
  expect(missing.entries[0]?.action).toBeUndefined()
  await expect(market.apply({ target: qcaB, revision, ...selection, enable: true })).rejects.toMatchObject({ code: "unsupported" })
  await expect(market.apply({ target: qcaA, revision, ...selection, enable: true })).resolves.toEqual({ message: "Qoder confirmed the Skill binding for this Bot." })
  expect(writes).toEqual([[botA, { kind: "skill", mode: "set", ...native }]])
  expect((await market.search({ target: qcaA, query: "ce-plan" })).entries[0]?.enabled).toBe(true)
})

test("two remote VoxLoom targets keep separate installations, with refreshed revisions and cached discovery", async () => {
  const { root, source, cache, publish, revision } = fixture()
  let candidate = { revision, version: "1.0" }
  let failUpdate = false
  const writes: [string, MarketplaceSkillInstallInput][] = []
  const bot = (id: string): Bot => {
    const versions = new Map<string, string>()
    const backend = {
      async meta() { return { capabilities: { marketplaceSkills: true } } as unknown as Meta },
      async searchMarketplaceSkills({ ref }: { ref: string }) {
        return { source, revision: candidate.revision, packages: [{
          ...selection, version: candidate.version, installedVersion: versions.get(ref), installable: true, enabled: versions.has(ref),
          updateAvailable: versions.has(ref) && versions.get(ref) !== candidate.version,
        }] }
      },
      async installMarketplaceSkill(input: MarketplaceSkillInstallInput) {
        writes.push([id, input])
        if (failUpdate) throw new Error("simulated install failure")
        versions.set(input.ref, candidate.version)
        return { installedVersion: candidate.version, enabled: true }
      },
    } as unknown as AgentBackend
    return {
      id, kind: "voxloom", name: id, async backend() { return backend },
      async refreshCredential() { return false }, async describe() { throw new Error("not used") },
    }
  }
  const targetA = { botId: "remote-a", ref: "owner/agent-a" }
  const targetB = { botId: "remote-b", ref: "owner/agent-b" }
  const qca = {
    async readMarketplaceSkills() { throw new Error("not used") },
    async updateAgentSettings() { throw new Error("not used") },
  }
  const market = new VivariumMarketplace(cache, { FLYBOTS_VIVARIUM_SOURCE: source }, new BackendRegistry([bot(targetA.botId), bot(targetB.botId)]), qca)
  const lookup = (target: typeof targetA, refresh = false) => market.search({ target, query: "ce-plan", refresh })
  expect((await lookup(targetA)).entries[0]?.action).toBe("Install and enable package")
  await market.apply({ target: targetA, revision, ...selection, enable: true })
  expect((await lookup(targetA)).entries[0]?.enabled).toBe(true)
  expect((await lookup(targetB)).entries[0]?.installed).toBe(false)

  candidate = { revision: publish("2.0"), version: "2.0" }
  expect((await lookup(targetA, true)).entries[0]?.action).toBe("Update package")
  await expect(market.apply({ target: targetA, revision, ...selection, enable: true })).rejects.toMatchObject({ code: "conflict" })
  failUpdate = true
  await expect(market.apply({ target: targetA, revision: candidate.revision, ...selection, enable: false })).rejects.toThrow("simulated install failure")
  expect((await lookup(targetA)).entries[0]?.installedVersion).toBe("1.0")
  expect((await lookup(targetB)).entries[0]?.installed).toBe(false)
  failUpdate = false
  await market.apply({ target: targetA, revision: candidate.revision, ...selection, enable: false })
  expect((await lookup(targetA)).entries[0]).toMatchObject({ installedVersion: "2.0", enabled: true })
  expect((await lookup(targetB)).entries[0]?.installed).toBe(false)
  expect(writes.map(([id, input]) => [id, input.ref, input.enable])).toEqual([
    [targetA.botId, targetA.ref, true], [targetA.botId, targetA.ref, false], [targetA.botId, targetA.ref, false],
  ])
  renameSync(source, join(root, "offline"))
  const offline = new VivariumMarketplace(cache, { FLYBOTS_VIVARIUM_SOURCE: source }, new BackendRegistry([]), qca)
  expect(await offline.search({ target: qcaA, query: "PPT", refresh: true })).toMatchObject({
    revision: candidate.revision, syncWarning: expect.stringContaining("refresh failed"), entries: [{ entryId: "slides" }],
  })
})

test("standalone QCA import stages exact files, saves the scoped mapping, and retries only a failed binding", async () => {
  const { source, cache, publish, revision } = fixture()
  const native = { id: "skill_uploaded", version: "6" }
  const env = { FLYBOTS_VIVARIUM_SOURCE: source }
  let imports = 0
  let binding = false
  const qca = {
    async readMarketplaceSkills(botId: string, wanted: readonly { id: string; version: string }[]) {
      const available = botId === botA && imports > 0 ? [...wanted] : []
      return { available, skills: section(available.map(item => ({ ...item, name: "slides", bound: binding }))) }
    },
    async createMarketplaceSkill(botId: string, files: readonly { path: string; bytes: Uint8Array }[], submission: string) {
      expect(botId).toBe(botA)
      expect(submission).toMatch(/^[0-9a-f]{64}$/u)
      expect(files.map(file => [file.path, new TextDecoder().decode(file.bytes)])).toEqual([
        ["slides/SKILL.md", "---\nname: slides\ndescription: Make slides\n---\nCreate a deck.\n"],
        ["slides/reference.txt", "Helpful context.\n"],
      ])
      imports++
      return native
    },
    async updateAgentSettings(botId: string) {
      expect(botId).toBe(botA)
      if (!binding) throw new Error("binding failed")
      return { skills: section([{ ...native, name: "slides", bound: true }]) } as AgentSettingsView
    },
  }
  const registry = new BackendRegistry([])
  const market = new VivariumMarketplace(cache, env, registry, qca)
  const lookup = (target: typeof qcaA) => market.search({ target, query: "PPT" })
  const request = { target: qcaA, packageId: "slides", entryId: "slides", revision, enable: true }
  expect((await lookup(qcaA)).entries[0]?.action).toBe("Import to Qoder and enable")
  expect((await market.search({ target: qcaA, query: "ce-plan" })).entries[0]?.action).toBeUndefined()
  await expect(market.apply(request)).rejects.toMatchObject({ code: "unsupported" })
  expect(await market.apply({ ...request, importIntoQca: true })).toMatchObject({ message: expect.stringContaining("could not confirm the Bot binding") })
  expect((await lookup(qcaA)).entries[0]?.action).toBe("Enable for this Agent")
  expect((await lookup(qcaB)).entries[0]?.installed).toBe(false)
  expect(imports).toBe(1)

  const reopened = new VivariumMarketplace(cache, { ...env, FLYBOTS_VIVARIUM_QCA_IMPORT: "0" }, registry, qca)
  expect((await reopened.search({ target: qcaB, query: "PPT" })).entries[0]?.action).toBeUndefined()
  await expect(reopened.apply({ ...request, target: qcaB, importIntoQca: true })).rejects.toMatchObject({ code: "unsupported" })
  expect((await reopened.search({ target: qcaA, query: "PPT" })).entries[0]?.installedVersion).toBe(native.version)
  binding = true
  await expect(reopened.apply(request)).resolves.toMatchObject({ message: expect.stringContaining("confirmed") })
  expect(imports).toBe(1)

  const next = publish("2.0")
  expect((await market.search({ target: qcaA, query: "PPT", refresh: true })).entries[0]?.action).toBeUndefined()
  await expect(market.apply({ ...request, revision: next, importIntoQca: true })).rejects.toMatchObject({ code: "conflict" })
})

test("QCA import rejects an executable resource before calling the native upload", async () => {
  const { source, cache, publish } = fixture()
  const revision = publish("2.0", true)
  let uploaded = false
  const market = new VivariumMarketplace(cache, { FLYBOTS_VIVARIUM_SOURCE: source, FLYBOTS_VIVARIUM_QCA_IMPORT: "1" }, new BackendRegistry([]), {
    async readMarketplaceSkills() { return { available: [], skills: section() } },
    async createMarketplaceSkill() { uploaded = true; throw new Error("not used") },
    async updateAgentSettings() { throw new Error("not used") },
  })
  await market.search({ target: qcaA, query: "PPT" })
  await expect(market.apply({ target: qcaA, revision, packageId: "slides", entryId: "slides", enable: true, importIntoQca: true }))
    .rejects.toMatchObject({ code: "unsupported" })
  expect(uploaded).toBe(false)
})
