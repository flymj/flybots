import { afterAll, expect, test } from "bun:test"
import { execFile, spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, readlinkSync, symlinkSync, writeFileSync } from "node:fs"
import { basename, dirname, join } from "node:path"
import { promisify } from "node:util"
import { stageLinuxFiles } from "../scripts/lib/package-lib.ts"
import { publishLinux } from "../scripts/publish-linux.ts"
import { cleanup, script, tempDir } from "./helpers.ts"

afterAll(cleanup)
const repo = join(import.meta.dir, "..")
const exec = promisify(execFile)

function fixture(install = true) {
  const root = tempDir()
  const home = join(root, "home")
  const family = join(root, "family channel")
  const product = join(family, "flybots")
  const bin = join(root, "bin")
  const launcher = join(home, ".local", "bin", "flybots")
  const installs = join(home, ".local", "share", "flybots")
  const manifest = join(product, "manifest.json")
  const desktopStarted = join(home, "desktop-started")
  for (const dir of [home, product, bin]) mkdirSync(dir, { recursive: true })
  const python = Bun.which("python3")
  if (python === null) throw new Error("The Linux family update tests require Python 3")

  if (process.platform !== "linux" || process.arch !== "x64") {
    // Exercise the real command in a temporary installation on developer Macs. Only the OS/arch probe is emulated.
    const shim = join(root, "linux-python.py")
    writeFileSync(shim, [
      "import platform, runpy, sys",
      "platform.system = lambda: 'Linux'",
      "platform.machine = lambda: 'x86_64'",
      "sys.argv = sys.argv[1:]",
      "runpy.run_path(sys.argv[0], run_name='__main__')",
    ].join("\n"))
    script(bin, "python3", 'if [ "$1" = "-I" ]; then shift; fi\nexec "$TEST_PYTHON" -I "$TEST_PLATFORM_SHIM" "$@"')
  }
  const env = {
    HOME: home, PATH: bin + ":" + process.env.PATH, TEST_PYTHON: python,
    TEST_PLATFORM_SHIM: join(root, "linux-python.py"), COPYFILE_DISABLE: "1",
    FLYCLAW_FAMILY_ROOT: family, TMPDIR: root,
  }
  const run = (file: string, ...args: string[]) => spawnSync(file, args, { env, encoding: "utf8" })
  function pkg(version: string) {
    const dir = join(root, `Flybots-${version}-linux-x64`)
    stageLinuxFiles(dir, repo, version)
    script(dir, "flybots-bin", 'touch "$HOME/desktop-started"; exit 14')
    mkdirSync(join(dir, "resources"))
    writeFileSync(join(dir, "resources", "app.asar"), "stand-in asar")
    return dir
  }
  const older = pkg("0.1.9")
  if (install) {
    const first = run(join(older, "install.sh"))
    if (first.status !== 0) throw new Error(first.stderr || "Initial install failed")
  }

  function release(version = "0.1.10", change?: (dir: string) => void) {
    const dir = pkg(version)
    change?.(dir)
    const url = basename(dir) + ".tar.gz"
    const artifact = join(product, url)
    const tar = run("tar", "-czf", artifact, "-C", root, basename(dir))
    if (tar.status !== 0) throw new Error(tar.stderr)
    const bytes = readFileSync(artifact)
    const document = {
      schema_version: "flyclaw.ota.v1", product: "flybots", channel: "stable", version,
      released_at: "2026-12-03T00:00:00Z", notes: "",
      artifacts: { "linux-x64": { url, size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") } },
    }
    writeFileSync(manifest, JSON.stringify(document))
    return { artifact, document }
  }
  const update = (...args: string[]) => run(install ? launcher : join(older, "flybots"), "update", "--json", ...args)
  return { home, family, launcher, installs, manifest, pkg, release, update, run, env, desktopStarted }
}

test("a pre-updater 0.1.3 installation bootstraps once and consumes the real publisher's next release", () => {
  const f = fixture(false)
  const legacy = join(f.installs, "0.1.3")
  mkdirSync(legacy, { recursive: true })
  const old = script(legacy, "flybots", "exit 1") // No update command or Python helpers in the old package.
  writeFileSync(join(legacy, "FLYBOTS_VERSION"), "0.1.3\n")
  mkdirSync(dirname(f.launcher), { recursive: true })
  symlinkSync(old, f.launcher)
  const menu = join(f.home, ".local/share/applications/flybots.desktop")
  const auto = join(f.home, ".config/autostart/flybots.desktop")
  for (const [entry, args] of [[menu, ""], [auto, " --hidden"]] as const) {
    mkdirSync(dirname(entry), { recursive: true })
    writeFileSync(entry, `[Desktop Entry]\nType=Application\nExec="${old}"${args}\n`)
  }
  const first = f.run(join(f.pkg("0.1.4"), "install.sh"))
  if (first.status !== 0) throw new Error(first.stderr)
  expect(readlinkSync(f.launcher)).toBe(join(f.installs, "0.1.4/flybots"))
  expect(existsSync(old)).toBe(true)
  const release = f.pkg("0.1.5")
  const out = tempDir()
  const name = basename(release) + ".tar.gz"
  expect(f.run("tar", "-czf", join(out, name), "-C", dirname(release), basename(release)).status).toBe(0)
  const digest = createHash("sha256").update(readFileSync(join(out, name))).digest("hex")
  writeFileSync(join(out, name + ".sha256"), `${digest}  ${name}\n`)
  publishLinux(out, f.family, "0.1.5")
  const applied = f.run(f.launcher, "update", "--json")
  if (applied.status !== 0) throw new Error(applied.stderr)
  expect(JSON.parse(applied.stdout)).toEqual({ status: "installed", version: "0.1.5" })
  const active = join(f.installs, "0.1.5/flybots")
  expect(readlinkSync(f.launcher)).toBe(active)
  for (const entry of [menu, auto]) expect(readFileSync(entry, "utf8")).toContain(`Exec="${active}"`)
  expect(existsSync(f.desktopStarted)).toBe(false)
  expect(existsSync(join(f.home, ".config/flybots"))).toBe(false)
})

test("a checked family update uses the trusted installer and preserves profiles, both engines and the old build", () => {
  const f = fixture()
  const active = readlinkSync(f.launcher)
  const sentinels = ["settings.json", "bot-keys.json", "voxloom/registry.sqlite", "voxloom/users/owner/registry.sqlite"]
    .map(name => join(f.home, ".config", "flybots", name))
  sentinels.push(join(f.home, ".voxloom", "registry.sqlite"))
  for (const path of sentinels) {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, "existing user data " + basename(path))
  }
  f.release("0.1.10", dir => script(dir, "install.sh", 'touch "$HOME/package-installer-ran"; exit 39'))
  const check = f.update("--check", "--family-root", f.family)
  if (check.status !== 0) throw new Error(check.stderr || "Update check failed")
  expect(JSON.parse(check.stdout)).toMatchObject({ status: "available", version: "0.1.10" })
  expect(readlinkSync(f.launcher)).toBe(active)
  expect(existsSync(join(f.installs, "0.1.10"))).toBe(false)
  expect(f.update("--expect-version", "0.1.11").status).not.toBe(0)
  expect(readlinkSync(f.launcher)).toBe(active)

  const applied = f.update()
  if (applied.status !== 0) throw new Error(applied.stderr || "Update failed")
  expect(JSON.parse(applied.stdout)).toMatchObject({ status: "installed", version: "0.1.10" })
  expect(readlinkSync(f.launcher)).toBe(join(f.installs, "0.1.10", "flybots"))
  expect(existsSync(active)).toBe(true)
  expect(existsSync(join(f.home, "package-installer-ran"))).toBe(false)
  expect(existsSync(f.desktopStarted)).toBe(false)
  for (const path of sentinels) expect(readFileSync(path, "utf8")).toBe("existing user data " + basename(path))

  expect(JSON.parse(f.update("--check").stdout)).toMatchObject({ status: "current", version: "0.1.10" })
  f.release("0.1.8")
  expect(JSON.parse(f.run(active, "update", "--json").stdout)).toMatchObject({ status: "current", version: "0.1.10" })
  expect(readlinkSync(f.launcher)).toBe(join(f.installs, "0.1.10", "flybots"))
  expect(existsSync(join(f.installs, "0.1.8"))).toBe(false)
})

test("an unavailable or invalid channel and a corrupt package leave the original installation active", () => {
  const f = fixture()
  const active = readlinkSync(f.launcher)
  expect(f.update("--check").status).not.toBe(0)
  writeFileSync(f.manifest, "invalid JSON")
  expect(f.update("--check").status).not.toBe(0)

  const { artifact, document } = f.release()
  writeFileSync(f.manifest, JSON.stringify({ ...document, product: "aerie" }))
  expect(f.update().status).not.toBe(0)
  writeFileSync(f.manifest, JSON.stringify(document))
  const bytes = readFileSync(artifact)
  const corrupted = Buffer.from(bytes)
  corrupted[0] = 0
  writeFileSync(artifact, corrupted)
  expect(f.update().status).not.toBe(0)
  expect(readlinkSync(f.launcher)).toBe(active)
  expect(existsSync(join(f.installs, "0.1.10"))).toBe(false)
  writeFileSync(artifact, bytes)
  expect(f.update().status).toBe(0)
  expect(readlinkSync(f.launcher)).toBe(join(f.installs, "0.1.10", "flybots"))
  expect(existsSync(f.desktopStarted)).toBe(false)
})

test("archives with mismatched internal version or an external symbolic link are refused", () => {
  const f = fixture()
  const active = readlinkSync(f.launcher)
  f.release("0.1.10", dir => writeFileSync(join(dir, "FLYBOTS_VERSION"), "0.1.11\n"))
  expect(f.update().status).not.toBe(0)
  f.release("0.1.10", dir => symlinkSync(f.home, join(dir, "unexpected-link")))
  expect(f.update().status).not.toBe(0)
  expect(readlinkSync(f.launcher)).toBe(active)
  expect(existsSync(join(f.installs, "0.1.10"))).toBe(false)
  expect(existsSync(f.desktopStarted)).toBe(false)
})

test("concurrent updates converge on one installed version", async () => {
  const f = fixture()
  f.release()
  const attempts = await Promise.allSettled([
    exec(f.launcher, ["update", "--json"], { env: f.env }),
    exec(f.launcher, ["update", "--json"], { env: f.env }),
  ])
  expect(attempts.some(attempt => attempt.status === "fulfilled")).toBe(true)
  expect(readlinkSync(f.launcher)).toBe(join(f.installs, "0.1.10", "flybots"))
  expect(JSON.parse(f.update().stdout)).toMatchObject({ status: "current", version: "0.1.10" })
  expect(existsSync(f.desktopStarted)).toBe(false)
})

test("updating from a directly extracted package creates the per-user managed launcher", () => {
  const f = fixture(false)
  f.release()
  expect(existsSync(f.launcher)).toBe(false)
  expect(JSON.parse(f.update("--check").stdout)).toMatchObject({ status: "available" })
  expect(existsSync(f.launcher)).toBe(false)
  const applied = f.update()
  if (applied.status !== 0) throw new Error(applied.stderr || "Update from extracted package failed")
  expect(JSON.parse(applied.stdout)).toMatchObject({ status: "installed", version: "0.1.10" })
  expect(readlinkSync(f.launcher)).toBe(join(f.installs, "0.1.10", "flybots"))
  expect(existsSync(f.desktopStarted)).toBe(false)
  expect(existsSync(join(f.home, ".config", "flybots"))).toBe(false)
  expect(existsSync(join(f.home, ".voxloom"))).toBe(false)
})
