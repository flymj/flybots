// The VoxLoom packaged with the app stays the engine in use on a machine that has another VoxLoom installed: its environment
// carries none of the other install's wiring, an Agent's bare `voxloom` is this engine on this data directory, and no hint sends
// the user to a `voxloom` command that would reach the other install.
import { afterAll, describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import { bundledChecker, MANIFEST_SCHEMA } from "../src/main/bundled-voxloom.ts"
import { engineShimScript, packagedEngineEnv } from "../src/main/host-env.ts"
import { SidecarManager } from "../src/main/sidecar.ts"
import { dataDirWarning, describeEngine } from "../src/renderer/state/engine-view.ts"
import { describeFailure } from "../src/renderer/state/failure.ts"
import { describeStatus } from "../src/renderer/state/status-text.ts"
import { engineKind, engineWords } from "../src/shared/engine-words.ts"
import type { AppStatus, BotView } from "../src/shared/model.ts"
import { createHash } from "node:crypto"
import { writeFileSync } from "node:fs"
import { cleanup, script, tempDir } from "./helpers.ts"

afterAll(cleanup)

describe("the packaged engine's environment", () => {
  test("another install's wiring is dropped; service keys, Flybots' own variables and everything else pass", () => {
    const { env, dropped } = packagedEngineEnv({
      PATH: "/usr/bin", HOME: "/home/u", GH_TOKEN: "g",
      VOXLOOM_DATA_DIR: "/home/u/.voxloom", VOXLOOM_EXECUTOR_LINK_DIR: "/run/x", VOXLOOM_EXECUTOR_SECRET_FILE: "/run/s", VOXLOOM_PLATFORM_ROOT: "/opt/vox",
      VOXLOOM_PROVIDER_SKILLS_DIR: "/opt/skills", VOXLOOM_DWS_BINARY: "/opt/dws", VOXLOOM_TOKEN: "t", VOXLOOM_FEATURES: "x",
      VOXLOOM_EXA_API_KEY: "k", VOXLOOM_NO_WEB_UI: "1", VOXLOOM_PERSONAL_SSH_A2A_ORIGIN: "https://127.0.0.1:47823", VOXLOOM_SHELL_ENV_RESOLVED: "1",
    })
    expect(dropped).toEqual(["VOXLOOM_DATA_DIR", "VOXLOOM_DWS_BINARY", "VOXLOOM_EXECUTOR_LINK_DIR", "VOXLOOM_EXECUTOR_SECRET_FILE", "VOXLOOM_FEATURES", "VOXLOOM_PLATFORM_ROOT", "VOXLOOM_PROVIDER_SKILLS_DIR", "VOXLOOM_TOKEN"])
    expect(env).toEqual({ PATH: "/usr/bin", HOME: "/home/u", GH_TOKEN: "g", VOXLOOM_EXA_API_KEY: "k", VOXLOOM_NO_WEB_UI: "1", VOXLOOM_PERSONAL_SSH_A2A_ORIGIN: "https://127.0.0.1:47823", VOXLOOM_SHELL_ENV_RESOLVED: "1" })
  })
  test("FLYBOTS_VOXLOOM_ENV_KEEP passes a variable on purpose", () => {
    const { env, dropped } = packagedEngineEnv({ FLYBOTS_VOXLOOM_ENV_KEEP: "VOXLOOM_DWS_BINARY, VOXLOOM_DWS_SHA256", VOXLOOM_DWS_BINARY: "/opt/dws", VOXLOOM_DWS_SHA256: "abc", VOXLOOM_DATA_DIR: "/x" })
    expect(dropped).toEqual(["VOXLOOM_DATA_DIR"])
    expect(env.VOXLOOM_DWS_BINARY).toBe("/opt/dws")
  })
})

describe("the engine's own `voxloom` command", () => {
  test("it runs the engine on its data directory, and passes an explicit --data-dir through untouched", () => {
    const dir = tempDir()
    const bin = script(join(dir, "pkg with space"), "voxloom", `printf '%s|' "$@"`)
    const shim = join(dir, "bin", "voxloom")
    script(join(dir, "bin"), "voxloom", "exit 0")
    writeFileSync(shim, engineShimScript(bin, join(dir, "it's data")), { mode: 0o755 })
    expect(execFileSync(shim, ["my", "agents"], { encoding: "utf8" })).toBe(`--data-dir|${join(dir, "it's data")}|my|agents|`)
    expect(execFileSync(shim, ["--data-dir", "/elsewhere", "endpoint"], { encoding: "utf8" })).toBe("--data-dir|/elsewhere|endpoint|")
    expect(execFileSync(shim, [], { encoding: "utf8" })).toBe(`--data-dir|${join(dir, "it's data")}|`)
  })

  const READY = `{"event":"ready","origin":"http://127.0.0.1:4321","pid":1,"owner":{"accountId":"a"},"executor":"connected","model":"ready","agent":"Assistant"}`
  const fast = { readyTimeoutMs: 2_000, stopGraceMs: 2_000, killGraceMs: 200, backoffMs: [5], maxImmediateFailures: 1 }
  function bundle(body: string): string {
    const dir = join(tempDir(), "voxloom")
    const bin = script(dir, "voxloom", body)
    const actual = readFileSync(bin, "utf8")
    writeFileSync(join(dir, "manifest.json"), JSON.stringify({ schema: MANIFEST_SCHEMA, file: "voxloom", sha256: createHash("sha256").update(actual).digest("hex"), size: Buffer.byteLength(actual), version: "voxloom 1.2.3", platform: "linux", arch: "x64" }))
    return dir
  }

  test("the packaged engine starts with its command first on PATH and without the system install's variables", async () => {
    const dir = tempDir()
    const seen = join(dir, "seen")
    // The stand-in engine records what it was started with, and what a bare `voxloom` resolves to from inside it.
    const bundled = bundle(`if [ "$3" = "up" ]; then { echo "PATH=$PATH"; echo "DATA=\${VOXLOOM_DATA_DIR-unset}"; echo "LINK=\${VOXLOOM_EXECUTOR_LINK_DIR-unset}"; echo "KEY=\${VOXLOOM_EXA_API_KEY-unset}"; echo "WHICH=$(command -v voxloom)"; } > '${seen}'; echo '${READY}'; cat >/dev/null; fi`)
    const system = script(join(dir, "system"), "voxloom", "echo system; exit 0")
    const m = new SidecarManager({
      env: { PATH: `${join(dir, "system")}:/usr/bin:/bin`, VOXLOOM_DATA_DIR: "/home/u/.voxloom", VOXLOOM_EXECUTOR_LINK_DIR: "/run/x", VOXLOOM_EXA_API_KEY: "k" },
      bundled: bundledChecker(bundled), ownDataDir: join(dir, "own"), shimDir: join(dir, "shim"), ...fast,
    }, { readEndpoint: () => null })
    expect(await m.start()).toMatchObject({ state: "running", bundled: { version: "voxloom 1.2.3" } })
    const lines = Object.fromEntries(readFileSync(seen, "utf8").trim().split("\n").map((line) => line.split(/=(.*)/su).slice(0, 2) as [string, string]))
    expect(lines.DATA).toBe("unset")
    expect(lines.LINK).toBe("unset")
    expect(lines.KEY).toBe("k")
    expect(lines.WHICH).toBe(join(dir, "shim", "voxloom"))
    expect(lines.WHICH).not.toBe(system)
    expect(m.shim).toBe(join(dir, "shim", "voxloom"))
    expect(statSync(m.shim!).mode & 0o111).not.toBe(0)
    expect(readFileSync(m.shim!, "utf8")).toContain(`--data-dir '${join(dir, "own")}'`)
    expect(m.droppedEnv).toEqual(["VOXLOOM_DATA_DIR", "VOXLOOM_EXECUTOR_LINK_DIR"])
    // The key is asked of the same engine with the same environment.
    expect(m.childEnv().VOXLOOM_DATA_DIR).toBeUndefined()
    expect(m.cliCommand(["endpoint"])).toEqual({ file: join(bundled, "voxloom"), args: ["--data-dir", join(dir, "own"), "endpoint"] })
    await m.stop()
  })

  test("a binary the user chose keeps the user's environment as it is, and no command is written", async () => {
    const dir = tempDir()
    const bin = script(join(dir, "bin"), "voxloom", `echo '${READY}'; cat >/dev/null`)
    const m = new SidecarManager({ binSetting: bin, env: { PATH: "/usr/bin:/bin", VOXLOOM_DATA_DIR: "/home/u/.voxloom" }, shimDir: join(dir, "shim"), ...fast }, { readEndpoint: () => null })
    expect(await m.start()).toMatchObject({ state: "running" })
    expect(m.childEnv().VOXLOOM_DATA_DIR).toBe("/home/u/.voxloom")
    expect(m.shim).toBeNull()
    expect(m.droppedEnv).toEqual([])
    await m.stop()
  })

  test("an explicit Flybots dwsBin setting or FLYBOTS_DWS_BIN passes VOXLOOM_DWS_BINARY to the packaged engine without allowing ambient shell overrides", async () => {
    const dir = tempDir()
    const seen = join(dir, "seen-dws")
    const dwsScript = script(join(dir, "scripts"), "my-dws.sh", "echo custom-dws")
    const envDwsScript = script(join(dir, "scripts"), "env-dws.sh", "echo env-dws")
    const bundled = bundle(`if [ "$3" = "up" ]; then echo "DWS=\${VOXLOOM_DWS_BINARY-unset}" > '${seen}'; echo '${READY}'; cat >/dev/null; fi`)
    const m = new SidecarManager({
      dwsBinSetting: dwsScript,
      env: { PATH: "/usr/bin:/bin", VOXLOOM_DWS_BINARY: "/foreign/other-dws", FLYBOTS_DWS_BIN: envDwsScript },
      bundled: bundledChecker(bundled), ownDataDir: join(dir, "own"), shimDir: join(dir, "shim"), ...fast,
    }, { readEndpoint: () => null })
    expect(await m.start()).toMatchObject({ state: "running" })
    expect(readFileSync(seen, "utf8").trim()).toBe(`DWS=${dwsScript}`)
    expect(m.childEnv().VOXLOOM_DWS_BINARY).toBe(dwsScript)
    expect(m.droppedEnv).toContain("VOXLOOM_DWS_BINARY")
    // Clearing dwsBinSetting falls back to FLYBOTS_DWS_BIN
    m.setDwsBin(undefined)
    expect(m.childEnv().VOXLOOM_DWS_BINARY).toBe(envDwsScript)
    await m.stop()
  })
})

describe("hints in the words of the engine in use", () => {
  const status = (sidecar: AppStatus["sidecar"], over: Partial<AppStatus> = {}): AppStatus => ({ sidecar, login: "ok", dataDir: "/d", shortcut: { accelerator: "", state: "off" }, versions: { app: "0.1.0", sdk: "1", apiMajor: 1, apiRevision: 4 }, ...over })
  test("the kind follows the sidecar view", () => {
    expect(engineKind({ state: "running", bundled: { version: "1" } })).toBe("bundled")
    expect(engineKind({ state: "running", bundled: { version: "1" }, remote: "devbox" })).toBe("server")
    expect(engineKind({ state: "attached" })).toBe("system")
    expect(engineKind(null)).toBe("system")
  })
  test("update and login commands are named only for a VoxLoom the user installed", () => {
    const text = "This VoxLoom is too old; update it (voxloom update), or run `voxloom login`."
    expect(engineWords(text, "system")).toBe(text)
    expect(engineWords(text, "bundled")).toBe("This VoxLoom is too old; update it (install the latest Flybots: its VoxLoom comes with it), or run restart Flybots.")
    expect(engineWords(text, "server")).not.toContain("voxloom update")
  })
  test("the packaged engine's status line never offers a terminal command", () => {
    const packaged = { state: "running" as const, bundled: { version: "1.2.3" } }
    expect(describeStatus(status(packaged, { login: "not_logged_in" })).command).toBeUndefined()
    const missing = describeStatus(status({ ...packaged, ready: { executor: "connected", model: "missing", agent: null } }), { canAddModel: true })
    expect(missing).toMatchObject({ addModel: true })
    expect(missing.command).toBeUndefined()
    // A VoxLoom the user installed keeps the command: it is theirs to run.
    expect(describeStatus(status({ state: "running", ready: { executor: "connected", model: "missing", agent: null } }), { canAddModel: true }).command).toContain("provisions add-provider")
  })
  test("a run that failed for want of a model points into the app for the packaged engine", () => {
    const failure = { code: "failed", reasonCode: "personal_model_unavailable" } as never
    expect(describeFailure(failure, "/d", "bundled").fix).not.toContain("voxloom ")
    expect(describeFailure(failure, "/d", "system").fix).toContain("voxloom --data-dir")
  })
})

describe("Settings → Engine", () => {
  const versions = { app: "0.1.0", sdk: "1", apiMajor: 1, apiRevision: 4 }
  const caps = { conversations: true, approvals: true, streaming: true, taskGrouping: false, bundles: true, management: true, changes: true, hostApprovals: true, librarySkills: true, changeFields: true, activity: true, models: true, providers: true, schedules: true, a2aImport: true, mcpOAuth: true } as NonNullable<BotView["capabilities"]>
  const bot = (capabilities: BotView["capabilities"]): BotView => ({ id: "voxloom", kind: "voxloom", name: "VoxLoom", capabilities, removable: false, hasKey: false })
  test("the packaged engine says whose it is, where its data is and what was kept from it", () => {
    const view = describeEngine({ sidecar: { state: "running", bundled: { version: "voxloom 1.2.3" } }, login: "ok", dataDir: "/u/flybots/voxloom", shortcut: { accelerator: "", state: "off" }, versions, droppedEnv: ["VOXLOOM_DATA_DIR"], engineCommand: true }, bot(caps))
    expect(view.summary).toContain("packaged with Flybots (voxloom 1.2.3)")
    expect(view.lines.join("\n")).toContain("/u/flybots/voxloom")
    expect(view.lines.join("\n")).toContain("VOXLOOM_DATA_DIR")
    expect(view.warnings).toEqual([])
    expect(view.features?.every((feature) => feature.available)).toBe(true)
  })
  test("an attached or older engine explains why the menus differ", () => {
    const view = describeEngine({ sidecar: { state: "attached" }, login: "ok", dataDir: null, shortcut: { accelerator: "", state: "off" }, versions }, bot({ ...caps, schedules: false, mcpOAuth: false }))
    expect(view.warnings.join(" ")).toContain("not Flybots' own engine")
    expect(view.features?.filter((feature) => !feature.available).map((feature) => feature.label)).toEqual(["MCP sign-in in the browser (OAuth)", "Routines"])
  })
  test("pointing the packaged engine at another VoxLoom's directory is warned about", () => {
    expect(dataDirWarning("/home/u/.voxloom", true)).toContain("Two engines must never run on one directory")
    expect(dataDirWarning("/home/u/.voxloom/", true)).not.toBeNull()
    expect(dataDirWarning("/home/u/.voxloom", false)).toBeNull()
    expect(dataDirWarning("/data/flybots", true)).toBeNull()
  })
})
