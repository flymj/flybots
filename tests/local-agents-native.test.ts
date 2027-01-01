import { expect, test } from "bun:test"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const root = join(import.meta.dir, "..")
const read = (path: string) => readFileSync(join(root, path), "utf8")

test("only the native local-agent plugin handles credentials, provider addresses and agent instructions", () => {
  const app = "ios/App/App/"
  const bridge = read(app + "LocalAgentsPlugin.swift")
  const chat = read(app + "LocalAgents.swift")
  const project = read("ios/App/App.xcodeproj/project.pbxproj")
  for (const file of ["LocalAgents.swift", "LocalAgentsPlugin.swift"]) expect(project).toContain(file + " in Sources")
  expect(read(app + "SceneDelegate.swift")).toContain("registerPluginInstance(LocalAgentsPlugin())")
  expect(bridge).toContain("SecureField(")
  expect(bridge).toContain("KeychainStore.shared.set(typed, for: provider.account)")
  expect(bridge).toContain('try typed(call, ["agentId", "submission", "text"])')
  expect(bridge).toContain("request.submission == submission")
  expect(bridge).not.toContain("UserDefaults")
  expect(chat).toContain("completionHandler(nil)")
  expect(chat).toContain("options: [.atomic, .completeFileProtection]")
  expect(read("src/mobile/DeviceAgents.tsx")).not.toMatch(/https?:|apiKey|Authorization|fetch\(|instructions:/u)
})

const swift = process.platform === "darwin" && Bun.which("swiftc") ? test : test.skip
swift("real Swift provider requests, immutable routing, protected history and stream settlement", () => {
  const out = mkdtempSync(join(tmpdir(), "flybots-local-"))
  try {
    const binary = join(out, "test")
    const build = Bun.spawnSync(["swiftc", "ios/App/App/LocalAgents.swift", "ios/Tests/LocalAgentsTests.swift", "-o", binary], { cwd: root })
    expect(build.stderr.toString()).toBe("")
    expect(build.exitCode).toBe(0)
    const run = Bun.spawnSync([binary])
    expect(run.stderr.toString()).toBe("")
    expect(run.exitCode).toBe(0)
    expect(run.stdout.toString().trim()).toBe("OK")
  } finally {
    rmSync(out, { force: true, recursive: true })
  }
}, 60_000)
