import { afterAll, describe, expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, statSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { appPng, APP_ICON_SIZES, assertAppIcon, icns, ICONS, LEGACY_V1_ICNS_SHA256, png } from "../scripts/make-tray-icons.ts"
import { BUNDLED_RUNTIME_REVISION, BUNDLED_VOXLOOM_REVISION, defaultVoxloomBinary, executableKind, parseFeaturesOutput, parseVersionOutput, stageLinuxFiles, stageVoxloom } from "../scripts/lib/package-lib.ts"
import { checkBundled } from "../src/main/bundled-voxloom.ts"
import { desktopEntry } from "../src/main/autostart.ts"
import { appPaths, linuxUserData } from "../src/main/paths.ts"
import { cleanup, script, tempDir } from "./helpers.ts"

afterAll(cleanup)
const root = join(import.meta.dir, "..")
const read = (...parts: string[]): Buffer => readFileSync(join(root, ...parts))

describe("generated icons", () => {
  test("every committed app icon equals what the generator produces", () => {
    for (const size of APP_ICON_SIZES) {
      const committed = read("assets", "icons", `${size}x${size}.png`)
      expect(committed.readUInt32BE(16)).toBe(size)
      expect(Buffer.compare(committed, Buffer.from(appPng(size)))).toBe(0)
    }
    for (const icon of ICONS) expect(Buffer.compare(read("assets", icon.name), Buffer.from(png(icon.size, icon.white)))).toBe(0)
  })
  test("the committed .icns equals the generator's output and is a well-formed icns of ARGB and PNG entries", () => {
    const committed = read("assets", "icon.icns")
    expect(Buffer.compare(committed, Buffer.from(icns()))).toBe(0)
    expect(committed.toString("latin1", 0, 4)).toBe("icns")
    expect(committed.readUInt32BE(4)).toBe(committed.length)
    const types: string[] = []
    for (let at = 8; at < committed.length;) {
      const length = committed.readUInt32BE(at + 4)
      const type = committed.toString("latin1", at, at + 4)
      types.push(type)
      const magic = type === "ic04" || type === "ic05" ? "41524742" : "89504e47"
      expect(committed.subarray(at + 8, at + 12).toString("hex")).toBe(magic)
      at += length
    }
    expect(types).toEqual(["ic04", "ic11", "ic05", "ic12", "ic07", "ic13", "ic08", "ic14", "ic09", "ic10"])
  })
  test("the anti-regression gate accepts the committed icon and rejects the legacy v1 one", () => {
    expect(() => assertAppIcon(join(root, "assets", "icon.icns"))).not.toThrow()
    const dir = tempDir()
    const legacy = join(dir, "legacy.icns")
    const stale = spawnSync("git", ["show", "b77d2c4:assets/icon.icns"], { cwd: root, maxBuffer: 1 << 20 })
    expect(stale.status).toBe(0)
    writeFileSync(legacy, stale.stdout)
    expect(createHash("sha256").update(stale.stdout).digest("hex")).toBe(LEGACY_V1_ICNS_SHA256)
    expect(() => assertAppIcon(legacy)).toThrow(/superseded/)
    const tampered = join(dir, "tampered.icns")
    const bytes = read("assets", "icon.icns")
    bytes[bytes.length - 1] = bytes[bytes.length - 1]! ^ 0xff
    writeFileSync(tampered, bytes)
    expect(() => assertAppIcon(tampered)).toThrow(/does not match/)
  })
  test("the window icon path is the 512 px PNG of the set", () => {
    expect(appPaths("/app").appIcon).toBe("/app/assets/icons/512x512.png")
    expect(existsSync(join(root, "assets", "icons", "512x512.png"))).toBe(true)
  })
})

describe("electron-builder configuration", () => {
  const load = (name: string) => Bun.YAML.parse(readFileSync(join(root, name), "utf8")) as Record<string, any>
  test("both configurations ship only the built app, with asar and no node_modules", () => {
    for (const name of ["electron-builder.yml", "electron-builder.linux.yml"]) {
      const config = load(name)
      expect(config.appId).toBe("family.fly.flybots")
      expect(config.productName).toBe("Flybots")
      expect(config.asar).toBe(true)
      expect(config.files).toEqual(expect.arrayContaining(["dist/**", "package.json", "assets/**", "!**/node_modules/**"]))
      expect(config.extraResources).toEqual([
        ...(name === "electron-builder.yml" ? [
          { from: ".package/pm-link", to: "pm-link" },
          { from: ".package/pm-link.json", to: "pm-link.json" },
          { from: "vendor/pm-link/THIRD_PARTY.txt", to: "licenses/pm-link/THIRD_PARTY.txt" },
        ] : []),
        { from: ".package/voxloom", to: "voxloom" },
        { from: ".package/desktop-tools", to: "desktop-tools" },
        { from: "assets/ime", to: "licenses/ime", filter: ["LICENSE*", "NOTICE*", "SOURCE*", "dict.manifest.json"] },
      ])
    }
  })
  test("Linux: one tar.gz named by version, the launcher next to the Electron binary", () => {
    const config = load("electron-builder.linux.yml")
    expect(config.linux).toMatchObject({ target: ["tar.gz"], executableName: "flybots-bin", artifactName: "Flybots-${version}-linux-x64.${ext}", icon: "assets/icons" })
    expect(config.extraFiles).toEqual([{ from: ".package/linux", to: "." }])
  })
  test("macOS: the .app is built unsigned by electron-builder (signed ad hoc by the script), not an agent app, no hardened runtime", () => {
    const config = load("electron-builder.yml")
    expect(config.mac).toMatchObject({ target: ["dir"], identity: null, hardenedRuntime: false, icon: "assets/icon.icns" })
    expect(config.mac.extendInfo?.LSUIElement).toBeUndefined()
  })
  test("the package version is the one in package.json and the scripts exist", () => {
    const pkg = JSON.parse(read("package.json").toString()) as { scripts: Record<string, string>; devDependencies: Record<string, string> }
    expect(pkg.scripts["package:linux"]).toBe("bun scripts/package.ts linux")
    expect(pkg.scripts["package:macos"]).toBe("bun scripts/package.ts macos")
    expect(pkg.devDependencies["electron-builder"]).toBe("26.18.0")
  })
})

test("Linux finds existing profile data when package names change and ignores the launcher log", () => {
  const config = "/home/fly/.config"
  const standard = join(config, "flybots")
  const capitalized = join(config, "Flybots")
  const files = new Set([join(capitalized, "desktop.log"), join(standard, "settings.json")])
  const exists = (file: string) => files.has(file)
  expect(linuxUserData(config, capitalized, exists)).toEqual({ path: standard })

  files.add(join(capitalized, "voxloom", "registry.sqlite"))
  expect(linuxUserData(config, standard, exists)).toEqual({ path: standard, otherProfile: capitalized })
  expect(linuxUserData(config, capitalized, exists)).toEqual({ path: capitalized, otherProfile: standard })

  files.delete(join(standard, "settings.json"))
  expect(linuxUserData(config, standard, exists)).toEqual({ path: capitalized })
  files.delete(join(capitalized, "voxloom", "registry.sqlite"))
  expect(linuxUserData(config, capitalized, exists)).toEqual({ path: standard })
})

describe("staging the VoxLoom binary", () => {
  const options = { platform: "linux" as const, arch: "x64", version: () => "0.1.6" }
  test("the Runtime pin requires a matching clean build report", () => {
    const dir = tempDir()
    const pinned = { ...options, requiredRuntimeRevision: BUNDLED_RUNTIME_REVISION }
    const report = (name: string, fields: object) => script(dir, name, `echo '${JSON.stringify(fields)}'`)
    const clean = { runtimeRevision: BUNDLED_RUNTIME_REVISION, runtimeDirty: false, sourceRevision: BUNDLED_VOXLOOM_REVISION, sourceDirty: false }
    const matching = report("matching", clean)
    for (const binary of [report("old-engine", { ...clean, sourceRevision: "old" }), report("dirty-engine", { ...clean, sourceDirty: true })]) {
      expect(() => stageVoxloom(join(dir, "wrong-engine"), binary, pinned)).toThrow(`Expected clean VoxLoom ${BUNDLED_VOXLOOM_REVISION}`)
    }
    const old = report("old", { runtimeRevision: "old", runtimeDirty: false })
    const dirty = report("dirty", { runtimeRevision: BUNDLED_RUNTIME_REVISION, runtimeDirty: true })
    const missing = report("missing", { features: [] })
    expect(stageVoxloom(join(dir, "accepted"), matching, pinned)).not.toBeNull()
    expect(stageVoxloom(join(dir, "custom"), old, options)).not.toBeNull()
    for (const binary of [old, dirty, missing]) {
      const target = join(dir, "rejected")
      expect(() => stageVoxloom(target, binary, pinned)).toThrow(`Expected clean flyclaw-runtime ${BUNDLED_RUNTIME_REVISION}`)
      expect(existsSync(join(target, "manifest.json"))).toBe(false)
    }
  })
  test("a release rejects an A2A-only binary when the full bundle features are required", () => {
    const dir = tempDir()
    const input = script(dir, "a2a-only", `echo '{"version":"0.1.7","features":["a2a"]}'`)
    const releaseOptions = { ...options, requiredFeatures: ["a2a", "group-memory-basic", "outcome-memory", "personal-memory"] }
    expect(() => stageVoxloom(join(dir, "staged"), input, releaseOptions)).toThrow(/missing required features: group-memory-basic, outcome-memory, personal-memory/u)
  })
  test("copies it 0755 with a manifest the app's own check accepts", () => {
    const dir = tempDir()
    const input = script(dir, "built", "echo hi")
    chmodSync(input, 0o644)
    const manifest = stageVoxloom(join(dir, "stage", "voxloom"), input, options)
    expect(manifest).toMatchObject({ file: "voxloom", version: "0.1.6", platform: "linux", arch: "x64" })
    expect(statSync(join(dir, "stage", "voxloom", "voxloom")).mode & 0o777).toBe(0o755)
    expect(checkBundled(join(dir, "stage", "voxloom"))).toEqual({ ok: true, path: join(dir, "stage", "voxloom", "voxloom"), version: "0.1.6" })
  })
  test("A2A is required of the bundled VoxLoom when asked: a build without it, or one that cannot say, is refused with how to build it", () => {
    const dir = tempDir()
    const withA2a = script(dir, "a2a", `[ "$1" = version ] && echo '{"version":"0.1.6","features":["a2a","personal-memory"]}'`)
    const mainLine = script(dir, "plain", `[ "$1" = version ] && echo '{"version":"0.1.6","features":["personal-memory"]}'`)
    const silent = script(dir, "silent", "exit 0")
    const withRequiredA2a = { ...options, requiredFeatures: ["a2a"] }
    expect(stageVoxloom(join(dir, "s1"), withA2a, withRequiredA2a)).not.toBeNull()
    expect(() => stageVoxloom(join(dir, "s2"), mainLine, withRequiredA2a)).toThrow(/missing required features: a2a.*VOXLOOM_FEATURES=a2a,group-memory-basic,outcome-memory,personal-memory bun run compile/u)
    expect(() => stageVoxloom(join(dir, "s3"), silent, withRequiredA2a)).toThrow(/did not say which features/u)
    expect(stageVoxloom(join(dir, "s4"), mainLine, options)).not.toBeNull() // --allow-no-a2a
    expect(parseFeaturesOutput("not json")).toBeNull()
    expect(parseFeaturesOutput('{"features":"a2a"}')).toBeNull()
    // The default input is where VoxLoom's build script writes that feature set, in the sibling checkout.
    expect(defaultVoxloomBinary("/w/flybots")).toBe("/w/voxloom/dist/voxloom-a2a+group-memory-basic+outcome-memory+personal-memory")
  })
  test("without a binary the directory is just emptied (a package without a bundled VoxLoom)", () => {
    const dir = tempDir()
    mkdirSync(join(dir, "v"))
    writeFileSync(join(dir, "v", "old"), "x")
    expect(stageVoxloom(join(dir, "v"), null, options)).toBeNull()
    expect(readdirSync(join(dir, "v"))).toEqual([])
    expect(checkBundled(join(dir, "v"))).toBeNull()
  })
  test("a binary of another platform, or a missing one, is refused", () => {
    const dir = tempDir()
    const elf = join(dir, "elf"); writeFileSync(elf, Buffer.from([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1, 0]))
    const macho = join(dir, "macho"); writeFileSync(macho, Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 7, 0, 0, 1]))
    expect(() => stageVoxloom(join(dir, "s1"), macho, options)).toThrow(/does not run on Linux/u)
    expect(() => stageVoxloom(join(dir, "s2"), elf, { ...options, platform: "macos" })).toThrow(/does not run on macOS/u)
    expect(stageVoxloom(join(dir, "s3"), elf, options)).not.toBeNull()
    expect(stageVoxloom(join(dir, "s4"), macho, { ...options, platform: "macos", arch: "arm64" })).toMatchObject({ platform: "darwin", arch: "arm64" })
    expect(() => stageVoxloom(join(dir, "s5"), join(dir, "nope"), options)).toThrow(/does not exist/u)
  })
  test("the platform preparation (macOS signing) runs before the hash, so the manifest matches the final file", () => {
    const dir = tempDir()
    const input = script(dir, "built", "echo hi")
    const manifest = stageVoxloom(join(dir, "s"), input, { ...options, prepare: (path) => writeFileSync(path, "#!/bin/sh\necho signed\n") })!
    expect(manifest.size).toBe("#!/bin/sh\necho signed\n".length)
    expect(checkBundled(join(dir, "s"))).toMatchObject({ ok: true })
  })
  test("the version comes from the first line of --version; nothing usable is null", () => {
    expect(parseVersionOutput("voxloom 0.1.6\nfeatures: a, b\n")).toBe("0.1.6")
    expect(parseVersionOutput("\n  1.2.3 \n")).toBe("1.2.3")
    expect(parseVersionOutput("")).toBeNull()
    expect(parseVersionOutput("voxloom \n")).toBeNull()
  })
  test("executable kinds", () => {
    expect(executableKind(Buffer.from("#!/b"))).toBe("script")
    expect(executableKind(Buffer.from([0x7f, 0x45, 0x4c, 0x46]))).toBe("elf")
    expect(executableKind(Buffer.from([0xca, 0xfe, 0xba, 0xbe]))).toBe("macho")
    expect(executableKind(Buffer.from("MZ\0\0"))).toBe("pe")
    expect(executableKind(Buffer.from("abcd"))).toBe("unknown")
  })
})

// ---------------------------------------------------------------- the Linux package, installed into a temp HOME

/** A stand-in for the unpacked archive: the real staged files, with a fake Electron binary that reports how it was started. */
function fakePackage(version = "0.1.0"): string {
  const dir = join(tempDir(), `Flybots-${version}`)
  stageLinuxFiles(dir, root, version)
  script(dir, "flybots-bin", 'echo "ARGS:$*"\necho "LAUNCHER:$FLYBOTS_LAUNCHER"')
  mkdirSync(join(dir, "resources"))
  writeFileSync(join(dir, "resources", "app.asar"), "x")
  return dir
}
const sh = (file: string, env: Record<string, string | undefined>, args: string[] = []) => spawnSync("/bin/sh", [file, ...args], { encoding: "utf8", env: { PATH: process.env.PATH, ...env } as NodeJS.ProcessEnv })
const homeEnv = (home: string) => ({ HOME: home, XDG_DATA_HOME: undefined, XDG_CONFIG_HOME: undefined })

describe("Linux install and uninstall", () => {
  test("the staged files are what the archive needs", () => {
    const pkg = fakePackage()
    for (const name of ["flybots", "install.sh", "uninstall.sh"]) expect(statSync(join(pkg, name)).mode & 0o111).not.toBe(0)
    expect(readFileSync(join(pkg, "FLYBOTS_VERSION"), "utf8")).toBe("0.1.0\n")
    expect(readFileSync(join(pkg, "flybots.png")).subarray(1, 4).toString()).toBe("PNG")
    expect(readFileSync(join(pkg, "README.txt"), "utf8")).toContain("./install.sh")
  })

  test("install puts the app, the launcher link and the menu entry under the user's home, and nothing else", () => {
    const pkg = fakePackage()
    const home = join(tempDir(), "home")
    mkdirSync(home)
    mkdirSync(join(home, ".voxloom")); writeFileSync(join(home, ".voxloom", "keep"), "k")
    mkdirSync(join(home, ".config", "Flybots"), { recursive: true }); writeFileSync(join(home, ".config", "Flybots", "settings.json"), "{}")
    const result = sh(join(pkg, "install.sh"), homeEnv(home))
    expect(result.status).toBe(0)
    const app = join(home, ".local", "share", "flybots", "0.1.0")
    expect(existsSync(join(app, "flybots-bin"))).toBe(true)
    expect(existsSync(join(app, "resources", "app.asar"))).toBe(true)
    expect(readlinkSync(join(home, ".local", "bin", "flybots"))).toBe(join(app, "flybots"))
    const entry = readFileSync(join(home, ".local", "share", "applications", "flybots.desktop"), "utf8")
    expect(entry).toContain(`Exec="${app}/flybots"`)
    expect(entry).toContain(`Icon=${app}/flybots.png`)
    expect(entry).not.toContain("@")
    expect(readFileSync(join(home, ".voxloom", "keep"), "utf8")).toBe("k")
    // The installed launcher runs, through the link, and tells the app which launcher started it.
    const started = spawnSync(join(home, ".local", "bin", "flybots"), ["--hidden"], { encoding: "utf8", env: { PATH: process.env.PATH, HOME: home } })
    expect(started.stdout).toContain("ARGS:")
    expect(started.stdout).toContain("--hidden")
    expect(started.stdout).toContain(`LAUNCHER:${app}/flybots`)
  })

  test("uninstall removes exactly what was installed and leaves settings and VoxLoom data alone", () => {
    const pkg = fakePackage()
    const home = join(tempDir(), "home")
    mkdirSync(join(home, ".voxloom"), { recursive: true }); writeFileSync(join(home, ".voxloom", "keep"), "k")
    mkdirSync(join(home, ".config", "Flybots"), { recursive: true }); writeFileSync(join(home, ".config", "Flybots", "settings.json"), "{}")
    mkdirSync(join(home, ".local", "bin"), { recursive: true }); writeFileSync(join(home, ".local", "bin", "other-tool"), "x")
    expect(sh(join(pkg, "install.sh"), homeEnv(home)).status).toBe(0)
    const before = (dir: string): string[] => readdirSync(dir, { recursive: true }).map(String).sort()
    const result = sh(join(home, ".local", "share", "flybots", "0.1.0", "uninstall.sh"), homeEnv(home))
    expect(result.status).toBe(0)
    expect(existsSync(join(home, ".local", "share", "flybots"))).toBe(false)
    expect(existsSync(join(home, ".local", "bin", "flybots"))).toBe(false)
    expect(existsSync(join(home, ".local", "share", "applications", "flybots.desktop"))).toBe(false)
    expect(before(home).filter((path) => !/^\.local(\/(bin|share|share\/applications))?$/u.test(path)).sort()).toEqual([".config", ".config/Flybots", ".config/Flybots/settings.json", ".local/bin/other-tool", ".voxloom", ".voxloom/keep"].sort())
    expect(result.stdout).toContain("were left alone")
  })

  test("it honours XDG_DATA_HOME, installing a second version keeps the first, and uninstall of one version leaves the other's link", () => {
    const home = join(tempDir(), "home"); mkdirSync(home)
    const data = join(home, "xdg-data")
    const env = { ...homeEnv(home), XDG_DATA_HOME: data }
    expect(sh(join(fakePackage("0.1.0"), "install.sh"), env).status).toBe(0)
    expect(sh(join(fakePackage("0.2.0"), "install.sh"), env).status).toBe(0)
    expect(readdirSync(join(data, "flybots")).sort()).toEqual(["0.1.0", "0.2.0"])
    expect(readlinkSync(join(home, ".local", "bin", "flybots"))).toBe(join(data, "flybots", "0.2.0", "flybots"))
    expect(sh(join(data, "flybots", "0.1.0", "uninstall.sh"), env).status).toBe(0)
    expect(readdirSync(join(data, "flybots"))).toEqual(["0.2.0"])
    expect(readlinkSync(join(home, ".local", "bin", "flybots"))).toBe(join(data, "flybots", "0.2.0", "flybots")) // still the newer one's
    expect(readFileSync(join(data, "applications", "flybots.desktop"), "utf8")).toContain("0.2.0")
  })

  test("it never replaces a file or link that is not its own, and refuses root and paths a desktop entry cannot hold", () => {
    const pkg = fakePackage()
    const home = join(tempDir(), "home")
    mkdirSync(join(home, ".local", "bin"), { recursive: true })
    writeFileSync(join(home, ".local", "bin", "flybots"), "my own script")
    const refused = sh(join(pkg, "install.sh"), homeEnv(home))
    expect(refused.status).toBe(1)
    expect(refused.stderr).toContain("not replacing it")
    expect(readFileSync(join(home, ".local", "bin", "flybots"), "utf8")).toBe("my own script")
    expect(existsSync(join(home, ".local", "share", "flybots"))).toBe(false) // checked before anything was changed
    const other = join(tempDir(), "elsewhere"); mkdirSync(other)
    symlinkSync(join(other, "x"), join(home, ".local", "bin", "flybots2"))
    const odd = join(tempDir(), 'ho"me'); mkdirSync(odd)
    const quote = sh(join(pkg, "install.sh"), homeEnv(odd))
    expect(quote.status).toBe(1)
    expect(quote.stderr).toContain("cannot hold")
    expect(lstatSync(odd).isDirectory()).toBe(true)
  })

  test("the trusted installer refuses malformed version markers and leaves existing installations untouched", () => {
    const home = tempDir(), env = homeEnv(home), pkg = fakePackage("1.2.0")
    const root = join(home, ".local/share/flybots")
    expect(sh(join(pkg, "install.sh"), env).status).toBe(0)
    const installer = join(root, "1.2.0/install.sh")
    for (const invalid of ["../1.2.0", "1.2.x", "2.0.0\nother", "1.02.0", "1.2", ""]) {
      writeFileSync(join(pkg, "FLYBOTS_VERSION"), invalid + "\n")
      expect(sh(installer, env, ["--from-update", pkg]).status).toBe(1)
      expect(sh(join(pkg, "uninstall.sh"), env).status).toBe(1)
      expect(readdirSync(root)).toEqual(["1.2.0"])
    }
    expect(sh(installer, env, ["--from-update", "relative"]).status).toBe(1)
  })

  test("reinstall never overwrites an existing version and the update helper cannot activate an older one", () => {
    const home = tempDir(), env = homeEnv(home), pkg = fakePackage("1.9.0")
    const root = join(home, ".local/share/flybots")
    const installer = join(root, "1.9.0/install.sh")
    expect(sh(join(pkg, "install.sh"), env).status).toBe(0)
    expect(sh(installer, env, ["--from-update", pkg]).status).toBe(0)
    writeFileSync(join(root, "1.9.0", "my-settings.json"), "must stay")
    expect(sh(installer, env, ["--from-update", pkg]).stderr).toContain("differs")
    expect(sh(installer, env).status).toBe(0) // Re-activating the installed directory never copies over it.
    expect(sh(installer, env, ["--from-update", fakePackage("1.10.0")]).status).toBe(0)
    expect(sh(installer, env, ["--from-update", pkg]).stderr).toContain("downgrade")
    expect(readlinkSync(join(home, ".local/bin/flybots"))).toBe(join(root, "1.10.0/flybots"))
    expect(readFileSync(join(root, "1.9.0", "my-settings.json"), "utf8")).toBe("must stay")
  })

  test("an update from an extracted copy migrates its exact autostart command without re-enabling it", () => {
    const home = tempDir(), env = { ...homeEnv(home), XDG_DATA_HOME: "relative-data" }
    const original = fakePackage("1.0.0"), directlyRun = original + ' odd$%path'
    renameSync(original, directlyRun)
    const auto = join(home, ".config/autostart/flybots.desktop")
    mkdirSync(join(home, ".config/autostart"), { recursive: true })
    const launcher = join(realpathSync(directlyRun), "flybots")
    const originalEntry = desktopEntry(launcher).replace("enabled=true", "enabled=false")
    writeFileSync(auto, originalEntry)
    expect(sh(join(directlyRun, "install.sh"), env, ["--from-update", fakePackage("1.1.0")]).status).toBe(0)
    const target = join(home, ".local/share/flybots/1.1.0/flybots")
    expect(readFileSync(auto, "utf8")).toBe(desktopEntry(target).replace("enabled=true", "enabled=false"))
  })

  test("an interrupted staging copy cannot expose an incomplete version or leave a stale lock", () => {
    const home = tempDir(), env = homeEnv(home), current = fakePackage("1.0.0"), next = fakePackage("2.0.0")
    const root = join(home, ".local/share/flybots"), active = join(root, "1.0.0/flybots")
    expect(sh(join(current, "install.sh"), env).status).toBe(0)
    const simulation = [
      "import os, runpy, shutil, signal, sys",
      "def interrupted_copy(src, dst, **kwargs):",
      "    dst.mkdir()",
      "    (dst / 'partial').write_bytes(b'x')",
      "    os.kill(os.getpid(), signal.SIGTERM)",
      "shutil.copytree = interrupted_copy",
      "sys.argv = [sys.argv[1], 'install', '--from-update', sys.argv[2]]",
      "runpy.run_path(sys.argv[0], run_name='__main__')",
    ].join("\n")
    const result = spawnSync("python3", ["-IB", "-c", simulation, join(root, "1.0.0/install.py"), next], { env: { ...env, PATH: process.env.PATH }, encoding: "utf8" })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("interrupted")
    expect(readlinkSync(join(home, ".local/bin/flybots"))).toBe(active)
    expect(readdirSync(root)).toEqual(["1.0.0"])
    expect(sh(join(root, "1.0.0/install.sh"), env, ["--from-update", next]).status).toBe(0)
  })

  test("a failure replacing the active launcher restores both desktop entries and removes only the staged version", () => {
    const home = tempDir(), env = homeEnv(home), pkg = fakePackage("1.0.0"), next = fakePackage("2.0.0")
    const root = join(home, ".local/share/flybots"), link = join(home, ".local/bin/flybots")
    const menu = join(home, ".local/share/applications/flybots.desktop")
    expect(sh(join(pkg, "install.sh"), env).status).toBe(0)
    const originalMenu = readFileSync(menu, "utf8"), active = readlinkSync(link)
    mkdirSync(join(home, ".config/autostart"), { recursive: true })
    const auto = join(home, ".config/autostart/flybots.desktop")
    const originalAuto = `[Desktop Entry]\nType=Application\nExec="${active}" --hidden\nX-GNOME-Autostart-enabled=false\n`
    writeFileSync(auto, originalAuto)
    const simulation = [
      "import os, runpy, sys",
      "replace = os.replace",
      "def fail_on_launcher(src, dst):",
      "    if str(dst) == sys.argv[3]: raise OSError('simulated full disk during activation')",
      "    replace(src, dst)",
      "os.replace = fail_on_launcher",
      "runpy.run_path(sys.argv[1])['main'](['install', '--from-update', sys.argv[2]])",
    ].join("\n")
    const result = spawnSync("python3", ["-IB", "-c", simulation, join(root, "1.0.0/install.py"), next, link], { env: { ...env, PATH: process.env.PATH }, encoding: "utf8" })
    expect(result.stderr).toContain("simulated full disk during activation")
    expect(result.status).toBe(1)
    expect(readlinkSync(link)).toBe(active)
    expect(readFileSync(menu, "utf8")).toBe(originalMenu)
    expect(readFileSync(auto, "utf8")).toBe(originalAuto)
    expect(readdirSync(root)).toEqual(["1.0.0"])
    expect(sh(join(root, "1.0.0/install.sh"), env, ["--from-update", next]).status).toBe(0)
    expect(readFileSync(auto, "utf8")).toContain("X-GNOME-Autostart-enabled=false")
  })

  test("an install made earlier with launch-at-login on is pointed at the new version; an unrelated autostart entry is left alone", () => {
    const home = join(tempDir(), "home"); mkdirSync(home)
    const env = homeEnv(home)
    const autostart = join(home, ".config", "autostart", "flybots.desktop")
    expect(sh(join(fakePackage("0.1.0"), "install.sh"), env).status).toBe(0)
    mkdirSync(join(home, ".config", "autostart"), { recursive: true })
    writeFileSync(autostart, `[Desktop Entry]\nType=Application\nName=Flybots\nExec="${home}/.local/share/flybots/0.1.0/flybots" --hidden\nTerminal=false\nX-GNOME-Autostart-enabled=true\n`)
    expect(sh(join(fakePackage("0.2.0"), "install.sh"), env).status).toBe(0)
    expect(readFileSync(autostart, "utf8")).toContain(`Exec="${home}/.local/share/flybots/0.2.0/flybots" --hidden`)
    expect(sh(join(home, ".local", "share", "flybots", "0.2.0", "uninstall.sh"), env).status).toBe(0)
    expect(existsSync(autostart)).toBe(false)
    writeFileSync(autostart, `[Desktop Entry]\nType=Application\nName=Flybots\nExec="/opt/other/flybots" --hidden\n`)
    expect(sh(join(fakePackage("0.3.0"), "install.sh"), env).status).toBe(0)
    expect(readFileSync(autostart, "utf8")).toContain("/opt/other/flybots")
  })
})

describe("the Linux launcher", () => {
  const sandboxLocked = (): boolean => {
    const value = (path: string, fallback: string): string => { try { return readFileSync(path, "utf8").trim() } catch { return fallback } }
    const osRelease = value("/etc/os-release", "")
    return process.getuid?.() === 0
      || value("/proc/sys/kernel/apparmor_restrict_unprivileged_userns", "0") === "1"
      || value("/proc/sys/kernel/unprivileged_userns_clone", "1") === "0"
      || value("/proc/sys/user/max_user_namespaces", "1") === "0"
      || existsSync("/etc/centos-release")
      || /^ID="?centos"?$/im.test(osRelease)
  }
  const run = (env: Record<string, string | undefined> = {}) => {
    const pkg = fakePackage()
    const home = join(tempDir(), "home"); mkdirSync(home)
    return { home, result: spawnSync(join(pkg, "flybots"), ["--hidden", "x y"], { encoding: "utf8", env: { PATH: process.env.PATH, HOME: home, ...env } as NodeJS.ProcessEnv }), pkg }
  }
  test("adds --no-sandbox only when the sandbox cannot be enabled here, passes its arguments through and says which launcher it is", () => {
    const { result, pkg } = run()
    expect(result.status).toBe(0)
    expect(result.stdout).toContain(sandboxLocked() ? "--no-sandbox" : "ARGS:--hidden x y")
    if (!sandboxLocked()) expect(result.stdout).not.toContain("--no-sandbox")
    expect(result.stdout).toContain(`LAUNCHER:${pkg}/flybots`)
  })
  test("CentOS disables the Chromium sandbox by default unless FLYBOTS_NO_SANDBOX=0 overrides it", () => {
    const osRelease = join(tempDir(), "os-release")
    writeFileSync(osRelease, 'NAME="CentOS Linux"\nID="centos"\nVERSION_ID="7"\n')
    const { result, home } = run({ FLYBOTS_OS_RELEASE: osRelease })
    expect(result.status).toBe(0)
    expect(result.stdout).toContain("ARGS:--no-sandbox --hidden x y")
    const log = readFileSync(join(home, ".config", "Flybots", "desktop.log"), "utf8")
    expect(log).toContain("Chromium sandbox disabled")
    if (!sandboxLocked()) {
      expect(log).toContain("CentOS detected")
      const forced = run({ FLYBOTS_OS_RELEASE: osRelease, FLYBOTS_NO_SANDBOX: "0" })
      expect(forced.result.stdout).not.toContain("--no-sandbox")
    }
  })
  test("FLYBOTS_NO_SANDBOX=1 forces it, with a notice and a log line", () => {
    const { result, home } = run({ FLYBOTS_NO_SANDBOX: "1" })
    expect(result.stdout).toContain("ARGS:--no-sandbox --hidden x y")
    expect(result.stderr).toContain("--no-sandbox")
    const log = readFileSync(join(home, ".config", "Flybots", "desktop.log"), "utf8")
    expect(log).toContain("Chromium sandbox disabled")
    // Where the system already locks the sandbox (root, AppArmor, disabled userns, CentOS) the launcher logs that reason first.
    if (!sandboxLocked()) expect(log).toContain("FLYBOTS_NO_SANDBOX=1")
  })
})
